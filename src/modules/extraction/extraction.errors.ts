import type { ProviderResult } from './extraction.types';
import type { ExtractionFailureCode } from './extraction.enum';

export class DocumentValidationError extends Error {
  constructor(readonly code: ExtractionFailureCode) {
    super(`Document validation failed: ${code}`);
    this.name = 'DocumentValidationError';
  }
}

export class ExtractionProviderError extends Error {
  declare readonly diagnostic: Omit<ProviderResult, 'rawExtraction'> | null;

  constructor(
    readonly code: ExtractionFailureCode,
    readonly retryable = false,
    readonly retryAfterMs: number | null = null,
    diagnostic: Omit<ProviderResult, 'rawExtraction'> | null = null,
  ) {
    super(`Extraction provider failed: ${code}`);
    this.name = 'ExtractionProviderError';
    Object.defineProperty(this, 'diagnostic', {
      value: diagnostic,
      enumerable: false,
    });
  }
}
