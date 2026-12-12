import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { createHash } from 'node:crypto';
import { open } from 'node:fs/promises';
import { extname, resolve } from 'node:path';
import type { Environment } from '../../config/environment';
import { DocumentValidationError } from './extraction.errors';
import type { ValidatedDocument } from './extraction.types';
import type { DocumentMimeType } from './extraction.enum';

@Injectable()
export class DocumentLoader {
  constructor(private readonly config: ConfigService<Environment, true>) {}

  async load(
    filePath: string,
    declaredMimeType?: string,
  ): Promise<ValidatedDocument> {
    const sourceReference = resolve(filePath);
    const extension = extname(sourceReference).toLowerCase();
    const mimeType: DocumentMimeType | null =
      extension === '.pdf'
        ? 'application/pdf'
        : ['.jpg', '.jpeg'].includes(extension)
          ? 'image/jpeg'
          : null;
    if (
      !mimeType ||
      (declaredMimeType !== undefined && declaredMimeType !== mimeType)
    ) {
      throw new DocumentValidationError('UNSUPPORTED_MIME_TYPE');
    }
    try {
      const file = await open(sourceReference, 'r');
      try {
        const stat = await file.stat();
        if (!stat.isFile()) throw new DocumentValidationError('NOT_A_FILE');
        if (stat.size === 0) throw new DocumentValidationError('EMPTY_FILE');
        if (
          stat.size >
          this.config.get('EXTRACTION_MAX_FILE_BYTES', { infer: true })
        ) {
          throw new DocumentValidationError('FILE_TOO_LARGE');
        }
        const buffer = Buffer.alloc(stat.size + 1);
        let read = 0;
        while (read < buffer.length) {
          const chunk = await file.read(
            buffer,
            read,
            buffer.length - read,
            read,
          );
          if (chunk.bytesRead === 0) break;
          read += chunk.bytesRead;
        }
        const after = await file.stat();
        if (
          read !== stat.size ||
          after.size !== stat.size ||
          after.mtimeMs !== stat.mtimeMs
        ) {
          throw new DocumentValidationError('FILE_CHANGED');
        }
        const bytes = buffer.subarray(0, read);
        const signatureValid =
          mimeType === 'application/pdf'
            ? bytes.subarray(0, 5).toString('ascii') === '%PDF-'
            : bytes.length >= 4 &&
              bytes[0] === 0xff &&
              bytes[1] === 0xd8 &&
              bytes[2] === 0xff &&
              bytes[bytes.length - 2] === 0xff &&
              bytes[bytes.length - 1] === 0xd9;
        if (!signatureValid)
          throw new DocumentValidationError('SIGNATURE_MISMATCH');
        return {
          sourceReference,
          mimeType,
          byteSize: bytes.length,
          sha256: createHash('sha256').update(bytes).digest('hex'),
          bytes,
        };
      } finally {
        await file.close();
      }
    } catch (error) {
      if (error instanceof DocumentValidationError) throw error;
      const code =
        typeof error === 'object' && error !== null && 'code' in error
          ? error.code
          : null;
      throw new DocumentValidationError(
        code === 'ENOENT' ? 'FILE_NOT_FOUND' : 'FILE_UNREADABLE',
      );
    }
  }
}
