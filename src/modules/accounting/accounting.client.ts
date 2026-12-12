import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { z } from 'zod';
import type { Environment } from '../../config/environment';
import {
  accountingFailureSchema,
  accountingHealthSchema,
  accountingInvoiceSchema,
  createAccountingInvoiceSchema,
  partnerSchema,
  taxCodeSchema,
} from './accounting.contracts';
import { accountingErrorStatus } from './accounting.enum';
import type {
  AccountingDuplicateCheck,
  AccountingHealth,
  AccountingInvoice,
  AccountingInvoiceIdentity,
  AccountingPartner,
  AccountingTaxCode,
  CreateAccountingInvoice,
} from './accounting.contracts';
import {
  AccountingAuthenticationError,
  AccountingBusinessError,
  AccountingInfrastructureError,
  AccountingRegistrationOutcomeUnknownError,
  AccountingRequestValidationError,
} from './accounting.errors';
import type {
  AccountingOperation,
  InfrastructureFailureReason,
} from './accounting.enum';

@Injectable()
export class AccountingClient {
  private readonly baseUrl: string;
  private readonly apiKey: string;
  private readonly timeoutMs: number;

  constructor(config: ConfigService<Environment, true>) {
    this.baseUrl = config
      .get('ACCOUNTING_API_URL', { infer: true })
      .replace(/\/+$/, '');
    this.apiKey = config.get('ACCOUNTING_API_KEY', { infer: true });
    this.timeoutMs = config.get('ACCOUNTING_API_TIMEOUT_MS', { infer: true });
  }

  getHealth(): Promise<AccountingHealth> {
    return this.request('getHealth', '/health', accountingHealthSchema);
  }

  async getPartners(): Promise<AccountingPartner[]> {
    const data = await this.request(
      'getPartners',
      '/partners',
      z.object({ partners: z.array(partnerSchema) }),
    );
    return data.partners;
  }

  async getTaxCodes(): Promise<AccountingTaxCode[]> {
    const data = await this.request(
      'getTaxCodes',
      '/tax-codes',
      z.object({ tax_codes: z.array(taxCodeSchema) }),
    );
    return data.tax_codes;
  }

  async getInvoices(): Promise<AccountingInvoice[]> {
    const data = await this.request(
      'getInvoices',
      '/invoices',
      z.object({ invoices: z.array(accountingInvoiceSchema) }),
    );
    return data.invoices;
  }

  async checkDuplicate(
    identity: AccountingInvoiceIdentity,
  ): Promise<AccountingDuplicateCheck> {
    // Exact API identity semantics. This snapshot is not an atomic reservation
    // or proof that all fields/lines of an existing registration are identical.
    const matches = (await this.getInvoices()).filter(
      (invoice) =>
        invoice.partner_code === identity.partner_code &&
        invoice.invoice_number === identity.invoice_number,
    );
    const first = matches[0];
    if (!first) return { status: 'not_found', matches: [] };
    return matches.length === 1
      ? { status: 'found', matches: [first] }
      : { status: 'multiple_matches', matches };
  }

  async createInvoice(
    input: CreateAccountingInvoice,
  ): Promise<AccountingInvoice> {
    // Transport-shape checks only. Never repair amounts or apply financial rules here.
    const parsed = createAccountingInvoiceSchema.safeParse(input);
    if (!parsed.success) {
      throw new AccountingRequestValidationError();
    }
    const invoice = parsed.data;
    const result = await this.request(
      'createInvoice',
      '/invoices',
      accountingInvoiceSchema,
      invoice,
    );
    const matches =
      result.partner_code === invoice.partner_code &&
      result.invoice_number === invoice.invoice_number &&
      result.issue_date === invoice.issue_date &&
      result.due_date === invoice.due_date &&
      result.subtotal === invoice.subtotal &&
      result.tax_amount === invoice.tax_amount &&
      result.total_amount === invoice.total_amount &&
      result.line_count === invoice.lines.length;
    if (!matches) {
      throw new AccountingRegistrationOutcomeUnknownError('protocol', 201);
    }
    return result;
  }

  private async request<T>(
    operation: AccountingOperation,
    path: string,
    dataSchema: z.ZodType<T>,
    invoice?: CreateAccountingInvoice,
  ): Promise<T> {
    const isPost = operation === 'createInvoice';
    const signal = AbortSignal.timeout(this.timeoutMs);
    const headers: Record<string, string> = { Accept: 'application/json' };
    if (operation !== 'getHealth') headers['X-API-Key'] = this.apiKey;
    if (isPost) {
      headers['Content-Type'] = 'application/json';
      // The supplied HTTP/1.1 server rejects unauthorized POSTs before reading
      // their bodies. Do not reuse that connection for a subsequent request.
      headers.Connection = 'close';
    }

    let response: Response;
    try {
      response = await fetch(`${this.baseUrl}${path}`, {
        method: isPost ? 'POST' : 'GET',
        headers,
        body: isPost ? JSON.stringify(invoice) : undefined,
        signal,
        // Do not forward credentials or replay a POST through a redirect.
        redirect: 'manual',
      });
    } catch {
      throw this.infrastructureFailure(
        operation,
        signal.aborted ? 'timeout' : 'network',
      );
    }

    // No documented error contract exists for redirects/5xx/other unexpected statuses.
    if (
      ![200, 201, ...Object.values(accountingErrorStatus)].includes(
        response.status,
      )
    ) {
      await response.body?.cancel().catch(() => undefined);
      throw this.infrastructureFailure(operation, 'http', response.status);
    }

    let body: unknown;
    try {
      body = await response.json();
    } catch {
      throw this.infrastructureFailure(
        operation,
        signal.aborted ? 'timeout' : 'protocol',
        response.status,
      );
    }

    const envelope = z
      .discriminatedUnion('success', [
        z.object({
          success: z.literal(true),
          data: dataSchema,
          error: z.null(),
        }),
        accountingFailureSchema,
      ])
      .safeParse(body);
    if (!envelope.success) {
      throw this.infrastructureFailure(operation, 'protocol', response.status);
    }

    const value = envelope.data;
    if (!value.success) {
      if (accountingErrorStatus[value.error.code] !== response.status) {
        throw this.infrastructureFailure(
          operation,
          'protocol',
          response.status,
        );
      }
      if (value.error.code === 'UNAUTHORIZED') {
        throw new AccountingAuthenticationError(operation);
      }
      if (!isPost) {
        throw this.infrastructureFailure(
          operation,
          'protocol',
          response.status,
        );
      }
      throw new AccountingBusinessError(value.error.code);
    }
    if (response.status !== (isPost ? 201 : 200)) {
      throw this.infrastructureFailure(operation, 'protocol', response.status);
    }
    return value.data;
  }

  private infrastructureFailure(
    operation: AccountingOperation,
    reason: InfrastructureFailureReason,
    httpStatus?: number,
  ): AccountingInfrastructureError {
    return operation === 'createInvoice'
      ? new AccountingRegistrationOutcomeUnknownError(reason, httpStatus)
      : new AccountingInfrastructureError(operation, reason, httpStatus);
  }
}
