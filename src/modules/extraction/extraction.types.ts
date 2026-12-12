import type { ExtractedInvoice } from './extraction.schema';
import type { DocumentMimeType, ExtractionFailureCode } from './extraction.enum';

export interface DocumentMetadata {
  sourceReference: string;
  sha256: string;
  mimeType: DocumentMimeType;
  byteSize: number;
}
export interface ValidatedDocument extends DocumentMetadata {
  bytes: Buffer;
}
export interface TokenUsage {
  inputTokens: number | null;
  outputTokens: number | null;
  reasoningTokens: number | null;
  totalTokens: number | null;
}
export const unknownUsage = (): TokenUsage => ({
  inputTokens: null,
  outputTokens: null,
  reasoningTokens: null,
  totalTokens: null,
});

export interface ProviderResult {
  rawExtraction: unknown;
  rawText: string;
  usage: TokenUsage;
  responseModelId: string | null;
  finishReason: string | null;
}
export interface ExtractionAttempt {
  attempt: number;
  latencyMs: number;
  code: ExtractionFailureCode | null;
  retryable: boolean;
  retryAfterMs: number | null;
  usage: TokenUsage;
  responseModelId: string | null;
  finishReason: string | null;
  rawText: string | null;
}
interface ExtractionBase {
  id: string;
  modelId: string;
  promptVersion: string;
  document: DocumentMetadata | null;
  latencyMs: number;
  attempts: ExtractionAttempt[];
}
export type ExtractionResult = ExtractionBase &
  (
    | { status: 'succeeded'; rawExtraction: ExtractedInvoice; error: null }
    | {
        status: 'failed';
        rawExtraction: null;
        error: { code: ExtractionFailureCode };
      }
  );
