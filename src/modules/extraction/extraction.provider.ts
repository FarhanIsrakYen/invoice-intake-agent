import type { ProviderResult, ValidatedDocument } from './extraction.types';

export const EXTRACTION_PROVIDER = Symbol('EXTRACTION_PROVIDER');

export interface ExtractionProvider {
  readonly modelId: string;
  extract(
    document: ValidatedDocument,
    signal: AbortSignal,
  ): Promise<ProviderResult>;
}
