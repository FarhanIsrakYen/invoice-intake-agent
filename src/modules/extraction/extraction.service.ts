import { Inject, Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import type { Environment } from '../../config/environment';
import { DocumentLoader } from './document-loader.service';
import {
  DocumentValidationError,
  ExtractionProviderError,
} from './extraction.errors';
import {
  EXTRACTION_PROVIDER,
  type ExtractionProvider,
} from './extraction.provider';
import { EXTRACTION_PROMPT_VERSION } from './extraction.prompt';
import { extractedInvoiceSchema } from './extraction.schema';
import type {
  DocumentMetadata,
  ExtractionAttempt,
  ExtractionResult,
  ValidatedDocument,
} from './extraction.types';
import { unknownUsage } from './extraction.types';
import type { ExtractionFailureCode } from './extraction.enum';

@Injectable()
export class ExtractionService {
  private active = 0;
  private readonly waiting: Array<() => void> = [];

  constructor(
    private readonly loader: DocumentLoader,
    @Inject(EXTRACTION_PROVIDER) private readonly provider: ExtractionProvider,
    private readonly config: ConfigService<Environment, true>,
  ) {}

  async extract(
    input: string | ValidatedDocument,
    declaredMimeType?: string,
  ): Promise<ExtractionResult> {
    const started = performance.now();
    const id = randomUUID();
    const attempts: ExtractionAttempt[] = [];
    let document: DocumentMetadata | null = null;
    let release: (() => void) | undefined;
    let result: ExtractionResult;
    const base = () => ({
      id,
      modelId: this.provider.modelId,
      promptVersion: EXTRACTION_PROMPT_VERSION,
      document,
      latencyMs: Math.round(performance.now() - started),
      attempts,
    });
    const failure = (code: ExtractionFailureCode): ExtractionResult => ({
      ...base(),
      status: 'failed',
      rawExtraction: null,
      error: { code },
    });

    try {
      release = await this.acquire();
      const loaded =
        typeof input === 'string'
          ? await this.loader.load(input, declaredMimeType)
          : input;
      document = {
        sourceReference: loaded.sourceReference,
        sha256: loaded.sha256,
        mimeType: loaded.mimeType,
        byteSize: loaded.byteSize,
      };
      const signal = AbortSignal.timeout(
        this.config.get('EXTRACTION_TIMEOUT_MS', { infer: true }),
      );
      const retries = this.config.get('EXTRACTION_MAX_RETRIES', {
        infer: true,
      });
      let code: ExtractionFailureCode = 'INTERNAL_ERROR';
      result = failure(code);
      for (let index = 0; index <= retries; index += 1) {
        const attemptStarted = performance.now();
        try {
          signal.throwIfAborted();
          const output = await this.provider.extract(loaded, signal);
          const parsed = extractedInvoiceSchema.safeParse(output.rawExtraction);
          if (!parsed.success)
            throw new ExtractionProviderError(
              'INVALID_OUTPUT',
              false,
              null,
              output,
            );
          attempts.push({
            attempt: index + 1,
            latencyMs: Math.round(performance.now() - attemptStarted),
            code: null,
            retryable: false,
            retryAfterMs: null,
            usage: output.usage,
            responseModelId: output.responseModelId,
            finishReason: output.finishReason,
            rawText: output.rawText,
          });
          result = {
            ...base(),
            status: 'succeeded',
            rawExtraction: parsed.data,
            error: null,
          };
          break;
        } catch (error) {
          const providerError =
            error instanceof ExtractionProviderError
              ? error
              : new ExtractionProviderError(
                  signal.aborted ? 'TIMEOUT' : 'INTERNAL_ERROR',
                );
          code = signal.aborted ? 'TIMEOUT' : providerError.code;
          attempts.push({
            attempt: index + 1,
            latencyMs: Math.round(performance.now() - attemptStarted),
            code,
            retryable: providerError.retryable,
            retryAfterMs: providerError.retryAfterMs,
            usage: providerError.diagnostic?.usage ?? unknownUsage(),
            responseModelId: providerError.diagnostic?.responseModelId ?? null,
            finishReason: providerError.diagnostic?.finishReason ?? null,
            rawText: providerError.diagnostic?.rawText ?? null,
          });
          result = failure(code);
          if (signal.aborted || !providerError.retryable || index === retries)
            break;
          const backoff = Math.max(
            providerError.retryAfterMs ?? 0,
            this.config.get('EXTRACTION_RETRY_BASE_MS', { infer: true }) *
              2 ** index +
              Math.floor(Math.random() * 100),
          );
          // Do not shorten a long server-requested wait and immediately hit the quota again.
          if (backoff > 30000) break;
          try {
            await delay(backoff, undefined, { signal });
          } catch {
            result = failure('TIMEOUT');
            break;
          }
        }
      }
    } catch (error) {
      result = failure(
        error instanceof DocumentValidationError ||
          error instanceof ExtractionProviderError
          ? error.code
          : 'INTERNAL_ERROR',
      );
    } finally {
      release?.();
    }

    return result;
  }

  private async acquire(): Promise<() => void> {
    if (
      this.active <
      this.config.get('EXTRACTION_MAX_CONCURRENCY', { infer: true })
    ) {
      this.active += 1;
    } else {
      if (this.waiting.length >= 20)
        throw new ExtractionProviderError('QUEUE_FULL');
      await new Promise<void>((resolveSlot) => this.waiting.push(resolveSlot));
    }
    return () => {
      const next = this.waiting.shift();
      if (next) next();
      else this.active -= 1;
    };
  }
}
