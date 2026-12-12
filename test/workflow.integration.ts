import 'reflect-metadata';
import { ConfigService } from '@nestjs/config';
import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { DataSource } from 'typeorm';
import { HealthService } from '../src/common/health/health.service';
import { databaseOptions } from '../src/database/database.options';
import { AccountingClient } from '../src/modules/accounting/accounting.client';
import { DocumentLoader } from '../src/modules/extraction/document-loader.service';
import { ExtractionService } from '../src/modules/extraction/extraction.service';
import type { ExtractionProvider } from '../src/modules/extraction/extraction.provider';
import { InvoicesService } from '../src/modules/invoices/invoices.service';
import {
  Invoice,
  RegistrationClaim,
} from '../src/modules/invoices/invoice.entity';
import { InvoiceValidationService } from '../src/modules/validation/validation.service';
import { textPdfReference } from './fixtures/extraction.fixtures';
import {
  validateEnvironment,
  type Environment,
} from '../src/config/environment';
import type { ExtractedInvoice } from '../src/modules/extraction/extraction.schema';

// These endpoints belong exclusively to run-integration.cjs's disposable stack.
const apiUrl = 'http://127.0.0.1:18080';
const config = new ConfigService<Environment, true>(
  validateEnvironment({
    DATABASE_URL:
      'postgresql://integration:integration-local-only@127.0.0.1:55432/integration',
    ACCOUNTING_API_URL: apiUrl,
    ACCOUNTING_API_KEY: 'demo-key-1234',
    EXTRACTION_RETRY_BASE_MS: 1,
  }),
);
const db = new DataSource(
  databaseOptions(config.getOrThrow<string>('DATABASE_URL')),
);
const accounting = new AccountingClient(config);
const loader = new DocumentLoader(config);
const validation = new InvoiceValidationService(accounting);
let draft: ExtractedInvoice;
const provider: ExtractionProvider = {
  modelId: 'mock-integration',
  extract: jest.fn(() =>
    Promise.resolve({
      rawExtraction: structuredClone(draft),
      rawText: JSON.stringify(draft),
      usage: {
        inputTokens: null,
        outputTokens: null,
        totalTokens: null,
        reasoningTokens: null,
      },
      responseModelId: 'mock-integration',
      finishReason: 'stop',
    }),
  ),
};
const extraction = new ExtractionService(loader, provider, config);
const service = new InvoicesService(
  db,
  loader,
  extraction,
  validation,
  accounting,
  config,
);
const action = (row: Invoice) => ({
  revision: row.revision,
  by: 'integration tester',
  reference: 'synthetic workflow test',
});
const processFile = (file = 'invoices/invoice_01.pdf') => service.process(file);
async function ready(file?: string) {
  const result = await processFile(file);
  expect(result.invoice.status).toBe('REGISTERED');
  return result.invoice;
}
async function resetRemote() {
  const response = await fetch(apiUrl + '/invoices', {
    method: 'DELETE',
    headers: { 'X-API-Key': 'demo-key-1234' },
  });
  expect(response.ok).toBe(true);
}

beforeAll(async () => {
  if (!process.env.INTEGRATION_PROJECT?.startsWith('invoice-integration-'))
    throw new Error('Use npm run test:integration for a disposable database');
  await db.initialize();
  await db.runMigrations();
});
beforeEach(async () => {
  jest.restoreAllMocks();
  jest.clearAllMocks();
  await db.query(
    'TRUNCATE invoice_intake.registration_claims, invoice_intake.invoices',
  );
  await resetRemote();
  draft = {
    ...structuredClone(textPdfReference),
    currency: 'JPY',
    invoiceNumber: `TEST-${randomUUID()}`,
  };
});
afterAll(async () => {
  if (db.isInitialized) await db.destroy();
});

it('initializes a fresh database with exactly the current domain tables', async () => {
  expect(
    await db.query(
      "SELECT tablename FROM pg_tables WHERE schemaname='invoice_intake' ORDER BY tablename",
    ),
  ).toEqual([{ tablename: 'invoices' }, { tablename: 'registration_claims' }]);
});

it('creates only current invoice columns and automatic-registration statuses', async () => {
  const columns = await db.query<Array<{ column_name: string }>>(
    "SELECT column_name FROM information_schema.columns WHERE table_schema='invoice_intake' AND table_name='invoices' ORDER BY column_name",
  );
  expect(columns.map((row) => row.column_name)).toEqual(
    db
      .getMetadata(Invoice)
      .columns.map((column) => column.databaseName)
      .sort(),
  );
  const constraints = await db.query<Array<{ definition: string }>>(
    "SELECT pg_get_constraintdef(oid) AS definition FROM pg_constraint WHERE conrelid='invoice_intake.invoices'::regclass AND contype='c'",
  );
  const definition = constraints.map((row) => row.definition).join(' ');
  expect(definition).toContain('READY_TO_REGISTER');
  expect(definition).not.toContain('READY_FOR_APPROVAL');
  const ledger = await db.query<Array<{ name: string }>>(
    'SELECT name FROM public.typeorm_migrations',
  );
  expect(ledger).toEqual([{ name: 'CreateInvoiceTables1796688000000' }]);
  expect(await db.runMigrations()).toEqual([]);
});

it('fully reverts and reapplies the initial migration, including a pre-created empty namespace', async () => {
  await db.undoLastMigration();
  try {
    expect(
      await db.query(
        "SELECT schema_name FROM information_schema.schemata WHERE schema_name='invoice_intake'",
      ),
    ).toEqual([]);
    await db.query('CREATE SCHEMA invoice_intake');
  } finally {
    await db.runMigrations();
  }
  expect(await db.getRepository(Invoice).count()).toBe(0);
  expect(await db.getRepository(RegistrationClaim).count()).toBe(0);
  expect(await db.runMigrations()).toEqual([]);
});

it('records changed-source failures so users can see why registration stopped', async () => {
  const load = loader.load.bind(loader);
  jest
    .spyOn(loader, 'load')
    .mockImplementationOnce(load)
    .mockRejectedValueOnce(new Error('source removed'));
  const result = await processFile();
  expect(result.invoice.status).toBe('FAILED');
  expect(result.invoice.failureCode).toBe(
    'SOURCE_DOCUMENT_UNAVAILABLE_OR_CHANGED',
  );
  expect(result.invoice.validationIssues).toContainEqual(
    expect.objectContaining({
      code: 'SOURCE_DOCUMENT_UNAVAILABLE_OR_CHANGED',
      blocksRegistration: true,
    }),
  );
  expect(await accounting.getInvoices()).toHaveLength(0);
});

it('registers with freshly validated data when masters change but remain valid', async () => {
  const validate = validation.validate.bind(validation);
  jest.spyOn(validation, 'validate').mockImplementationOnce(async (input) => {
    const result = await validate(input);
    result.issues.push({
      code: 'EARLIER_WARNING',
      fieldPath: 'masters',
      message: 'earlier master observation',
      severity: 'warning',
      blocksRegistration: false,
      actual: null,
      expected: null,
    });
    return result;
  });
  const result = await processFile();
  expect(result.invoice.status).toBe('REGISTERED');
  expect(
    result.invoice.validationIssues.some(
      (issue) => issue.code === 'EARLIER_WARNING',
    ),
  ).toBe(false);
  expect(await accounting.getInvoices()).toHaveLength(1);
});

it('blocks automatic registration when fresh masters are unavailable', async () => {
  const validate = validation.validate.bind(validation);
  jest.spyOn(validation, 'validate').mockImplementationOnce(async (input) => {
    const result = await validate(input);
    jest
      .spyOn(accounting, 'getPartners')
      .mockRejectedValue(new Error('offline'));
    return result;
  });
  const result = await processFile();
  expect(result.invoice.status).toBe('NEEDS_REVIEW');
  expect(result.invoice.validationIssues).toContainEqual(
    expect.objectContaining({ code: 'MASTER_DATA_UNAVAILABLE' }),
  );
  expect(await accounting.getInvoices()).toHaveLength(0);
});

it('rejects readiness when the schema and ledger exist but a domain table is missing', async () => {
  const health = new HealthService(db, accounting);
  await db.query(
    'ALTER TABLE invoice_intake.registration_claims RENAME TO temporarily_missing_claims',
  );
  try {
    await expect(health.readiness()).rejects.toThrow();
  } finally {
    await db.query(
      'ALTER TABLE invoice_intake.temporarily_missing_claims RENAME TO registration_claims',
    );
  }
  expect(await health.readiness()).toMatchObject({ status: 'ok' });
});

it('automatically registers valid invoices and reuses exact byte duplicates without another POST', async () => {
  const post = jest.spyOn(accounting, 'createInvoice');
  const row = await ready();
  expect(await accounting.getInvoices()).toHaveLength(1);
  const duplicate = await processFile();
  expect(duplicate.exactDocumentDuplicate).toBe(true);
  expect(duplicate.invoice.id).toBe(row.id);
  expect(post).toHaveBeenCalledTimes(1);
  expect(jest.mocked(provider).extract.mock.calls).toHaveLength(1);
  const next = await processFile('invoices/invoice_02.pdf');
  expect(next.invoice.status).toBe('DUPLICATE');
  expect(next.invoice.duplicateOf).toBe(row.id);
  expect(post).toHaveBeenCalledTimes(1);
});

it('blocks a concurrent business identity and never links to a provisional owner', async () => {
  let entered!: () => void;
  let release!: () => void;
  const started = new Promise<void>((resolve) => {
    entered = resolve;
  });
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  jest.spyOn(accounting, 'checkDuplicate').mockImplementationOnce(async () => {
    entered();
    await gate;
    throw new Error('preflight failed');
  });
  const first = processFile();
  await started;
  try {
    const second = await processFile('invoices/invoice_02.pdf');
    expect(second.invoice.status).toBe('NEEDS_REVIEW');
    expect(second.invoice.failureCode).toBe('REGISTRATION_GATE_BUSY');
    expect(second.invoice.duplicateOf).toBeNull();
  } finally {
    release();
  }
  expect((await first).invoice.status).toBe('FAILED');
  expect(await accounting.getInvoices()).toHaveLength(0);
});

it('resumes automatic registration after interruption following validation', async () => {
  const validate = validation.validate.bind(validation);
  jest
    .spyOn(validation, 'validate')
    .mockImplementationOnce(validate)
    .mockRejectedValueOnce(new Error('interrupted before claim'));
  await expect(processFile()).rejects.toThrow('interrupted before claim');
  const pending = (await service.list())[0]!;
  expect(pending.status).toBe('READY_TO_REGISTER');
  const result = await processFile();
  expect(result.invoice.status).toBe('REGISTERED');
  expect(result.invoice.id).toBe(pending.id);
  expect(jest.mocked(provider).extract.mock.calls).toHaveLength(1);
});

it('excludes a concurrent caller for the same document without extracting twice', async () => {
  const actual = provider.extract.bind(provider);
  let started!: () => void;
  let release!: () => void;
  const entered = new Promise<void>((resolve) => {
    started = resolve;
  });
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  jest
    .spyOn(provider, 'extract')
    .mockImplementationOnce(async (document, signal) => {
      started();
      await gate;
      return actual(document, signal);
    });
  const first = processFile();
  await entered;
  try {
    await expect(processFile()).rejects.toThrow(
      'INVOICE_PROCESSING_IN_PROGRESS',
    );
  } finally {
    release();
  }
  const result = await first;
  expect(await db.getRepository(Invoice).count()).toBe(1);
  expect(result.invoice.status).toBe('REGISTERED');
});

it('recovers saved extraction after interrupted validation without another Gemini call', async () => {
  jest
    .spyOn(validation, 'validate')
    .mockRejectedValueOnce(new Error('simulated process interruption'));
  await expect(processFile()).rejects.toThrow('simulated process interruption');
  const received = (await service.list())[0]!;
  expect(received.status).toBe('RECEIVED');
  expect(received.extractionResult?.status).toBe('succeeded');
  const resumed = await ready();
  expect(resumed.id).toBe(received.id);
  expect(jest.mocked(provider).extract.mock.calls).toHaveLength(1);
  expect(resumed.extractionResult).toEqual(received.extractionResult);
});

it('recovers RECEIVED before extraction and records the resumed stage', async () => {
  jest
    .spyOn(extraction, 'extract')
    .mockRejectedValueOnce(new Error('simulated crash'));
  await expect(processFile()).rejects.toThrow('simulated crash');
  const received = (await service.list())[0]!;
  expect(received.extractionResult).toBeNull();
  const resumed = await ready();
  expect(resumed.id).toBe(received.id);
  expect(resumed.history).toContainEqual(
    expect.objectContaining({
      action: 'processing_resumed',
      stage: 'extraction',
    }),
  );
});

it.each([
  'USD',
  'conflict',
  'handwriting',
  'missing-evidence',
  'missing-assessment',
  'missing-unit',
])(
  'prevents %s from reaching the real accounting registration endpoint',
  async (scenario) => {
    if (scenario === 'USD') draft.currency = 'USD';
    if (scenario === 'conflict')
      draft.evidence!.push({ fieldPath: 'currency', page: 1, quote: 'USD' });
    if (scenario === 'handwriting')
      draft.handwrittenAnnotations = [
        { text: 'USD correction', page: 1, relatedField: 'currency' },
      ];
    if (scenario === 'missing-evidence') draft.evidence = null;
    if (scenario === 'missing-assessment') draft.uncertainFields = null;
    if (scenario === 'missing-unit') draft.lines![0]!.unit = null;
    const post = jest.spyOn(accounting, 'createInvoice');
    const result = await processFile();
    expect(result.invoice.status).toBe('NEEDS_REVIEW');
    expect(post).not.toHaveBeenCalled();
    expect(await accounting.getInvoices()).toHaveLength(0);
    expect(await db.getRepository(RegistrationClaim).count()).toBe(0);
  },
);

it('releases a claim after a definite preflight failure and exposes the reason', async () => {
  jest
    .spyOn(accounting, 'checkDuplicate')
    .mockRejectedValueOnce(new Error('offline'));
  const failed = (await processFile()).invoice;
  expect(failed.status).toBe('FAILED');
  expect(failed.failureCode).toBe('REMOTE_PREFLIGHT_FAILED');
  expect(await db.getRepository(RegistrationClaim).count()).toBe(0);
  expect(await accounting.getInvoices()).toHaveLength(0);
});

it('retains ownership after an accepted POST with a lost response and reconciles without reposting', async () => {
  const create = accounting.createInvoice.bind(accounting);
  const post = jest
    .spyOn(accounting, 'createInvoice')
    .mockImplementationOnce(async (payload) => {
      await create(payload);
      throw new Error('response lost after accepted POST');
    });
  const unknown = (await processFile()).invoice;
  const row = unknown;
  expect(unknown.status).toBe('RECONCILIATION_REQUIRED');
  expect(unknown.registration?.reconciliation?.reason).toBe(
    'SUMMARY_MATCH_ONLY_FULL_RECORD_UNPROVEN',
  );
  await service.reconcile(row.id);
  expect(post).toHaveBeenCalledTimes(1);
  expect(await db.getRepository(RegistrationClaim).find()).toEqual([
    expect.objectContaining({ invoiceId: row.id, inFlight: true }),
  ]);
  const competing = (await processFile('invoices/invoice_02.pdf')).invoice;
  expect(competing.failureCode).toBe('REGISTRATION_GATE_BUSY');
  expect(competing.duplicateOf).toBeNull();
  const remote = (await accounting.getInvoices())[0]!;
  const resolved = await service.resolve(
    row.id,
    action(unknown),
    'registered',
    remote.accounting_id,
  );
  expect(resolved.status).toBe('REGISTERED');
  expect((await db.getRepository(RegistrationClaim).find())[0]?.inFlight).toBe(
    false,
  );
});

it('keeps the durable claim if the confirmed response cannot be committed locally', async () => {
  const create = accounting.createInvoice.bind(accounting);
  const transaction = db.transaction.bind(db);
  jest
    .spyOn(accounting, 'createInvoice')
    .mockImplementationOnce(async (payload) => {
      const confirmed = await create(payload);
      jest
        .spyOn(db, 'transaction')
        .mockRejectedValueOnce(new Error('simulated commit failure'));
      return confirmed;
    });
  await expect(processFile()).rejects.toThrow('RECONCILIATION_REQUIRED');
  db.transaction = transaction;
  const row = (await service.list())[0]!;
  expect((await service.get(row.id)).status).toBe('RECONCILIATION_REQUIRED');
  expect(await accounting.getInvoices()).toHaveLength(1);
  expect((await db.getRepository(RegistrationClaim).find())[0]?.inFlight).toBe(
    true,
  );
  expect(
    (await service.reconcile(row.id)).registration?.reconciliation
      ?.summaryEquivalent,
  ).toBe(true);
});

it('retains uncertain absent claims until explicit request-completion/absence confirmation', async () => {
  jest
    .spyOn(accounting, 'createInvoice')
    .mockRejectedValueOnce(new Error('request outcome unknown'));
  const unknown = (await processFile()).invoice;
  const row = unknown;
  expect(unknown.registration?.reconciliation?.reason).toBe(
    'NO_REMOTE_RECORD_YET',
  );
  expect(await db.getRepository(RegistrationClaim).count()).toBe(1);
  await service.resolve(row.id, action(unknown), 'not_registered');
  expect(await db.getRepository(RegistrationClaim).count()).toBe(0);
});

it('does not re-register historical invoices after the accounting API loses memory on restart', async () => {
  await ready();
  execFileSync(
    'docker',
    [
      'compose',
      '-f',
      'compose.test.yaml',
      '-p',
      process.env.INTEGRATION_PROJECT!,
      'restart',
      'accounting-api',
    ],
    { stdio: 'pipe' },
  );
  for (let attempt = 0; ; attempt++) {
    try {
      await accounting.getHealth();
      break;
    } catch (error) {
      if (attempt >= 30) throw error;
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
  }
  expect(await accounting.getInvoices()).toHaveLength(0);
  expect((await processFile()).invoice.status).toBe('REGISTERED');
  const duplicate = await processFile('invoices/invoice_02.pdf');
  expect(duplicate.invoice.status).toBe('DUPLICATE');
  expect(await accounting.getInvoices()).toHaveLength(0);
});
