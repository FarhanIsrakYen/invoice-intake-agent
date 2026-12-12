import { ConfigService } from '@nestjs/config';
import { createHash } from 'node:crypto';
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  validateEnvironment,
  type Environment,
} from '../src/config/environment';
import { DocumentLoader } from '../src/modules/extraction/document-loader.service';

describe('DocumentLoader', () => {
  let directory: string;
  const loader = (maxBytes = 10485760) =>
    new DocumentLoader(
      new ConfigService<Environment, true>({
        ...validateEnvironment({
          DATABASE_URL: 'postgresql://unused/unused',
          ACCOUNTING_API_URL: 'http://localhost:8080',
        }),
        EXTRACTION_MAX_FILE_BYTES: maxBytes,
      }),
    );
  beforeEach(async () => {
    directory = await mkdtemp(join(tmpdir(), 'invoice-doc-'));
  });
  afterEach(async () => {
    await rm(directory, { recursive: true, force: true });
  });

  it.each([
    ['invoices/invoice_01.pdf', 'application/pdf'],
    ['invoices/invoice_04.jpg', 'image/jpeg'],
    ['invoices/invoice_09.pdf', 'application/pdf'],
  ])(
    'loads supplied %s without text-layer or OCR assumptions',
    async (path, mimeType) => {
      const document = await loader().load(path);
      expect(document.mimeType).toBe(mimeType);
      expect(document.sha256).toBe(
        createHash('sha256').update(document.bytes).digest('hex'),
      );
      expect(document.byteSize).toBe(document.bytes.length);
    },
  );

  it('hashes bytes, not filenames', async () => {
    const bytes = Buffer.from('%PDF-1.7\nfixture');
    const first = join(directory, 'wrong-supplier.pdf');
    const second = join(directory, 'wrong-amount.pdf');
    await writeFile(first, bytes);
    await writeFile(second, bytes);
    expect((await loader().load(first)).sha256).toBe(
      (await loader().load(second)).sha256,
    );
  });

  it('rejects missing files', async () => {
    await expect(
      loader().load(join(directory, 'missing.pdf')),
    ).rejects.toMatchObject({ code: 'FILE_NOT_FOUND' });
  });

  it('rejects directories even when their extension is allowed', async () => {
    const path = join(directory, 'folder.pdf');
    await mkdir(path);
    await expect(loader().load(path)).rejects.toMatchObject({
      code: expect.stringMatching(/NOT_A_FILE|FILE_UNREADABLE/) as unknown,
    });
  });

  it('rejects unsupported types and declared MIME mismatch', async () => {
    await expect(loader().load('anything.png')).rejects.toMatchObject({
      code: 'UNSUPPORTED_MIME_TYPE',
    });
    await expect(
      loader().load('invoices/invoice_01.pdf', 'image/jpeg'),
    ).rejects.toMatchObject({ code: 'UNSUPPORTED_MIME_TYPE' });
  });

  it.each([
    ['fake.pdf', Buffer.from('not a pdf')],
    ['fake.jpg', Buffer.from('%PDF-1.7')],
    ['truncated.jpg', Buffer.from([0xff, 0xd8, 0xff, 0x00])],
  ])('rejects invalid signatures: %s', async (name, bytes) => {
    const path = join(directory, name);
    await writeFile(path, bytes);
    await expect(loader().load(path)).rejects.toMatchObject({
      code: 'SIGNATURE_MISMATCH',
    });
  });

  it('rejects empty and oversized files', async () => {
    const path = join(directory, 'invoice.pdf');
    await writeFile(path, '');
    await expect(loader().load(path)).rejects.toMatchObject({
      code: 'EMPTY_FILE',
    });
    await writeFile(path, '%PDF-too-big');
    await expect(loader(5).load(path)).rejects.toMatchObject({
      code: 'FILE_TOO_LARGE',
    });
  });
});
