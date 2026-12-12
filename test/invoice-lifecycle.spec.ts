import { stableHash } from '../src/common/stable-json';
import { assertTransition } from '../src/modules/invoices/invoice.types';
import { extractionFingerprint } from '../src/modules/validation/normalization';
import { textPdfReference } from './fixtures/extraction.fixtures';
import { NestFactory } from '@nestjs/core';
import type { INestApplicationContext } from '@nestjs/common';
import { runInvoiceCli } from '../src/cli';
import { Invoice } from '../src/modules/invoices/invoice.entity';

jest.mock('dotenv/config', () => ({}));
// CLI dispatch is mocked below; do not bootstrap production configuration.
jest.mock('../src/app.module', () => ({ AppModule: jest.fn() }));

it.each(['process', 'process-directory'])(
  'CLI %s always uses automatic registration',
  async (command) => {
    const invoice = Object.assign(new Invoice(), {
      id: 'cli-test',
      status: 'REGISTERED',
      validationIssues: [],
    });
    const result = { invoice, exactDocumentDuplicate: false };
    const process = jest.fn().mockResolvedValue(result);
    const processDirectory = jest.fn().mockResolvedValue([result]);
    const app = {
      get: () => ({ process, processDirectory }),
      close: () => Promise.resolve(),
    } as unknown as INestApplicationContext;
    jest.spyOn(NestFactory, 'createApplicationContext').mockResolvedValue(app);
    jest.spyOn(console, 'log').mockImplementation(() => undefined);
    try {
      await runInvoiceCli([command, 'invoices']);
      expect(
        command === 'process' ? process : processDirectory,
      ).toHaveBeenCalledWith('invoices');
    } finally {
      jest.restoreAllMocks();
    }
  },
);
it.each(['revise', 'approve', 'draft-template'])(
  'removes the %s command',
  async (command) => {
    await expect(runInvoiceCli([command, 'invoice'])).rejects.toThrow(
      'UNKNOWN_COMMAND',
    );
  },
);
it.each([
  '--auto-register',
  '--no-auto-register',
  '--draft',
  '--resolve-field',
])('rejects removed option %s', async (option) => {
  await expect(runInvoiceCli(['process', 'invoice', option])).rejects.toThrow();
});

it.each([
  ['RECEIVED', 'NEEDS_REVIEW'],
  ['READY_TO_REGISTER', 'REGISTERING'],
  ['REGISTERING', 'REGISTERED'],
  ['REGISTERING', 'RECONCILIATION_REQUIRED'],
  ['RECONCILIATION_REQUIRED', 'REGISTERED'],
] as const)('allows explicit lifecycle transition %s -> %s', (from, to) =>
  expect(() => assertTransition(from, to)).not.toThrow(),
);

it.each([
  ['RECEIVED', 'REGISTERED'],
  ['NEEDS_REVIEW', 'REGISTERING'],
  ['REGISTERED', 'REGISTERING'],
  ['RECONCILIATION_REQUIRED', 'REGISTERING'],
  ['FAILED', 'REGISTERING'],
  ['FAILED', 'READY_TO_REGISTER'],
  ['DUPLICATE', 'READY_TO_REGISTER'],
  ['NEEDS_REVIEW', 'READY_TO_REGISTER'],
] as const)('rejects lifecycle bypass %s -> %s', (from, to) =>
  expect(() => assertTransition(from, to)).toThrow(),
);

it('hashes extraction and registration evidence independently of PostgreSQL JSONB key ordering', () => {
  expect(stableHash({ b: { z: 1, a: 2 }, a: [3, 4] })).toBe(
    stableHash({ a: [3, 4], b: { a: 2, z: 1 } }),
  );
  const reordered = Object.fromEntries(
    Object.entries(textPdfReference).reverse(),
  ) as typeof textPdfReference;
  expect(extractionFingerprint(reordered)).toBe(
    extractionFingerprint(textPdfReference),
  );
  expect(stableHash([1, 2])).not.toBe(stableHash([2, 1]));
});
