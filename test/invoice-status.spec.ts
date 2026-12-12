import type { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { InvoiceStatusController } from '../src/modules/invoices/invoice-status.controller';
import { InvoicesService } from '../src/modules/invoices/invoices.service';
import { InvoiceWorkflowError } from '../src/modules/invoices/invoice.types';
import { Invoice } from '../src/modules/invoices/invoice.entity';
import { DocumentLoader } from '../src/modules/extraction/document-loader.service';
import { DataSource } from 'typeorm';
import { runInNewContext } from 'node:vm';
import {
  invoiceStatusHtml,
  invoiceStatusScript,
} from '../src/modules/invoices/invoice-status.page';

describe('review screen wording', () => {
  const helpers = invoiceStatusScript.split("$('reload').addEventListener")[0];

  it('shows status and removes all editing and registration controls', () => {
    expect(runInNewContext(helpers + ";statusLabel('REGISTERED')")).toBe(
      'Registered',
    );
    expect(runInNewContext(helpers + ";statusLabel('NEEDS_REVIEW')")).toContain(
      'Not registered',
    );
    expect(invoiceStatusHtml).toContain('Registration problems');
    expect(invoiceStatusHtml).not.toMatch(/<input|<textarea|<form/);
    for (const removed of [
      'mutate(',
      'readDraft(',
      'markDirty(',
      'resolvedFields',
      "method:'POST'",
      'X-Invoice-Review',
    ])
      expect(invoiceStatusScript).not.toContain(removed);
  });

  it('shows the matching local invoice with a button to open it', async () => {
    const box = {
      hidden: true,
      textContent: '',
      replaceChildren: jest.fn<
        void,
        [{ textContent: string }, { textContent: string }]
      >(),
    };
    const fetchMatch = jest.fn().mockResolvedValue({
      ok: true,
      json: () =>
        Promise.resolve({
          id: 'original',
          originalFilename: 'invoice_01.pdf',
          draft: { invoiceNumber: 'INV-1', supplierName: 'Supplier' },
        }),
    });
    await runInNewContext(
      helpers +
        ";current = {status:'DUPLICATE',duplicateOf:'original'};renderDuplicate(current)",
      {
        fetch: fetchMatch,
        document: {
          getElementById: () => box,
          createElement: () => ({
            textContent: '',
            addEventListener: jest.fn(),
          }),
        },
      },
    );
    expect(fetchMatch).toHaveBeenCalledWith(
      '/review/api/invoices/original',
      {},
    );
    expect(box.hidden).toBe(false);
    const [description, button] = box.replaceChildren.mock.calls.at(-1)!;
    expect(description.textContent).toBe(
      'Duplicate of invoice_01.pdf — invoice INV-1 from Supplier.',
    );
    expect(button.textContent).toBe('View matching invoice');
  });

  it('identifies an accounting duplicate without inventing a local link', async () => {
    const box = { hidden: true, textContent: '', replaceChildren: jest.fn() };
    await runInNewContext(
      helpers +
        ";current = {status:'DUPLICATE',draft:{invoiceNumber:'INV-2',supplierName:'Supplier'}};renderDuplicate(current)",
      {
        document: { getElementById: () => box },
      },
    );
    expect(box.textContent).toContain(
      'numbered INV-2 from Supplier already exists in accounting',
    );
    expect(box.textContent).toContain('No linked invoice');
  });
});

describe('read-only invoice status HTTP screen', () => {
  let app: INestApplication;
  let url: string;
  const id = '4f742948-e383-42b3-bf4b-a7f82e25dfd4';
  const row = {
    id,
    revision: 2,
    originalFilename: 'invoice.pdf',
    status: 'NEEDS_REVIEW',
  };
  const service = {
    list: jest.fn(),
    get: jest.fn(),
    document: jest.fn(),
  };
  const action = { revision: 2, by: 'Reviewer', reference: 'Checked original' };
  const post = (path: string, body: unknown, header = true) =>
    fetch(url + path, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        ...(header ? { 'X-Invoice-Review': '1' } : {}),
      },
      body: JSON.stringify(body),
    });

  beforeAll(async () => {
    const module = await Test.createTestingModule({
      controllers: [InvoiceStatusController],
      providers: [{ provide: InvoicesService, useValue: service }],
    }).compile();
    app = module.createNestApplication();
    await app.listen(0, '127.0.0.1');
    url = `http://127.0.0.1:${((app.getHttpServer() as Server).address() as AddressInfo).port}/review`;
  });
  beforeEach(() => {
    Object.values(service).forEach((mock) => mock.mockReset());
    service.list.mockResolvedValue([row]);
    service.get.mockResolvedValue(row);
  });
  afterAll(async () => app.close());

  it('serves the screen and script with browser restrictions and no cached invoice data', async () => {
    const page = await fetch(url);
    expect(page.headers.get('content-type')).toContain('text/html');
    expect(page.headers.get('content-security-policy')).toContain(
      "script-src 'self'",
    );
    expect(page.headers.get('content-security-policy')).toContain(
      "worker-src 'self'",
    );
    expect(await page.text()).toContain('Invoice status');
    const script = await fetch(url + '/app.js');
    expect(script.headers.get('content-type')).toContain('text/javascript');
    expect(await script.text()).not.toContain('X-Invoice-Review');
    const list = await fetch(url + '/api/invoices');
    expect(list.headers.get('cache-control')).toBe('no-store');
    expect(await list.json()).toEqual([row]);
  });

  it('serves bundled PDF.js modules, worker, Japanese character maps and fonts from the same origin', async () => {
    for (const asset of ['pdf.mjs', 'pdf.worker.mjs']) {
      const response = await fetch(url + '/pdf/' + asset);
      expect(response.status).toBe(200);
      expect(response.headers.get('content-type')).toContain('text/javascript');
      expect((await response.text()).length).toBeGreaterThan(1000);
    }
    const cmap = await fetch(url + '/pdf/cmaps/Adobe-Japan1-UCS2.bcmap');
    expect(cmap.status).toBe(200);
    expect((await cmap.arrayBuffer()).byteLength).toBeGreaterThan(100);
    const font = await fetch(
      url + '/pdf/standard_fonts/LiberationSans-Regular.ttf',
    );
    expect(font.status).toBe(200);
    expect((await font.arrayBuffer()).byteLength).toBeGreaterThan(100);
    for (const path of [
      '/pdf/package.json',
      '/pdf/unknown/file',
      '/pdf/cmaps/missing.bcmap',
    ])
      expect((await fetch(url + path)).status).toBe(404);
  });

  it.each(['revise', 'approve'])(
    'removes the %s endpoint',
    async (actionName) => {
      expect(
        (await post('/api/invoices/' + id + '/' + actionName, action)).status,
      ).toBe(404);
    },
  );

  it('serves verified source bytes without a PDF-viewer disposition override and exposes changed-source failures', async () => {
    service.document.mockResolvedValue({
      bytes: Buffer.from('%PDF-test'),
      mimeType: 'application/pdf',
    });
    const response = await fetch(`${url}/api/invoices/${id}/document`);
    expect(response.headers.get('content-type')).toBe('application/pdf');
    expect(response.headers.get('content-disposition')).toBeNull();
    expect(await response.text()).toBe('%PDF-test');
    service.document.mockRejectedValue(
      new InvoiceWorkflowError('SOURCE_DOCUMENT_UNAVAILABLE_OR_CHANGED'),
    );
    expect((await fetch(`${url}/api/invoices/${id}/document`)).status).toBe(
      409,
    );
  });

  it('validates IDs and hides dependency error details', async () => {
    expect((await fetch(url + '/api/invoices/not-a-uuid')).status).toBe(400);
    service.get.mockRejectedValue(
      new InvoiceWorkflowError('INVOICE_NOT_FOUND'),
    );
    expect((await fetch(`${url}/api/invoices/${id}`)).status).toBe(404);
    service.get.mockRejectedValue(
      new Error('private filesystem and credentials'),
    );
    const response = await fetch(`${url}/api/invoices/${id}`);
    expect(response.status).toBe(503);
    expect(await response.text()).not.toContain('credentials');
  });
});

it('only previews source bytes matching the stored invoice document hash', async () => {
  const row = Object.assign(new Invoice(), {
    id: 'invoice',
    sourceReference: 'source.pdf',
    documentHash: 'original',
  });
  const load = jest
    .fn()
    .mockResolvedValue({ sha256: 'changed', bytes: Buffer.from('changed') });
  const module = await Test.createTestingModule({
    providers: [
      {
        provide: DataSource,
        useValue: {
          getRepository: () => ({ findOneBy: () => Promise.resolve(row) }),
        },
      },
      { provide: DocumentLoader, useValue: { load } },
      {
        provide: InvoicesService,
        useFactory: (db: DataSource, loader: DocumentLoader) => {
          // Only the source preview method is exercised; no model or accounting calls.
          const service = Object.create(
            InvoicesService.prototype,
          ) as InvoicesService;
          Object.assign(service, { db, loader });
          return service;
        },
        inject: [DataSource, DocumentLoader],
      },
    ],
  }).compile();
  const service = module.get(InvoicesService);
  await expect(service.document(row.id)).rejects.toMatchObject({
    code: 'SOURCE_DOCUMENT_UNAVAILABLE_OR_CHANGED',
  });
  load.mockResolvedValue({
    sha256: 'original',
    bytes: Buffer.from('original'),
  });
  await expect(service.document(row.id)).resolves.toMatchObject({
    sha256: 'original',
  });
  expect(load).toHaveBeenCalledWith('source.pdf');
  await module.close();
});
