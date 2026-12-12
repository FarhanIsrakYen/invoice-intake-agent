import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { randomUUID } from 'node:crypto';
import { readdir } from 'node:fs/promises';
import { basename, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { DataSource, EntityManager } from 'typeorm';
import type { Environment } from '../../config/environment';
import { stableHash } from '../../common/stable-json';
import { AccountingClient } from '../accounting/accounting.client';
import {
  AccountingAuthenticationError,
  AccountingBusinessError,
  AccountingInfrastructureError,
  AccountingRequestValidationError,
} from '../accounting/accounting.errors';
import type {
  AccountingInvoice,
  CreateAccountingInvoice,
} from '../accounting/accounting.contracts';
import { DocumentLoader } from '../extraction/document-loader.service';
import { DocumentValidationError } from '../extraction/extraction.errors';
import type { ValidatedDocument } from '../extraction/extraction.types';
import { ExtractionService } from '../extraction/extraction.service';
import { InvoiceValidationService } from '../validation/validation.service';
import {
  issue,
  type InvoiceValidationResult,
} from '../validation/validation.types';
import { Invoice, RegistrationClaim } from './invoice.entity';
import {
  assertTransition,
  InvoiceWorkflowError,
} from './invoice.types';
import type { InvoiceStatus } from './invoice.enum';

export interface OperatorAction {
  revision: number;
  by: string;
  reference: string;
}
export interface ProcessResult {
  invoice: Invoice;
  exactDocumentDuplicate: boolean;
}

@Injectable()
export class InvoicesService {
  constructor(
    private readonly db: DataSource,
    private readonly loader: DocumentLoader,
    private readonly extraction: ExtractionService,
    private readonly validation: InvoiceValidationService,
    private readonly accounting: AccountingClient,
    private readonly config: ConfigService<Environment, true>,
  ) {}

  async get(id: string): Promise<Invoice> {
    const invoice = await this.db.getRepository(Invoice).findOneBy({ id });
    if (!invoice) throw new InvoiceWorkflowError('INVOICE_NOT_FOUND');
    return invoice;
  }
  list(): Promise<Invoice[]> {
    return this.db.getRepository(Invoice).find({ order: { createdAt: 'ASC' } });
  }

  async document(id: string): Promise<ValidatedDocument> {
    const row = await this.get(id);
    try {
      const document = await this.loader.load(row.sourceReference);
      if (!row.documentHash || document.sha256 !== row.documentHash)
        throw new Error('changed');
      return document;
    } catch {
      throw new InvoiceWorkflowError('SOURCE_DOCUMENT_UNAVAILABLE_OR_CHANGED');
    }
  }

  async processDirectory(directory: string): Promise<ProcessResult[]> {
    const entries = await readdir(directory, { withFileTypes: true });
    const results: ProcessResult[] = [];
    for (const entry of entries.sort((a, b) => a.name.localeCompare(b.name))) {
      if (entry.isFile())
        results.push(await this.process(join(directory, entry.name)));
    }
    return results;
  }

  async process(filePath: string): Promise<ProcessResult> {
    let hash: string | null = null;
    let document: ValidatedDocument | undefined;
    let fileError: string | null = null;
    try {
      document = await this.loader.load(filePath);
      hash = document.sha256;
    } catch (error) {
      fileError =
        error instanceof DocumentValidationError
          ? error.code
          : 'FILE_UNREADABLE';
    }
    const runner = this.db.createQueryRunner();
    let processingLock = false;
    let processed: ProcessResult;
    try {
      await runner.connect();
      if (hash) {
        const locks = (await runner.query(
          'SELECT pg_try_advisory_lock(hashtextextended($1, 0)) AS acquired',
          [`invoice-processing:${hash}`],
        )) as Array<{ acquired: boolean }>;
        processingLock = locks[0]?.acquired === true;
        if (!processingLock)
          throw new InvoiceWorkflowError('INVOICE_PROCESSING_IN_PROGRESS');
      }
      processed = await this.processDocument(
        runner.manager,
        filePath,
        document,
        fileError,
      );
    } finally {
      try {
        if (processingLock)
          await runner.query(
            'SELECT pg_advisory_unlock(hashtextextended($1, 0))',
            [`invoice-processing:${hash}`],
          );
      } finally {
        await runner.release();
      }
    }
    const invoice = processed.invoice;
    if (
      invoice.validation &&
      !invoice.validation.registrationBlocked &&
      invoice.status === 'READY_TO_REGISTER'
    ) {
      return {
        invoice: await this.register(invoice.id, invoice.revision),
        exactDocumentDuplicate: processed.exactDocumentDuplicate,
      };
    }
    return processed;
  }

  private async processDocument(
    connection: EntityManager,
    filePath: string,
    document: ValidatedDocument | undefined,
    fileError: string | null,
  ): Promise<ProcessResult> {
    const hash = document?.sha256 ?? null;
    const received = await connection.transaction(async (manager) => {
      const id = randomUUID();
      const inserted = await manager
        .createQueryBuilder()
        .insert()
        .into(Invoice)
        .values({
          id,
          originalFilename: basename(filePath),
          sourceReference: this.sourceReference(filePath),
          documentHash: hash,
          status: 'RECEIVED',
          revision: 1,
        })
        .orIgnore()
        .returning('id')
        .execute();
      if (!Array.isArray(inserted.raw) || inserted.raw.length === 0) {
        const existing = hash
          ? await manager.findOneBy(Invoice, { documentHash: hash })
          : null;
        if (!existing) throw new InvoiceWorkflowError('RECEIVE_CONFLICT');
        if (existing.status === 'RECEIVED') {
          const row = await this.locked(manager, existing.id);
          this.expected(row, 1, ['RECEIVED']);
          row.history.push({
            at: new Date().toISOString(),
            action: 'processing_resumed',
            revision: row.revision,
            stage: row.extractionResult ? 'validation' : 'extraction',
            previousSourceReference: row.sourceReference,
          });
          row.sourceReference = this.sourceReference(filePath);
          return {
            invoice: await manager.save(row),
            exactDocumentDuplicate: false,
          };
        }
        return { invoice: existing, exactDocumentDuplicate: true };
      }
      return {
        invoice: await this.locked(manager, id),
        exactDocumentDuplicate: false,
      };
    });
    if (received.exactDocumentDuplicate) return received;
    const id = received.invoice.id;
    if (fileError)
      return {
        invoice: await this.failReceived(connection, id, fileError),
        exactDocumentDuplicate: false,
      };
    const result =
      received.invoice.extractionResult ??
      (await this.extraction.extract(document!));
    if (result.status !== 'succeeded' || result.document?.sha256 !== hash) {
      return {
        invoice: await connection.transaction(async (manager) => {
          const row = await this.locked(manager, id);
          this.expected(row, 1, ['RECEIVED']);
          row.extractionResult = result;
          row.failureCode =
            result.status === 'failed' ? result.error.code : 'DOCUMENT_CHANGED';
          row.validationIssues = [
            issue(
              row.failureCode,
              'extraction',
              'Extraction failed; the invoice was not registered. Inspect the source or extraction configuration.',
              null,
            ),
          ];
          row.processedAt = new Date();
          this.move(row, 'FAILED', 'extraction_failed');
          return manager.save(row);
        }),
        exactDocumentDuplicate: false,
      };
    }
    if (!received.invoice.extractionResult) {
      await connection.transaction(async (manager) => {
        const row = await this.locked(manager, id);
        this.expected(row, 1, ['RECEIVED']);
        row.extractionResult = result;
        row.draft = structuredClone(result.rawExtraction);
        await manager.save(row);
      });
    }
    const validated = await this.validation.validate(result.rawExtraction);
    const invoice = await connection.transaction(async (manager) => {
      const row = await this.locked(manager, id);
      this.expected(row, 1, ['RECEIVED']);
      row.extractionResult = result;
      row.draft = structuredClone(result.rawExtraction);
      row.processedAt = new Date();
      await this.applyValidation(manager, row, validated, 'extracted');
      return manager.save(row);
    });
    return { invoice, exactDocumentDuplicate: false };
  }

  private async register(id: string, revision: number): Promise<Invoice> {
    const snapshot = await this.get(id);
    this.expected(snapshot, revision, ['READY_TO_REGISTER']);
    try {
      await this.verifySource(snapshot);
    } catch {
      return this.db.transaction(async (manager) => {
        const row = await this.locked(manager, id);
        this.expected(row, revision, ['READY_TO_REGISTER']);
        row.failureCode = 'SOURCE_DOCUMENT_UNAVAILABLE_OR_CHANGED';
        row.validationIssues.push(
          issue(
            row.failureCode,
            'document',
            'The original source is unavailable or has changed; the invoice was not registered.',
            null,
          ),
        );
        this.move(row, 'FAILED', 'registration_source_unavailable');
        return manager.save(row);
      });
    }
    if (
      !snapshot.draft ||
      !snapshot.validation?.payload ||
      snapshot.validation.registrationBlocked
    )
      throw new InvoiceWorkflowError('VALIDATION_BLOCKED');
    const fresh = await this.validation.validate(snapshot.draft);
    if (fresh.registrationBlocked || !fresh.payload) {
      await this.db.transaction(async (manager) => {
        const row = await this.locked(manager, id);
        this.expected(row, revision, ['READY_TO_REGISTER']);
        await this.applyValidation(manager, row, fresh, 'revalidation_changed');
        await manager.save(row);
      });
      return this.get(id);
    }
    const payload = fresh.payload;
    const token = randomUUID();
    const claim = await this.db.transaction(async (manager) => {
      const row = await this.locked(manager, id);
      this.expected(row, revision, ['READY_TO_REGISTER']);
      const { issues, ...details } = fresh;
      row.validation = details;
      row.validationIssues = structuredClone(issues);
      row.partnerCode = fresh.normalized.partnerCode;
      row.invoiceNumber = fresh.normalized.invoiceNumber;
      const local = await this.localDuplicate(
        manager,
        row,
        payload.partner_code,
        payload.invoice_number,
      );
      if (local) {
        row.duplicateOf = local.id;
        row.failureCode = 'BUSINESS_DUPLICATE';
        this.move(row, 'DUPLICATE', 'local_duplicate');
        await manager.save(row);
        return 'duplicate' as const;
      }
      const inserted = await manager
        .createQueryBuilder()
        .insert()
        .into(RegistrationClaim)
        .values({
          id: token,
          invoiceId: id,
          partnerCode: payload.partner_code,
          invoiceNumber: payload.invoice_number,
          inFlight: true,
        })
        .orIgnore()
        .returning('id')
        .execute();
      if (!Array.isArray(inserted.raw) || inserted.raw.length === 0) {
        const existing = await manager.findOneBy(RegistrationClaim, {
          partnerCode: payload.partner_code,
          invoiceNumber: payload.invoice_number,
        });
        if (!existing) return 'busy' as const;
        if (existing.inFlight || existing.invoiceId === id)
          return 'busy' as const;
        const owner = await manager.findOneBy(Invoice, {
          id: existing.invoiceId,
        });
        row.duplicateOf =
          owner?.status === 'REGISTERED' &&
          owner.partnerCode === payload.partner_code &&
          owner.invoiceNumber === payload.invoice_number
            ? owner.id
            : null;
        row.history.push({
          at: new Date().toISOString(),
          action: 'completed_identity_reserved',
          claimId: existing.id,
          ownerInvoiceId: existing.invoiceId,
          partnerCode: payload.partner_code,
          invoiceNumber: payload.invoice_number,
        });
        row.failureCode = 'BUSINESS_DUPLICATE';
        this.move(row, 'DUPLICATE', 'claim_duplicate');
        await manager.save(row);
        return 'duplicate' as const;
      }
      const now = new Date().toISOString();
      row.registration = {
        attemptId: token,
        revision: row.revision,
        payload,
        payloadHash: stableHash(payload),
        startedAt: now,
        postStartedAt: null,
        outcome: 'claimed',
      };
      this.move(row, 'REGISTERING', 'automatic_registration_claim');
      await manager.save(row);
      return 'claimed' as const;
    });
    if (claim === 'busy')
      return this.db.transaction(async (manager) => {
        const row = await this.locked(manager, id);
        this.expected(row, revision, ['READY_TO_REGISTER']);
        row.failureCode = 'REGISTRATION_GATE_BUSY';
        row.validationIssues.push(
          issue(
            'REGISTRATION_GATE_BUSY',
            'registration',
            'Another registration owns this invoice identity; this invoice was not posted.',
            null,
          ),
        );
        this.move(row, 'NEEDS_REVIEW', 'registration_identity_busy');
        return manager.save(row);
      });
    if (claim === 'duplicate') return this.get(id);

    try {
      const remote = await this.accounting.checkDuplicate(payload);
      if (remote.status !== 'not_found') {
        return this.finish(id, token, 'DUPLICATE', 'REMOTE_DUPLICATE', false);
      }
    } catch {
      return this.finish(id, token, 'FAILED', 'REMOTE_PREFLIGHT_FAILED', true);
    }
    await this.db.transaction(async (manager) => {
      const row = await this.claimed(manager, id, token);
      row.registration!.postStartedAt = new Date().toISOString();
      row.registration!.outcome = 'posting';
      await manager.save(row);
    });
    let confirmed: AccountingInvoice;
    try {
      confirmed = await this.accounting.createInvoice(payload);
    } catch (error) {
      if (
        error instanceof AccountingBusinessError ||
        error instanceof AccountingAuthenticationError ||
        error instanceof AccountingRequestValidationError
      ) {
        if (
          error instanceof AccountingBusinessError &&
          error.code === 'DUPLICATE_INVOICE'
        )
          return this.finish(id, token, 'DUPLICATE', error.code, false);
        return this.finish(
          id,
          token,
          error instanceof AccountingBusinessError ? 'NEEDS_REVIEW' : 'FAILED',
          error instanceof AccountingBusinessError
            ? error.code
            : error instanceof AccountingAuthenticationError
              ? error.code
              : 'INVALID_REQUEST',
          true,
        );
      }
      await this.finish(
        id,
        token,
        'RECONCILIATION_REQUIRED',
        error instanceof AccountingInfrastructureError
          ? `POST_${error.reason.toUpperCase()}`
          : 'POST_OUTCOME_UNKNOWN',
        false,
      );
      return this.reconcile(id);
    }
    try {
      return await this.db.transaction(async (manager) => {
        const row = await this.claimed(manager, id, token);
        row.registration!.confirmed = confirmed;
        row.registration!.outcome = 'confirmed';
        row.registeredAt = new Date();
        row.failureCode = null;
        this.move(row, 'REGISTERED', 'registration_confirmed');
        await manager.update(
          RegistrationClaim,
          { id: token },
          { inFlight: false },
        );
        return manager.save(row);
      });
    } catch {
      try {
        await this.finish(
          id,
          token,
          'RECONCILIATION_REQUIRED',
          'CONFIRMED_RESPONSE_NOT_COMMITTED',
          false,
        );
      } catch {
        /* durable REGISTERING claim still blocks another POST */
      }
      throw new InvoiceWorkflowError('RECONCILIATION_REQUIRED');
    }
  }

  async reconcile(id: string): Promise<Invoice> {
    const snapshot = await this.get(id);
    if (
      !['REGISTERING', 'RECONCILIATION_REQUIRED'].includes(snapshot.status) ||
      !snapshot.registration
    )
      throw new InvoiceWorkflowError('NOT_RECONCILABLE');
    if (snapshot.status === 'REGISTERING') {
      const minimumAge =
        this.config.get('ACCOUNTING_API_TIMEOUT_MS', { infer: true }) + 5000;
      if (Date.now() - Date.parse(snapshot.registration.startedAt) < minimumAge)
        throw new InvoiceWorkflowError('REGISTRATION_STILL_IN_PROGRESS');
    }
    let matches: AccountingInvoice[] = [];
    let reason = 'REMOTE_LOOKUP_FAILED';
    try {
      matches = (
        await this.accounting.checkDuplicate(snapshot.registration.payload)
      ).matches;
      reason =
        matches.length === 0
          ? 'NO_REMOTE_RECORD_YET'
          : matches.length > 1
            ? 'MULTIPLE_REMOTE_MATCHES'
            : this.summaryMatches(matches[0]!, snapshot.registration.payload)
              ? 'SUMMARY_MATCH_ONLY_FULL_RECORD_UNPROVEN'
              : 'REMOTE_SUMMARY_CONFLICT';
    } catch {
      /* keep claim and require manual investigation */
    }
    return this.db.transaction(async (manager) => {
      const row = await this.claimed(
        manager,
        id,
        snapshot.registration!.attemptId,
      );
      this.move(row, 'RECONCILIATION_REQUIRED', 'reconciliation_lookup');
      row.registration!.outcome = 'unknown';
      row.registration!.reconciliation = {
        checkedAt: new Date().toISOString(),
        reason,
        matches,
        summaryEquivalent:
          matches.length === 1 &&
          this.summaryMatches(matches[0]!, row.registration!.payload),
      };
      return manager.save(row);
    });
  }

  async resolve(
    id: string,
    action: OperatorAction,
    decision: 'registered' | 'not_registered',
    accountingId?: string,
  ): Promise<Invoice> {
    this.operator(action);
    const snapshot = await this.get(id);
    this.expected(snapshot, action.revision, ['RECONCILIATION_REQUIRED']);
    if (!snapshot.registration)
      throw new InvoiceWorkflowError('MISSING_REGISTRATION_ATTEMPT');
    const remote = await this.accounting.checkDuplicate(
      snapshot.registration.payload,
    );
    const match = remote.matches.find(
      (entry) => entry.accounting_id === accountingId,
    );
    if (
      decision === 'registered' &&
      (remote.matches.length !== 1 ||
        !match ||
        !this.summaryMatches(match, snapshot.registration.payload))
    )
      throw new InvoiceWorkflowError('REMOTE_CONFIRMATION_CONFLICT');
    if (decision === 'not_registered' && remote.matches.length !== 0)
      throw new InvoiceWorkflowError('REMOTE_RECORD_EXISTS');
    return this.db.transaction(async (manager) => {
      const row = await this.claimed(
        manager,
        id,
        snapshot.registration!.attemptId,
      );
      this.expected(row, action.revision, ['RECONCILIATION_REQUIRED']);
      row.registration!.resolution = {
        by: action.by,
        reference: action.reference,
        at: new Date().toISOString(),
        fullRecordConfirmed: decision === 'registered',
      };
      row.registration!.outcome =
        decision === 'registered'
          ? 'manually_confirmed'
          : 'manually_confirmed_not_registered';
      if (decision === 'registered') {
        row.history.push({
          at: new Date().toISOString(),
          action: 'registration_issues_resolved',
          by: action.by,
          reference: action.reference,
          issues: row.validationIssues.filter(
            (entry) => entry.fieldPath === 'registration',
          ),
        });
        row.validationIssues = row.validationIssues.filter(
          (entry) => entry.fieldPath !== 'registration',
        );
        row.registration!.confirmed = match!;
        row.registeredAt = new Date();
        row.failureCode = null;
        this.move(row, 'REGISTERED', 'manual_full_record_confirmation', action);
        await manager.update(
          RegistrationClaim,
          { id: row.registration!.attemptId },
          { inFlight: false },
        );
      } else {
        row.failureCode = 'MANUALLY_CONFIRMED_NOT_REGISTERED';
        this.move(
          row,
          'FAILED',
          'manual_absence_and_request_completion_confirmation',
          action,
        );
        await manager.delete(RegistrationClaim, {
          id: row.registration!.attemptId,
        });
      }
      return manager.save(row);
    });
  }

  private sourceReference(filePath: string): string {
    const absolute = resolve(filePath);
    const local = relative(process.cwd(), absolute);
    return !isAbsolute(local) && local !== '..' && !local.startsWith(`..${sep}`)
      ? local.split(sep).join('/')
      : absolute;
  }

  private async verifySource(row: Invoice): Promise<void> {
    try {
      if (
        !row.documentHash ||
        (await this.loader.load(row.sourceReference)).sha256 !==
          row.documentHash
      )
        throw new Error('changed');
    } catch {
      throw new InvoiceWorkflowError('SOURCE_DOCUMENT_UNAVAILABLE_OR_CHANGED');
    }
  }

  private async failReceived(
    connection: EntityManager,
    id: string,
    code: string,
  ): Promise<Invoice> {
    return connection.transaction(async (manager) => {
      const row = await this.locked(manager, id);
      row.failureCode = code;
      row.validationIssues = [
        issue(code, 'document', 'Document could not be read safely.', null),
      ];
      row.processedAt = new Date();
      this.move(row, 'FAILED', 'file_rejected');
      return manager.save(row);
    });
  }
  private async applyValidation(
    manager: EntityManager,
    row: Invoice,
    validated: InvoiceValidationResult,
    action: string,
  ): Promise<void> {
    const { issues, ...details } = validated;
    row.validation = details;
    row.validationIssues = structuredClone(issues);
    row.partnerCode = validated.normalized.partnerCode;
    row.invoiceNumber = validated.normalized.invoiceNumber;
    row.revision += 1;
    row.duplicateOf = null;
    const duplicate =
      row.partnerCode && row.invoiceNumber
        ? await this.localDuplicate(
            manager,
            row,
            row.partnerCode,
            row.invoiceNumber,
          )
        : null;
    if (duplicate) {
      row.duplicateOf = duplicate.id;
      row.failureCode = 'BUSINESS_DUPLICATE';
    }
    this.move(
      row,
      duplicate
        ? 'DUPLICATE'
        : validated.registrationBlocked
          ? 'NEEDS_REVIEW'
          : 'READY_TO_REGISTER',
      action,
    );
  }
  private async localDuplicate(
    manager: EntityManager,
    row: Invoice,
    partnerCode: string,
    invoiceNumber: string,
  ): Promise<Invoice | null> {
    const claim = await manager.findOneBy(RegistrationClaim, {
      partnerCode,
      invoiceNumber,
    });
    if (!claim || claim.inFlight || claim.invoiceId === row.id) return null;
    const owner = await manager.findOneBy(Invoice, { id: claim.invoiceId });
    return owner?.status === 'REGISTERED' &&
      owner.partnerCode === partnerCode &&
      owner.invoiceNumber === invoiceNumber
      ? owner
      : null;
  }
  private async finish(
    id: string,
    token: string,
    status: InvoiceStatus,
    code: string,
    releaseClaim: boolean,
  ): Promise<Invoice> {
    return this.db.transaction(async (manager) => {
      const row = await this.claimed(manager, id, token);
      row.failureCode = code;
      row.registration!.outcome = status;
      row.registration!.code = code;
      row.validationIssues.push(
        issue(
          code,
          'registration',
          'Registration stopped. The reason is recorded here; unknown outcomes require reconciliation.',
          null,
        ),
      );
      if (row.validation && status === 'NEEDS_REVIEW') {
        row.validation.registrationBlocked = true;
        row.validation.payload = null;
      }
      this.move(row, status, 'registration_stopped');
      if (releaseClaim) await manager.delete(RegistrationClaim, { id: token });
      else if (status !== 'RECONCILIATION_REQUIRED')
        await manager.update(
          RegistrationClaim,
          { id: token },
          { inFlight: false },
        );
      return manager.save(row);
    });
  }
  private async locked(manager: EntityManager, id: string): Promise<Invoice> {
    const row = await manager.findOne(Invoice, {
      where: { id },
      lock: { mode: 'pessimistic_write' },
    });
    if (!row) throw new InvoiceWorkflowError('INVOICE_NOT_FOUND');
    return row;
  }
  private async claimed(
    manager: EntityManager,
    id: string,
    token: string,
  ): Promise<Invoice> {
    const row = await this.locked(manager, id);
    if (
      !['REGISTERING', 'RECONCILIATION_REQUIRED'].includes(row.status) ||
      row.registration?.attemptId !== token
    )
      throw new InvoiceWorkflowError('STALE_REGISTRATION_ATTEMPT');
    return row;
  }
  private expected(
    row: Invoice,
    revision: number,
    statuses: InvoiceStatus[],
  ): void {
    if (row.revision !== revision)
      throw new InvoiceWorkflowError('STALE_REVISION');
    if (!statuses.includes(row.status))
      throw new InvoiceWorkflowError('INVOICE_NOT_ELIGIBLE');
  }
  private operator(action: OperatorAction): void {
    if (
      !Number.isSafeInteger(action.revision) ||
      action.revision < 1 ||
      !action.by.trim() ||
      !action.reference.trim()
    )
      throw new InvoiceWorkflowError('EXPLICIT_OPERATOR_ACTION_REQUIRED');
  }
  private move(
    row: Invoice,
    status: InvoiceStatus,
    action: string,
    operator?: OperatorAction,
  ): void {
    assertTransition(row.status, status);
    row.history.push({
      at: new Date().toISOString(),
      action,
      from: row.status,
      to: status,
      revision: row.revision,
      by: operator?.by ?? null,
      reference: operator?.reference ?? null,
    });
    row.status = status;
  }
  private summaryMatches(
    record: AccountingInvoice,
    payload: CreateAccountingInvoice,
  ): boolean {
    return (
      record.partner_code === payload.partner_code &&
      record.invoice_number === payload.invoice_number &&
      record.issue_date === payload.issue_date &&
      record.due_date === payload.due_date &&
      record.subtotal === payload.subtotal &&
      record.tax_amount === payload.tax_amount &&
      record.total_amount === payload.total_amount &&
      record.line_count === payload.lines.length
    );
  }
}
