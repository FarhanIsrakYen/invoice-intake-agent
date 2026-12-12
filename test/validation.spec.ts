import {
  extractedInvoiceSchema,
  type ExtractedInvoice,
} from '../src/modules/extraction/extraction.schema';
import {
  normalizeDate,
  normalizeSupplierName,
} from '../src/modules/validation/normalization';
import {
  calculateTax,
  apiFloatTaxFloor,
} from '../src/modules/validation/money';
import { resolveSupplier } from '../src/modules/validation/supplier-resolution';
import { validateInvoice } from '../src/modules/validation/validate-invoice';
import { validateFinancials } from '../src/modules/validation/financial-validation';
import type { ValidationMasters } from '../src/modules/validation/validation.types';
import {
  textPdfReference,
  scannedJpegReference,
  scannedPdfReference,
} from './fixtures/extraction.fixtures';

// Master data here is a unit-test fixture, never a production lookup fallback.
export const fixtureMasters: ValidationMasters = {
  partners: [
    {
      partner_code: 'supplier-a',
      name: '株式会社山田製作所',
      aliases: ['ヤマダ製作所', '山田製作所'],
      registration_no: 'T1010001000101',
    },
    {
      partner_code: 'supplier-b',
      name: '有限会社佐藤商店',
      aliases: ['佐藤商店'],
      registration_no: 'T2020002000202',
    },
    {
      partner_code: 'supplier-c',
      name: '大阪機械工業株式会社',
      aliases: ['大阪機械'],
      registration_no: 'T4040004000404',
    },
  ],
  taxCodes: [
    { tax_code: 'T08', rate: 0.08, label: '8%' },
    { tax_code: 'T10', rate: 0.1, label: '10%' },
  ],
};
const valid = (): ExtractedInvoice => ({
  ...structuredClone(textPdfReference),
  currency: 'JPY',
});
const oneLine = (amount = 100, taxRate = 10): ExtractedInvoice => ({
  ...valid(),
  lines: [
    {
      description: 'Test line',
      quantity: null,
      unit: '式',
      unitPrice: null,
      amount,
      taxRate,
    },
  ],
  printedSubtotal: amount,
  printedTaxAmount: 10,
  printedTotalAmount: 110,
  printedTaxBreakdown: null,
});

describe('deterministic normalization and supplier resolution', () => {
  it.each([
    ['2026-01-07', '2026-01-07'],
    ['2026/1/7', '2026-01-07'],
    ['２０２６年１月７日', '2026-01-07'],
    ['令和8年2月5日', '2026-02-05'],
    ['令和元年5月1日', '2019-05-01'],
    ['2024-02-29', '2024-02-29'],
    ['1900-02-29', null],
    ['2026-02-30', null],
    ['2026-13-01', null],
    ['0000-01-01', null],
    ['01/07/2026', null],
    ['令和元年4月30日', null],
    ['令和0年5月1日', null],
    ['2026-01/07', null],
  ])('normalizes only an unambiguous real date: %s', (source, expected) => {
    expect(normalizeDate(source)).toBe(expected);
  });

  it('normalizes NFKC and Japanese whitespace without removing corporation markers or punctuation', () => {
    expect(normalizeSupplierName('　株式会社 山田\t製作所 ')).toBe(
      '株式会社山田製作所',
    );
    expect(normalizeSupplierName('みらいＩＴ')).toBe('みらいIT');
    expect(normalizeSupplierName('株式会社山田')).not.toBe(
      normalizeSupplierName('有限会社山田'),
    );
  });

  it('uses registration, then exact normalized name, then exact alias', () => {
    for (const [name, registration] of [
      ['ヤマダ製作所', 'Ｔ１０１０００１０００１０１'],
      [' 株式会社　山田製作所 ', null],
      ['ヤマダ製作所', null],
    ] as const) {
      expect(
        resolveSupplier(name, registration, fixtureMasters.partners).partner
          ?.partner_code,
      ).toBe('supplier-a');
    }
    expect(
      resolveSupplier(
        'ヤマダ製作所',
        'Ｔ１０１０００１０００１０１',
        fixtureMasters.partners,
      ).method,
    ).toBe('registration_number');
    expect(
      resolveSupplier(' 株式会社　山田製作所 ', null, fixtureMasters.partners)
        .method,
    ).toBe('name');
    expect(
      resolveSupplier('ヤマダ製作所', null, fixtureMasters.partners).method,
    ).toBe('alias');
  });

  it('blocks registration/name conflict and unknown supplied registration even with a known name', () => {
    expect(
      resolveSupplier(
        '有限会社佐藤商店',
        'T1010001000101',
        fixtureMasters.partners,
      ).issues[0]?.code,
    ).toBe('SUPPLIER_IDENTIFIER_CONFLICT');
    expect(
      resolveSupplier(
        '株式会社山田製作所',
        'T9999999999999',
        fixtureMasters.partners,
      ).partner,
    ).toBeNull();
  });

  it('blocks multiple aliases and unknown suppliers without fuzzy guessing', () => {
    const partners = [
      ...fixtureMasters.partners,
      {
        partner_code: 'other',
        name: '別会社',
        aliases: ['ヤマダ製作所'],
        registration_no: 'other-id',
      },
    ];
    expect(
      resolveSupplier('ヤマダ製作所', null, partners).issues[0]?.code,
    ).toBe('SUPPLIER_AMBIGUOUS');
    expect(
      resolveSupplier('ヤマ夕製作所', null, fixtureMasters.partners).partner,
    ).toBeNull();
  });

  it('keeps invoice punctuation/leading zeros, original names and original extraction snapshots', () => {
    const source = valid();
    source.invoiceNumber = ' 00/YM-001.a ';
    source.supplierName = ' 株式会社　山田製作所 ';
    const before = structuredClone(source);
    const result = validateInvoice(source, fixtureMasters);
    expect(result.payload?.invoice_number).toBe('00/YM-001.a');
    expect(result.normalized.originalSupplierName).toBe(source.supplierName);
    expect(result.originalExtraction).toEqual(before);
    expect(source).toEqual(before);
    if (result.originalExtraction.lines?.[0])
      result.originalExtraction.lines[0].amount = 1;
    expect(source.lines?.[0]?.amount).toBe(150000);
  });
});

describe('pure financial validation', () => {
  it('defaults missing currency with provenance and blocks explicit USD locally', () => {
    const source = valid();
    source.currency = null;
    const result = validateInvoice(source, fixtureMasters);
    expect(result.normalized.currency).toBe('JPY');
    expect(
      result.issues.filter((entry) => !entry.blocksRegistration),
    ).toContainEqual(
      expect.objectContaining({
        code: 'CURRENCY_DEFAULTED_JPY',
        fieldPath: 'currency',
        expected: 'JPY',
        blocksRegistration: false,
      }),
    );
    expect(result.registrationBlocked).toBe(false);
    expect(result.originalExtraction.currency).toBeNull();
    source.currency = 'USD';
    const usdResult = validateInvoice(source, fixtureMasters);
    expect(usdResult.registrationBlocked).toBe(true);
    expect(usdResult.payload).toBeNull();
    expect(usdResult.issues).toContainEqual(
      expect.objectContaining({
        code: 'UNSUPPORTED_CURRENCY',
        blocksRegistration: true,
      }),
    );
  });

  it('uses only one distinct printed summary rate for missing line rates', () => {
    const source = valid();
    source.lines!.forEach((line) => {
      line.taxRate = null;
    });
    const result = validateInvoice(source, fixtureMasters);
    expect(result.normalized.lines.map((line) => line.taxRate)).toEqual([
      10, 10, 10,
    ]);
    expect(
      result.issues
        .filter((entry) => !entry.blocksRegistration)
        .filter((entry) => entry.code === 'TAX_RATE_FROM_SUMMARY'),
    ).toHaveLength(3);
    expect(
      result.issues.filter((entry) => !entry.blocksRegistration),
    ).toContainEqual(
      expect.objectContaining({ fieldPath: 'lines.0.taxRate', expected: 10 }),
    );
    expect(result.registrationBlocked).toBe(false);
    expect(source.lines![0]!.taxRate).toBeNull();
    source.printedTaxBreakdown!.push({ rate: 8, taxableBase: 0, taxAmount: 0 });
    const ambiguous = validateInvoice(source, fixtureMasters);
    expect(ambiguous.normalized.lines[0]!.taxRate).toBeNull();
    expect(
      ambiguous.issues.filter((entry) => entry.blocksRegistration),
    ).toContainEqual(
      expect.objectContaining({
        code: 'UNSUPPORTED_TAX_RATE',
        fieldPath: 'lines.0.taxRate',
      }),
    );
    expect(ambiguous.payload).toBeNull();
  });

  it('runs mixed-rate calculations with the sum of printed tax rows, not an invented tax amount', () => {
    const source = oneLine();
    source.lines = [
      { ...source.lines![0]!, amount: 14, taxRate: 8 },
      { ...source.lines![0]!, amount: 5, taxRate: 10 },
    ];
    source.printedSubtotal = 19;
    source.printedTaxAmount = null;
    source.printedTotalAmount = 20;
    source.printedTaxBreakdown = [
      { rate: 8, taxableBase: 14, taxAmount: 1 },
      { rate: 10, taxableBase: 5, taxAmount: 0 },
    ];
    const result = validateInvoice(source, fixtureMasters);
    expect(result.normalized.printedTaxAmount).toBe(1);
    expect(result.calculation).toMatchObject({
      subtotal: '19',
      taxAmount: '1',
      totalAmount: '20',
    });
    expect(
      result.issues.filter((entry) => !entry.blocksRegistration),
    ).toContainEqual(
      expect.objectContaining({
        code: 'TAX_TOTAL_FROM_BREAKDOWN',
        fieldPath: 'printedTaxAmount',
        expected: 1,
      }),
    );
    expect(result.registrationBlocked).toBe(false);
    expect(source.printedTaxAmount).toBeNull();
    source.printedTaxBreakdown = null;
    expect(
      validateInvoice(source, fixtureMasters).issues.filter(
        (entry) => entry.blocksRegistration,
      ),
    ).toContainEqual(
      expect.objectContaining({
        code: 'INVALID_INTEGER_AMOUNT',
        fieldPath: 'printedTaxAmount',
      }),
    );
  });

  it.each([null, 0.5, Number.MAX_SAFE_INTEGER + 1])(
    'does not zero-fill or round an invalid printed tax row: %s',
    (taxAmount) => {
      const source = oneLine();
      source.printedTaxAmount = null;
      source.printedTaxBreakdown = [{ rate: 10, taxableBase: 100, taxAmount }];
      const result = validateInvoice(source, fixtureMasters);
      expect(result.normalized.printedTaxAmount).toBeNull();
      expect(result.payload).toBeNull();
      expect(
        result.issues
          .filter((entry) => !entry.blocksRegistration)
          .some((entry) => entry.code === 'TAX_TOTAL_FROM_BREAKDOWN'),
      ).toBe(false);
    },
  );

  it('blocks an unsafe printed tax sum rather than converting it to an unsafe number', () => {
    const source = oneLine();
    source.printedTaxAmount = null;
    source.printedTaxBreakdown = [
      { rate: 8, taxableBase: 0, taxAmount: Number.MAX_SAFE_INTEGER },
      { rate: 10, taxableBase: 100, taxAmount: 1 },
    ];
    const result = validateInvoice(source, fixtureMasters);
    expect(result.normalized.printedTaxAmount).toBeNull();
    expect(result.registrationBlocked).toBe(true);
  });

  it('exposes invoice09 one-yen mismatch even when currency and line rates were not extracted', () => {
    const source = structuredClone(scannedPdfReference);
    source.lines!.forEach((line) => {
      line.taxRate = null;
    });
    const result = validateInvoice(source, fixtureMasters);
    expect(source.lines!.map((line) => line.amount)).toEqual([101121, 32967]);
    expect(result.calculation).toMatchObject({
      subtotal: '134088',
      taxAmount: '13408',
      totalAmount: '147496',
    });
    expect(
      result.issues.filter((entry) => entry.blocksRegistration),
    ).toContainEqual(
      expect.objectContaining({
        code: 'TOTAL_AMOUNT_MISMATCH',
        actual: 147497,
        expected: '147496',
        blocksRegistration: true,
      }),
    );
    expect(result.payload).toBeNull();
  });

  it.each([
    [null, null],
    [null, 50],
    [2, null],
    [2, 50],
  ])(
    'preserves nullable quantity %s and unit price %s independently',
    (quantity, unitPrice) => {
      const source = oneLine();
      source.lines![0]!.quantity = quantity;
      source.lines![0]!.unitPrice = unitPrice;
      const result = validateInvoice(source, fixtureMasters);
      expect(result.registrationBlocked).toBe(false);
      expect(result.payload?.lines[0]).toMatchObject({
        quantity,
        unit_price: unitPrice,
        amount: 100,
      });
      expect(result.originalExtraction).toEqual(source);
    },
  );

  it.each(['invoiceNumber', 'issueDate', 'dueDate'] as const)(
    'reports a blocking issue at the missing required field %s',
    (field) => {
      const source = valid();
      source[field] = null;
      const result = validateInvoice(source, fixtureMasters);
      expect(
        result.issues.filter((entry) => entry.blocksRegistration),
      ).toContainEqual(
        expect.objectContaining({
          code: 'REQUIRED_FIELD',
          fieldPath: field,
          actual: null,
          severity: 'error',
          blocksRegistration: true,
        }),
      );
      expect(result.registrationBlocked).toBe(true);
      expect(result.payload).toBeNull();
    },
  );

  it('reports the due-date ordering error without changing either source date', () => {
    const source = valid();
    source.dueDate = '2026-01-06';
    const result = validateInvoice(source, fixtureMasters);
    expect(
      result.issues.filter((entry) => entry.blocksRegistration),
    ).toContainEqual(
      expect.objectContaining({
        code: 'DUE_DATE_BEFORE_ISSUE_DATE',
        fieldPath: 'dueDate',
        actual: '2026-01-06',
        expected: '>= 2026-01-07',
        blocksRegistration: true,
      }),
    );
    expect(result.originalExtraction.dueDate).toBe('2026-01-06');
    expect(result.payload).toBeNull();
  });

  it('produces an external payload only after all blocking checks pass', () => {
    const result = validateInvoice(valid(), fixtureMasters);
    expect(result.issues.filter((entry) => entry.blocksRegistration)).toEqual(
      [],
    );
    expect(result.registrationBlocked).toBe(false);
    expect(result.payload).toMatchObject({
      partner_code: 'supplier-a',
      issue_date: '2026-01-07',
      total_amount: 334400,
    });
    expect(result.payload?.lines[2]).toMatchObject({
      quantity: null,
      unit_price: null,
      amount: 18000,
    });
  });

  it('calculates mixed tax groups and checks their printed breakdown', () => {
    const source = valid();
    source.lines = [
      {
        description: 'コーヒー',
        quantity: 24,
        unit: '袋',
        unitPrice: 2800,
        amount: 67200,
        taxRate: 8,
      },
      {
        description: '紙コップ',
        quantity: 30,
        unit: '箱',
        unitPrice: 1200,
        amount: 36000,
        taxRate: 10,
      },
      {
        description: '水',
        quantity: 48,
        unit: '本',
        unitPrice: 180,
        amount: 8640,
        taxRate: 8,
      },
      {
        description: '配送',
        quantity: null,
        unit: '式',
        unitPrice: null,
        amount: 3500,
        taxRate: 10,
      },
    ];
    source.printedSubtotal = 115340;
    source.printedTaxAmount = 10017;
    source.printedTotalAmount = 125357;
    source.printedTaxBreakdown = [
      { rate: 8, taxableBase: 75840, taxAmount: 6067 },
      { rate: 10, taxableBase: 39500, taxAmount: 3950 },
    ];
    const result = validateInvoice(source, fixtureMasters);
    expect(result.registrationBlocked).toBe(false);
    expect(result.calculation?.taxAmount).toBe('10017');
    expect(result.payload?.total_amount).toBe(125357);
    expect(result.payload?.lines.map((line) => line.tax_code)).toEqual([
      'T08',
      'T10',
      'T08',
      'T10',
    ]);
  });

  it('floors once per tax-code subtotal, not per line', () => {
    const source = oneLine();
    source.lines = [7, 7, 5].map((amount, index) => ({
      description: 'Test',
      quantity: null,
      unit: '式',
      unitPrice: null,
      amount,
      taxRate: index === 2 ? 10 : 8,
    }));
    source.printedSubtotal = 19;
    source.printedTaxAmount = 1;
    source.printedTotalAmount = 20;
    const result = validateInvoice(source, fixtureMasters);
    expect(result.calculation?.taxAmount).toBe('1');
    expect(result.payload?.total_amount).toBe(20);
  });

  it('retains negative discounts and floors negative fractions toward negative infinity', () => {
    expect(calculateTax(-1n, 0.08)).toBe(-1n);
    const source = oneLine();
    source.lines = [450000, 120000, -30000].map((amount) => ({
      description: 'Service/discount',
      quantity: null,
      unit: '式',
      unitPrice: null,
      amount,
      taxRate: 10,
    }));
    source.printedSubtotal = 540000;
    source.printedTaxAmount = 54000;
    source.printedTotalAmount = 594000;
    expect(
      validateInvoice(source, fixtureMasters).payload?.lines[2]?.amount,
    ).toBe(-30000);
  });

  it.each([
    ['printedSubtotal', 'SUBTOTAL_MISMATCH'],
    ['printedTaxAmount', 'TAX_AMOUNT_MISMATCH'],
    ['printedTotalAmount', 'TOTAL_AMOUNT_MISMATCH'],
  ] as const)(
    'blocks %s mismatch without replacing printed values',
    (field, code) => {
      const source = valid();
      source[field] = (source[field] ?? 0) + 1;
      const result = validateInvoice(source, fixtureMasters);
      expect(
        result.issues
          .filter((entry) => entry.blocksRegistration)
          .some((entry) => entry.code === code),
      ).toBe(true);
      expect(result.payload).toBeNull();
      expect(result.normalized[field]).toBe(source[field]);
      expect(result.originalExtraction[field]).toBe(source[field]);
    },
  );

  it('detects the actual one-yen scanned-PDF discrepancy', () => {
    const source = { ...structuredClone(scannedPdfReference), currency: 'JPY' };
    const result = validateInvoice(source, fixtureMasters);
    expect(
      result.issues.filter((entry) => entry.blocksRegistration),
    ).toContainEqual(
      expect.objectContaining({
        code: 'TOTAL_AMOUNT_MISMATCH',
        fieldPath: 'printedTotalAmount',
        actual: 147497,
        expected: '147496',
        blocksRegistration: true,
      }),
    );
    expect(result.payload).toBeNull();
  });

  it.each([null, 1.5, Number.MAX_SAFE_INTEGER + 1, Infinity, NaN])(
    'rejects unsafe/missing monetary value %s',
    (amount) => {
      const source = oneLine();
      source.printedSubtotal = amount;
      expect(
        validateInvoice(source, fixtureMasters)
          .issues.filter((entry) => entry.blocksRegistration)
          .some((entry) => entry.code === 'INVALID_INTEGER_AMOUNT'),
      ).toBe(true);
    },
  );

  it('checks quantity × unit price exactly and enforces integer optional values', () => {
    const source = oneLine();
    source.lines = [
      {
        description: 'Test',
        unit: '式',
        quantity: 2,
        unitPrice: 60,
        amount: 100,
        taxRate: 10,
      },
    ];
    expect(
      validateInvoice(source, fixtureMasters).issues.filter(
        (entry) => entry.blocksRegistration,
      ),
    ).toContainEqual(
      expect.objectContaining({
        code: 'LINE_AMOUNT_MISMATCH',
        fieldPath: 'lines.0.amount',
        expected: '120',
      }),
    );
    source.lines[0]!.quantity = 1.5;
    expect(
      validateInvoice(source, fixtureMasters).issues.filter(
        (entry) => entry.blocksRegistration,
      ),
    ).toContainEqual(
      expect.objectContaining({
        code: 'INVALID_INTEGER_AMOUNT',
        fieldPath: 'lines.0.quantity',
      }),
    );
  });

  it('blocks unsafe aggregate arithmetic even when individual lines are safe integers', () => {
    const source = oneLine();
    source.lines = [Number.MAX_SAFE_INTEGER, Number.MAX_SAFE_INTEGER].map(
      (amount) => ({
        description: 'Test',
        unit: '式',
        quantity: null,
        unitPrice: null,
        amount,
        taxRate: 10,
      }),
    );
    const result = validateInvoice(source, fixtureMasters);
    expect(
      result.issues
        .filter((entry) => entry.blocksRegistration)
        .some((entry) => entry.code === 'UNSAFE_COMPUTED_AMOUNT'),
    ).toBe(true);
    expect(() => JSON.stringify(result)).not.toThrow();
    expect(result.payload).toBeNull();
  });

  it('detects immutable API floating-point divergence using BigInt, not unsafe monetary multiplication', () => {
    const amount = 8000000000000009n;
    expect(calculateTax(amount, 0.1)).toBe(800000000000000n);
    expect(apiFloatTaxFloor(amount, 0.1)).toBe(800000000000001n);
    const source = oneLine(Number(amount));
    source.printedTaxAmount = 800000000000000;
    source.printedTotalAmount = 8800000000000009;
    const result = validateInvoice(source, fixtureMasters);
    expect(
      result.issues
        .filter((entry) => entry.blocksRegistration)
        .some((entry) => entry.code === 'API_TAX_ROUNDING_DIVERGENCE'),
    ).toBe(true);
    expect(result.payload).toBeNull();
  });

  it.each([
    { issueDate: '2026-02-30' },
    { dueDate: '01/02/26' },
    { dueDate: '2026-01-01', issueDate: '2026-01-07' },
    { invoiceNumber: null },
    { invoiceNumber: '\n\t' },
    { lines: [] },
  ])('blocks missing/invalid required fields %j', (override) => {
    const result = validateInvoice({ ...valid(), ...override }, fixtureMasters);
    expect(result.registrationBlocked).toBe(true);
    expect(result.payload).toBeNull();
  });

  it('requires line descriptions/units and does not infer a tax rate', () => {
    const source = oneLine();
    source.lines = [
      {
        description: null,
        unit: null,
        quantity: null,
        unitPrice: null,
        amount: 100,
        taxRate: null,
      },
    ];
    const result = validateInvoice(source, fixtureMasters);
    expect(
      result.issues
        .filter((entry) => entry.blocksRegistration)
        .map((entry) => entry.fieldPath),
    ).toEqual(
      expect.arrayContaining([
        'lines.0.description',
        'lines.0.unit',
        'lines.0.taxRate',
      ]),
    );
    expect(result.payload).toBeNull();
  });

  it('blocks unsupported tax rates and ambiguous rate mappings', () => {
    expect(validateInvoice(oneLine(100, 7), fixtureMasters).payload).toBeNull();
    const masters = {
      ...fixtureMasters,
      taxCodes: [
        ...fixtureMasters.taxCodes,
        { tax_code: 'another-10', rate: 0.1, label: 'Ambiguous' },
      ],
    };
    expect(
      validateInvoice(oneLine(), masters)
        .issues.filter((entry) => entry.blocksRegistration)
        .some((entry) => entry.code === 'AMBIGUOUS_TAX_RATE'),
    ).toBe(true);
  });

  it('validates supplier membership even when called directly on a normalized draft', () => {
    const invoice = validateInvoice(valid(), fixtureMasters).normalized;
    invoice.partnerCode = 'fabricated';
    expect(
      validateFinancials(invoice, fixtureMasters).issues.some(
        (entry) => entry.code === 'PARTNER_NOT_FOUND',
      ),
    ).toBe(true);
  });

  it('rejects a manually edited tax code that contradicts the source rate', () => {
    const invoice = validateInvoice(valid(), fixtureMasters).normalized;
    invoice.lines[0]!.taxCode = 'T08';
    expect(
      validateFinancials(invoice, fixtureMasters).issues.some(
        (entry) => entry.code === 'TAX_CODE_RATE_MISMATCH',
      ),
    ).toBe(true);
  });

  it('checks printed tax breakdowns independently of aggregate totals', () => {
    const source = valid();
    source.printedTaxBreakdown = [
      { rate: 10, taxableBase: 304001, taxAmount: 30400 },
    ];
    expect(
      validateInvoice(source, fixtureMasters)
        .issues.filter((entry) => entry.blocksRegistration)
        .some((entry) => entry.code === 'TAX_BREAKDOWN_MISMATCH'),
    ).toBe(true);
  });
});

describe('automatic registration source gates', () => {
  it('blocks financial handwriting without an override', () => {
    const source = structuredClone(scannedJpegReference);
    source.handwrittenAnnotations![0]!.relatedField = 'payment';
    const result = validateInvoice(source, fixtureMasters);
    expect(result.payload).toBeNull();
    expect(result.issues).toContainEqual(
      expect.objectContaining({
        code: 'HANDWRITTEN_REVIEW_REQUIRED',
        blocksRegistration: true,
      }),
    );
  });

  it.each(['issueDate', 'dueDate', 'amount', 'payment'] as const)(
    'blocks handwriting classified as %s',
    (relatedField) => {
      const source = valid();
      source.handwrittenAnnotations = [
        { text: 'Changed printed value', page: 1, relatedField },
      ];
      const result = validateInvoice(source, fixtureMasters);
      expect(
        result.issues.filter((entry) => entry.blocksRegistration),
      ).toContainEqual(
        expect.objectContaining({
          code: 'HANDWRITTEN_REVIEW_REQUIRED',
          blocksRegistration: true,
        }),
      );
      expect(result.payload).toBeNull();
    },
  );

  it.each(['other'] as const)(
    'parses %s and notes non-financial handwriting without blocking',
    (relatedField) => {
      const source = valid();
      source.handwrittenAnnotations = [{ text: '受領', page: 1, relatedField }];
      const parsed = extractedInvoiceSchema.parse(source);
      const result = validateInvoice(parsed, fixtureMasters);
      expect(
        result.issues.filter((entry) => !entry.blocksRegistration),
      ).toContainEqual(
        expect.objectContaining({
          code: 'HANDWRITING_NOTED',
          severity: 'warning',
          blocksRegistration: false,
        }),
      );
      expect(result.registrationBlocked).toBe(false);
    },
  );

  it('accepts old free-form stored field labels without losing payment-related blocking', () => {
    const source = {
      ...valid(),
      handwrittenAnnotations: [
        { text: '至急', page: 1, relatedField: 'recipient' },
        {
          text: 'Account change',
          page: 1,
          relatedField: 'paymentInstructions',
        },
      ],
    };
    const parsed = extractedInvoiceSchema.parse(source);
    expect(
      parsed.handwrittenAnnotations!.map((note) => note.relatedField),
    ).toEqual([null, 'payment']);
    const result = validateInvoice(parsed, fixtureMasters);
    expect(
      result.issues.filter((entry) => entry.blocksRegistration),
    ).toContainEqual(
      expect.objectContaining({
        code: 'HANDWRITTEN_REVIEW_REQUIRED',
        fieldPath: 'handwrittenAnnotations.0',
      }),
    );
    expect(
      result.issues.filter((entry) => entry.blocksRegistration),
    ).toContainEqual(
      expect.objectContaining({
        code: 'HANDWRITTEN_REVIEW_REQUIRED',
        fieldPath: 'handwrittenAnnotations.1',
      }),
    );
  });

  it('blocks arithmetic errors and missing required fields alongside ambiguity', () => {
    const source = valid();
    source.printedTotalAmount = 1;
    source.invoiceNumber = null;
    source.uncertainFields = [
      {
        fieldPath: 'printedTotalAmount',
        reason: 'Conflicting handwriting',
        candidates: ['1', '334400'],
      },
    ];
    const result = validateInvoice(source, fixtureMasters);
    expect(
      result.issues
        .filter((entry) => entry.blocksRegistration)
        .some((entry) => entry.code === 'TOTAL_AMOUNT_MISMATCH'),
    ).toBe(true);
    expect(result.payload).toBeNull();
  });

  it('blocks master unavailability without fabricating a missing-supplier conclusion', () => {
    const result = validateInvoice(valid(), null);
    expect(
      result.issues
        .filter((entry) => entry.blocksRegistration)
        .map((entry) => entry.code),
    ).toEqual(['MASTER_DATA_UNAVAILABLE']);
    expect(result.payload).toBeNull();
  });
});

const source = () => structuredClone(textPdfReference);

it('defaults missing currency to JPY without domestic evidence and records its provenance', () => {
  const invoice = source();
  expect(
    validateInvoice(invoice, fixtureMasters).normalized.currencySource,
  ).toBe('default_policy');
  invoice.currency = '円';
  expect(
    validateInvoice(invoice, fixtureMasters).normalized.currencySource,
  ).toBe('explicit');
  invoice.currency = null;
  invoice.taxRegistrationNumber = null;
  expect(validateInvoice(invoice, fixtureMasters)).toMatchObject({
    normalized: { currency: 'JPY', currencySource: 'default_policy' },
  });
  expect(
    validateInvoice(invoice, fixtureMasters).issues.some(
      (entry) => entry.code === 'UNSUPPORTED_CURRENCY',
    ),
  ).toBe(false);
  expect(invoice.currency).toBeNull();
});

it.each(['¥', '￥', ' ¥ '])(
  'recognizes yen currency %j as explicit JPY',
  (currency) => {
    const result = validateInvoice({ ...valid(), currency }, fixtureMasters);
    expect(result.normalized).toMatchObject({
      currency: 'JPY',
      currencySource: 'explicit',
    });
    expect(result.registrationBlocked).toBe(false);
    expect(result.payload?.currency).toBe('JPY');
    expect(result.originalExtraction.currency).toBe(currency);
  },
);

it.each(['', '  '])('defaults blank currency %j to JPY', (currency) => {
  const result = validateInvoice({ ...valid(), currency }, fixtureMasters);
  expect(result.normalized).toMatchObject({
    currency: 'JPY',
    currencySource: 'default_policy',
  });
  expect(result.registrationBlocked).toBe(false);
});

it('blocks conflicting currency evidence despite an explicit JPY value', () => {
  const invoice = source();
  invoice.currency = 'JPY';
  invoice.evidence!.push({ fieldPath: 'currency', page: 1, quote: 'USD' });
  const result = validateInvoice(invoice, fixtureMasters);
  expect(result.registrationBlocked).toBe(true);
  expect(result.payload).toBeNull();
  expect(result.issues).toContainEqual(
    expect.objectContaining({
      code: 'CURRENCY_REVIEW_REQUIRED',
      blocksRegistration: true,
    }),
  );
});

it.each(['USD', null])(
  'blocks currency ambiguity and handwriting for %j',
  (currency) => {
    const invoice = valid();
    invoice.currency = currency;
    invoice.uncertainFields = [
      {
        fieldPath: 'currency',
        reason: 'Unclear currency',
        candidates: ['USD', 'JPY'],
      },
    ];
    invoice.handwrittenAnnotations = [
      { text: 'Currency unclear', page: 1, relatedField: 'currency' },
    ];
    const result = validateInvoice(invoice, fixtureMasters);
    expect(result.registrationBlocked).toBe(true);
    expect(result.payload).toBeNull();
    expect(result.originalExtraction.currency).toBe(currency);
  },
);

it.each([null, 'other', 'unknown'])(
  'requires review for unclassified financial text: %s',
  (relatedField) => {
    const invoice = extractedInvoiceSchema.parse({
      ...source(),
      handwrittenAnnotations: [
        { text: 'Change account to 1234', page: 1, relatedField },
      ],
    });
    expect(validateInvoice(invoice, fixtureMasters).issues).toContainEqual(
      expect.objectContaining({
        code: 'HANDWRITTEN_REVIEW_REQUIRED',
        blocksRegistration: true,
      }),
    );
  },
);

it('does not propagate a summary rate with conflicting line evidence or incomplete coverage', () => {
  const invoice = source();
  invoice.lines![0]!.taxRate = 8;
  invoice.lines![1]!.taxRate = null;
  expect(
    validateInvoice(invoice, fixtureMasters).normalized.lines[1]!.taxRate,
  ).toBeNull();
  invoice.lines![0]!.taxRate = 10;
  invoice.printedTaxBreakdown![0]!.taxableBase = 1;
  expect(
    validateInvoice(invoice, fixtureMasters).normalized.lines[1]!.taxRate,
  ).toBeNull();
});

it('reports independent subtotal and total errors without a complete tax calculation', () => {
  const invoice = source();
  invoice.lines!.forEach((line) => {
    line.taxRate = null;
  });
  invoice.printedTaxBreakdown = null;
  invoice.printedSubtotal! += 1;
  const result = validateInvoice(invoice, fixtureMasters);
  expect(result.calculation).toBeNull();
  expect(result.issues.map((entry) => entry.code)).toEqual(
    expect.arrayContaining(['SUBTOTAL_MISMATCH', 'TOTAL_AMOUNT_MISMATCH']),
  );
  expect(result.payload).toBeNull();
});
