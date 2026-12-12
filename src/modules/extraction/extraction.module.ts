import { Module } from '@nestjs/common';
import { DocumentLoader } from './document-loader.service';
import { EXTRACTION_PROVIDER } from './extraction.provider';
import { ExtractionService } from './extraction.service';
import { GeminiExtractionProvider } from './gemini-extraction.provider';

@Module({
  providers: [
    DocumentLoader,
    GeminiExtractionProvider,
    { provide: EXTRACTION_PROVIDER, useExisting: GeminiExtractionProvider },
    ExtractionService,
  ],
  exports: [ExtractionService, DocumentLoader],
})
export class ExtractionModule {}
