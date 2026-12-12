import { ConfigService } from '@nestjs/config';
import { inspect } from 'node:util';
import type { Environment } from '../src/config/environment';
import { AccountingClient } from '../src/modules/accounting/accounting.client';
import {
  type CreateAccountingInvoice,
} from '../src/modules/accounting/accounting.contracts';
import { accountingErrorStatus } from '../src/modules/accounting/accounting.enum';
import {
  AccountingAuthenticationError,
  AccountingBusinessError,
  AccountingInfrastructureError,
  AccountingRegistrationOutcomeUnknownError,
  AccountingRequestValidationError,
} from '../src/modules/accounting/accounting.errors';

const invoice: CreateAccountingInvoice = {
  partner_code: 'fixture-partner',
  invoice_number: 'fixture-invoice',
  issue_date: '2026-01-01',
  due_date: '2026-01-31',
  currency: 'JPY',
  lines: [
    {
      description: 'Fixture',
      quantity: null,
      unit: 'lot',
      unit_price: null,
      amount: 100,
      tax_code: 'fixture-tax',
    },
  ],
  subtotal: 100,
  tax_amount: 10,
  total_amount: 110,
};
const summary = {
  accounting_id: 'fixture-id',
  partner_code: invoice.partner_code,
  invoice_number: invoice.invoice_number,
  issue_date: invoice.issue_date,
  due_date: invoice.due_date,
  subtotal: invoice.subtotal,
  tax_amount: invoice.tax_amount,
  total_amount: invoice.total_amount,
  line_count: 1,
};
const health = { status: 'ok', registered_invoices: 0 };

function client(
  baseUrl = 'http://accounting.invalid/',
  timeoutMs = 1000,
): AccountingClient {
  return new AccountingClient(
    new ConfigService<Environment, true>({
      ACCOUNTING_API_URL: baseUrl,
      ACCOUNTING_API_KEY: 'secret-test-key',
      ACCOUNTING_API_TIMEOUT_MS: timeoutMs,
    }),
  );
}

function success(data: unknown, status = 200): Response {
  return Response.json({ success: true, data, error: null }, { status });
}

describe('AccountingClient response and failure boundaries', () => {
  let fetchMock: jest.SpyInstance<
    ReturnType<typeof fetch>,
    Parameters<typeof fetch>
  >;
  beforeEach(() => {
    fetchMock = jest.spyOn(global, 'fetch');
  });
  afterEach(() => jest.restoreAllMocks());

  it('does not authenticate health and uses a finite abort signal with no redirect following', async () => {
    fetchMock.mockResolvedValue(success(health));
    expect(await client().getHealth()).toEqual(health);
    expect(fetchMock).toHaveBeenCalledWith(
      'http://accounting.invalid/health',
      expect.objectContaining({
        method: 'GET',
        headers: { Accept: 'application/json' },
        redirect: 'manual',
      }),
    );
    expect(fetchMock.mock.calls[0]?.[1]?.signal).toBeInstanceOf(AbortSignal);
  });

  it('reads and authenticates supplier/tax masters without a hardcoded master', async () => {
    const partners = [
      {
        partner_code: 'new-code',
        name: '取引先',
        aliases: ['別名'],
        registration_no: 'new-registration',
      },
    ];
    const taxes = [{ tax_code: 'custom-code', rate: 0.08, label: 'Tax label' }];
    fetchMock
      .mockResolvedValueOnce(success({ partners }))
      .mockResolvedValueOnce(success({ tax_codes: taxes }));
    expect(await client().getPartners()).toEqual(partners);
    expect(await client().getTaxCodes()).toEqual(taxes);
    for (const [, options] of fetchMock.mock.calls) {
      expect(options?.headers).toMatchObject({
        'X-API-Key': 'secret-test-key',
      });
    }
  });

  it('reads the summary-only invoice contract', async () => {
    fetchMock.mockResolvedValue(success({ invoices: [summary] }));
    expect(await client().getInvoices()).toEqual([summary]);
  });

  it('detects an exact remote duplicate through authenticated GET without posting', async () => {
    fetchMock.mockResolvedValue(success({ invoices: [summary] }));
    expect(await client().checkDuplicate(invoice)).toEqual({
      status: 'found',
      matches: [summary],
    });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(fetchMock.mock.calls[0]?.[1]?.method).toBe('GET');
    expect(fetchMock.mock.calls[0]?.[1]?.headers).toMatchObject({
      'X-API-Key': 'secret-test-key',
    });
  });

  it('does not merge identities across suppliers or normalize invoice punctuation/zeros', async () => {
    fetchMock.mockResolvedValue(
      success({
        invoices: [
          { ...summary, partner_code: 'another-supplier' },
          { ...summary, invoice_number: '000-fixture-invoice' },
        ],
      }),
    );
    expect(await client().checkDuplicate(invoice)).toEqual({
      status: 'not_found',
      matches: [],
    });
  });

  it('reports multiple remote matches for human reconciliation instead of choosing one', async () => {
    const second = { ...summary, accounting_id: 'second-id' };
    fetchMock.mockResolvedValue(success({ invoices: [summary, second] }));
    expect(await client().checkDuplicate(invoice)).toEqual({
      status: 'multiple_matches',
      matches: [summary, second],
    });
  });

  it('sends one allowlisted JSON POST and validates its returned summary', async () => {
    fetchMock.mockResolvedValue(success(summary, 201));
    expect(
      await client().createInvoice({
        ...invoice,
        extra_bank_data: 'do not send',
      } as CreateAccountingInvoice),
    ).toEqual(summary);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(fetchMock).toHaveBeenCalledWith(
      'http://accounting.invalid/invoices',
      expect.objectContaining({
        method: 'POST',
        body: JSON.stringify(invoice),
      }),
    );
    expect(fetchMock.mock.calls[0]?.[1]?.headers).toMatchObject({
      'X-API-Key': 'secret-test-key',
      'Content-Type': 'application/json',
      Connection: 'close',
    });
  });

  it.each(Object.entries(accountingErrorStatus))(
    'classifies documented %s rejection definitively',
    async (code, status) => {
      fetchMock.mockResolvedValue(
        Response.json(
          {
            success: false,
            data: null,
            error: {
              code,
              message: 'SENSITIVE remote description',
              details: { received: 'SENSITIVE financial value' },
            },
          },
          { status },
        ),
      );
      const error: unknown = await client()
        .createInvoice(invoice)
        .catch((caught: unknown) => caught);
      expect(error).toBeInstanceOf(
        code === 'UNAUTHORIZED'
          ? AccountingAuthenticationError
          : AccountingBusinessError,
      );
      expect(error).toMatchObject({
        code,
        httpStatus: status,
        registrationOutcome: 'rejected',
      });
      expect(inspect(error)).not.toContain('SENSITIVE');
      expect(inspect(error)).not.toContain('secret-test-key');
      expect(fetchMock).toHaveBeenCalledTimes(1);
    },
  );

  it.each([
    { success: true, data: { status: 'ok' }, error: null },
    { success: true, data: health, error: { code: 'unexpected' } },
    { success: false, data: health, error: null },
    { success: 'true', data: health, error: null },
  ])('rejects malformed health envelopes', async (body) => {
    fetchMock.mockResolvedValue(Response.json(body));
    await expect(client().getHealth()).rejects.toMatchObject({
      reason: 'protocol',
      registrationOutcome: 'not_applicable',
    });
  });

  it('rejects a supplier response missing aliases or registration number', async () => {
    fetchMock.mockResolvedValue(
      success({ partners: [{ partner_code: 'x', name: 'x' }] }),
    );
    await expect(client().getPartners()).rejects.toBeInstanceOf(
      AccountingInfrastructureError,
    );
  });

  it('treats a POST network error as unknown and does not retry', async () => {
    fetchMock.mockRejectedValue(new Error('SENSITIVE connection cause'));
    await expect(client().createInvoice(invoice)).rejects.toMatchObject({
      name: 'AccountingRegistrationOutcomeUnknownError',
      reason: 'network',
      registrationOutcome: 'unknown',
    });
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it.each([302, 404, 429, 500, 503])(
    'treats unexpected POST HTTP %i as unknown',
    async (status) => {
      fetchMock.mockResolvedValue(new Response('untrusted body', { status }));
      await expect(client().createInvoice(invoice)).rejects.toMatchObject({
        reason: 'http',
        httpStatus: status,
        registrationOutcome: 'unknown',
      });
      expect(fetchMock).toHaveBeenCalledTimes(1);
    },
  );

  it('treats non-JSON POST success as unknown', async () => {
    fetchMock.mockResolvedValue(
      new Response('<html>not JSON</html>', { status: 201 }),
    );
    await expect(client().createInvoice(invoice)).rejects.toBeInstanceOf(
      AccountingRegistrationOutcomeUnknownError,
    );
  });

  it.each([
    [
      201,
      { success: true, data: { ...summary, total_amount: 999 }, error: null },
    ],
    [
      201,
      {
        success: true,
        data: { ...summary, invoice_number: 'some-other-invoice' },
        error: null,
      },
    ],
    [
      201,
      { success: true, data: { ...summary, total_amount: 1.5 }, error: null },
    ],
    [200, { success: true, data: summary, error: null }],
    [
      201,
      {
        success: false,
        data: null,
        error: { code: 'DUPLICATE_INVOICE', message: '', details: null },
      },
    ],
    [
      409,
      {
        success: false,
        data: null,
        error: { code: 'NEW_ERROR', message: '', details: null },
      },
    ],
    [
      409,
      {
        success: false,
        data: null,
        error: { code: 'DUPLICATE_INVOICE', message: '', details: [] },
      },
    ],
  ])(
    'treats contradictory/unrecognized POST responses as unknown (%s)',
    async (status, body) => {
      fetchMock.mockResolvedValue(Response.json(body, { status }));
      await expect(client().createInvoice(invoice)).rejects.toBeInstanceOf(
        AccountingRegistrationOutcomeUnknownError,
      );
      expect(fetchMock).toHaveBeenCalledTimes(1);
    },
  );

  it.each([
    { ...invoice, subtotal: Number.MAX_SAFE_INTEGER + 1 },
    { ...invoice, issue_date: '2026-02-30' },
    { ...invoice, lines: [] },
    { ...invoice, tax_amount: true },
  ])('rejects invalid transport shape before sending a POST', async (input) => {
    await expect(
      client().createInvoice(input as CreateAccountingInvoice),
    ).rejects.toMatchObject({
      name: AccountingRequestValidationError.name,
      registrationOutcome: 'not_submitted',
    });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('classifies GET network failures without implying a registration outcome', async () => {
    fetchMock.mockRejectedValue(new Error('connection closed'));
    await expect(client().getInvoices()).rejects.toMatchObject({
      reason: 'network',
      registrationOutcome: 'not_applicable',
    });
  });
});
