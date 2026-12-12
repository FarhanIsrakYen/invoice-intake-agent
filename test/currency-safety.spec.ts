import { textPdfReference } from './fixtures/extraction.fixtures';
import { validateInvoice } from '../src/modules/validation/validate-invoice';
import type { ValidationMasters } from '../src/modules/validation/validation.types';

const masters: ValidationMasters = {
  partners: [
    {
      partner_code: 'P-1001',
      name: textPdfReference.supplierName!,
      registration_no: textPdfReference.taxRegistrationNumber!,
      aliases: [],
    },
  ],
  taxCodes: [{ tax_code: 'T10', rate: 0.1, label: '10%' }],
};
const source = () => ({
  ...structuredClone(textPdfReference),
  currency: 'JPY' as string | null,
});

it.each(['USD', 'EUR', 'CNY', 'GBP', 'unknown'])(
  'rejects unsupported currency %s',
  (currency) => {
    const invoice = { ...source(), currency };
    expect(validateInvoice(invoice, masters).payload).toBeNull();
  },
);

it('blocks conflicting currency evidence even when the extracted currency is JPY', () => {
  const invoice = source();
  invoice.uncertainFields = [
    {
      fieldPath: 'currency',
      reason: 'conflicting symbols',
      candidates: ['USD', 'JPY'],
    },
  ];
  invoice.handwrittenAnnotations = [
    { text: 'USD -> JPY?', page: 1, relatedField: 'currency' },
  ];
  const result = validateInvoice(invoice, masters);
  expect(result.payload).toBeNull();
  expect(
    result.issues
      .filter((issue) => issue.blocksRegistration)
      .map((issue) => issue.code),
  ).toEqual(
    expect.arrayContaining([
      'CURRENCY_REVIEW_REQUIRED',
      'UNRESOLVED_AMBIGUITY',
      'HANDWRITTEN_REVIEW_REQUIRED',
    ]),
  );
});

it.each(['evidence', 'uncertainFields', 'handwrittenAnnotations'] as const)(
  'blocks missing source assessment %s',
  (field) => {
    const invoice = source();
    invoice[field] = null;
    expect(validateInvoice(invoice, masters).payload).toBeNull();
  },
);

it('requires complete distinct page coverage', () => {
  const invoice = { ...source(), documentPageCount: 2, pagesRead: [1, 1] };
  expect(validateInvoice(invoice, masters).payload).toBeNull();
  invoice.pagesRead = [1, 2];
  expect(validateInvoice(invoice, masters).payload).not.toBeNull();
});
