import {
  Controller,
  Get,
  Header,
  HttpException,
  Param,
  ParseUUIDPipe,
  StreamableFile,
} from '@nestjs/common';
import { readFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { InvoicesService } from './invoices.service';
import { InvoiceWorkflowError } from './invoice.types';
import { invoiceStatusHtml, invoiceStatusScript } from './invoice-status.page';

@Controller('review')
export class InvoiceStatusController {
  constructor(private readonly invoices: InvoicesService) {}

  @Get()
  @Header('Cache-Control', 'no-store')
  @Header('X-Content-Type-Options', 'nosniff')
  @Header('X-Frame-Options', 'SAMEORIGIN')
  @Header('Content-Type', 'text/html; charset=utf-8')
  @Header(
    'Content-Security-Policy',
    "default-src 'none'; script-src 'self'; worker-src 'self'; style-src 'unsafe-inline'; img-src 'self'; connect-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'self'",
  )
  page(): string {
    return invoiceStatusHtml;
  }

  @Get('app.js')
  @Header('X-Content-Type-Options', 'nosniff')
  @Header('Content-Type', 'text/javascript; charset=utf-8')
  script(): string {
    return invoiceStatusScript;
  }

  @Get('pdf/:asset')
  @Header('X-Content-Type-Options', 'nosniff')
  async pdfModule(@Param('asset') asset: string) {
    if (!['pdf.mjs', 'pdf.worker.mjs'].includes(asset))
      throw new HttpException('NOT_FOUND', 404);
    return new StreamableFile(
      await readFile(join(this.pdfResources(), 'build', asset)),
      {
        type: 'text/javascript; charset=utf-8',
      },
    );
  }

  @Get('pdf/:group/:asset')
  @Header('X-Content-Type-Options', 'nosniff')
  async pdfResource(
    @Param('group') group: string,
    @Param('asset') asset: string,
  ) {
    if (
      !['cmaps', 'standard_fonts'].includes(group) ||
      !/^[a-zA-Z0-9_.-]+$/.test(asset) ||
      asset.includes('..')
    )
      throw new HttpException('NOT_FOUND', 404);
    try {
      return new StreamableFile(
        await readFile(join(this.pdfResources(), group, asset)),
        {
          type: 'application/octet-stream',
        },
      );
    } catch {
      throw new HttpException('NOT_FOUND', 404);
    }
  }

  private pdfResources(): string {
    return dirname(require.resolve('pdfjs-dist/package.json'));
  }

  @Get('api/invoices')
  @Header('Cache-Control', 'no-store')
  list() {
    return this.handle(async () =>
      (await this.invoices.list()).map((row) => ({
        id: row.id,
        originalFilename: row.originalFilename,
        status: row.status,
        revision: row.revision,
      })),
    );
  }

  @Get('api/invoices/:id')
  @Header('Cache-Control', 'no-store')
  get(@Param('id', new ParseUUIDPipe()) id: string) {
    return this.handle(() => this.invoices.get(id));
  }

  @Get('api/invoices/:id/document')
  @Header('Cache-Control', 'no-store')
  @Header('X-Content-Type-Options', 'nosniff')
  @Header('X-Frame-Options', 'SAMEORIGIN')
  document(@Param('id', new ParseUUIDPipe()) id: string) {
    return this.handle(async () => {
      const document = await this.invoices.document(id);
      return new StreamableFile(document.bytes, {
        type: document.mimeType,
        length: document.bytes.length,
      });
    });
  }

  private async handle<T>(operation: () => Promise<T>): Promise<T> {
    try {
      return await operation();
    } catch (error) {
      if (error instanceof InvoiceWorkflowError)
        throw new HttpException(
          error.code,
          error.code === 'INVOICE_NOT_FOUND' ? 404 : 409,
        );
      throw new HttpException('REVIEW_SERVICE_UNAVAILABLE', 503);
    }
  }
}
