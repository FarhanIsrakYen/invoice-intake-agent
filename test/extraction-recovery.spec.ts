import { ConfigService } from '@nestjs/config';
import {
  validateEnvironment,
  type Environment,
} from '../src/config/environment';
import { DocumentLoader } from '../src/modules/extraction/document-loader.service';
import { ExtractionService } from '../src/modules/extraction/extraction.service';
import { ExtractionProviderError } from '../src/modules/extraction/extraction.errors';
import type { ExtractionProvider } from '../src/modules/extraction/extraction.provider';
import { unknownUsage } from '../src/modules/extraction/extraction.types';
import { textPdfReference } from './fixtures/extraction.fixtures';

const config = new ConfigService<Environment, true>(
  validateEnvironment({
    DATABASE_URL: 'postgresql://unused/unused',
    ACCOUNTING_API_URL: 'http://localhost:8080',
    ACCOUNTING_API_KEY: 'test',
    EXTRACTION_RETRY_BASE_MS: 1,
  }),
);
const output = () => ({
  rawExtraction: structuredClone(textPdfReference),
  rawText: 'mock response',
  usage: unknownUsage(),
  responseModelId: 'mock',
  finishReason: 'stop',
});

it('retries transient failures once, retains attempts and returns unmodified observations', async () => {
  const provider: ExtractionProvider = {
    modelId: 'mock',
    extract: jest
      .fn()
      .mockRejectedValueOnce(
        new ExtractionProviderError('TRANSIENT_PROVIDER_ERROR', true),
      )
      .mockResolvedValueOnce(output()),
  };
  const service = new ExtractionService(
    new DocumentLoader(config),
    provider,
    config,
  );
  const result = await service.extract('invoices/invoice_01.pdf');
  expect(result.status).toBe('succeeded');
  expect(result.rawExtraction).toEqual(textPdfReference);
  expect(result.attempts.map((attempt) => attempt.code)).toEqual([
    'TRANSIENT_PROVIDER_ERROR',
    null,
  ]);
});

it('rejects malformed AI output without retries and preserves diagnostics', async () => {
  const provider: ExtractionProvider = {
    modelId: 'mock',
    extract: jest
      .fn()
      .mockResolvedValue({ ...output(), rawExtraction: { currency: 'JPY' } }),
  };
  const service = new ExtractionService(
    new DocumentLoader(config),
    provider,
    config,
  );
  const result = await service.extract('invoices/invoice_01.pdf');
  expect(result.status).toBe('failed');
  expect(result.error?.code).toBe('INVALID_OUTPUT');
  expect(jest.mocked(provider).extract.mock.calls).toHaveLength(1);
  expect(result.attempts[0]?.rawText).toBe('mock response');
});

it('honors long quota retry waits by stopping rather than immediately retrying', async () => {
  const provider: ExtractionProvider = {
    modelId: 'mock',
    extract: jest
      .fn()
      .mockRejectedValue(
        new ExtractionProviderError('RATE_LIMITED', true, 60000),
      ),
  };
  const service = new ExtractionService(
    new DocumentLoader(config),
    provider,
    config,
  );
  const result = await service.extract('invoices/invoice_01.pdf');
  expect(result.status).toBe('failed');
  expect(result.error?.code).toBe('RATE_LIMITED');
  expect(jest.mocked(provider).extract.mock.calls).toHaveLength(1);
});
