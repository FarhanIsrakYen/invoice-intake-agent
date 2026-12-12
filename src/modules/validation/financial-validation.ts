import type {
  NormalizedInvoice,
  FinancialCalculation,
  ValidationIssue,
  ValidationMasters,
} from './validation.types';
import { issue } from './validation.types';
import { isCalendarDate, taxCodesForRate } from './normalization';
import {
  apiFloatTaxFloor,
  calculateTax,
  isSafeBigInt,
  isSafeInteger,
} from './money';

export function validateFinancials(
  invoice: NormalizedInvoice,
  masters: ValidationMasters,
): {
  issues: ValidationIssue[];
  calculation: FinancialCalculation | null;
} {
  const issues: ValidationIssue[] = [];
  const required = (value: string | null, path: string) => {
    if (!value?.trim())
      issues.push(
        issue(
          'REQUIRED_FIELD',
          path,
          'A nonempty source-supported value is required.',
          value,
        ),
      );
  };
  required(invoice.invoiceNumber, 'invoiceNumber');
  if (invoice.invoiceNumber && /[\p{Cc}\p{Cf}]/u.test(invoice.invoiceNumber)) {
    issues.push(
      issue(
        'INVALID_INVOICE_NUMBER',
        'invoiceNumber',
        'Invoice numbers must not contain control characters.',
        invoice.invoiceNumber,
      ),
    );
  }
  for (const field of ['issueDate', 'dueDate'] as const) {
    required(invoice[field], field);
    if (invoice[field] && !isCalendarDate(invoice[field])) {
      issues.push(
        issue(
          'INVALID_DATE',
          field,
          'A real date in YYYY-MM-DD format is required.',
          invoice[field],
          'YYYY-MM-DD',
        ),
      );
    }
  }
  if (
    invoice.issueDate &&
    invoice.dueDate &&
    isCalendarDate(invoice.issueDate) &&
    isCalendarDate(invoice.dueDate) &&
    invoice.dueDate < invoice.issueDate
  ) {
    issues.push(
      issue(
        'DUE_DATE_BEFORE_ISSUE_DATE',
        'dueDate',
        'Due date precedes issue date.',
        invoice.dueDate,
        `>= ${invoice.issueDate}`,
      ),
    );
  }
  if (invoice.currency !== 'JPY')
    issues.push(
      issue(
        'UNSUPPORTED_CURRENCY',
        'currency',
        'Only JPY is supported. Resolve the source currency before registration; no conversion is performed.',
        invoice.currency,
        'JPY',
      ),
    );
  if (
    !invoice.partnerCode ||
    !masters.partners.some(
      (partner) => partner.partner_code === invoice.partnerCode,
    )
  ) {
    issues.push(
      issue(
        'PARTNER_NOT_FOUND',
        'partnerCode',
        'The resolved supplier must exist in the current API master.',
        invoice.partnerCode,
      ),
    );
  }
  const codes = new Map<string, number>();
  for (const tax of masters.taxCodes) {
    if (
      codes.has(tax.tax_code) ||
      !Number.isFinite(tax.rate) ||
      tax.rate < 0 ||
      tax.rate > 1
    ) {
      issues.push(
        issue(
          'INVALID_TAX_MASTER',
          'masters.taxCodes',
          'Tax codes must be unique with finite rates between zero and one.',
          tax.tax_code,
        ),
      );
    }
    codes.set(tax.tax_code, tax.rate);
  }
  if (
    new Set(masters.partners.map((partner) => partner.partner_code)).size !==
    masters.partners.length
  ) {
    issues.push(
      issue(
        'INVALID_SUPPLIER_MASTER',
        'masters.partners',
        'Supplier codes must be unique.',
        masters.partners.map((partner) => partner.partner_code),
      ),
    );
  }
  const money = (value: number | null, path: string): value is number => {
    if (!isSafeInteger(value)) {
      issues.push(
        issue(
          'INVALID_INTEGER_AMOUNT',
          path,
          'A finite safe integer JPY amount is required; missing values cannot be zero-filled.',
          typeof value === 'number' && !Number.isFinite(value)
            ? String(value)
            : value,
          'safe integer',
        ),
      );
      return false;
    }
    return true;
  };
  for (const field of [
    'printedSubtotal',
    'printedTaxAmount',
    'printedTotalAmount',
  ] as const)
    money(invoice[field], field);
  if (invoice.lines.length === 0)
    issues.push(
      issue(
        'LINES_REQUIRED',
        'lines',
        'At least one complete line item is required.',
        invoice.lines,
        'at least one line',
      ),
    );

  let canCalculate =
    invoice.lines.length > 0 &&
    !issues.some((entry) => entry.code === 'INVALID_TAX_MASTER');
  let subtotal = 0n;
  const grouped = new Map<string, bigint>();
  for (const [index, line] of invoice.lines.entries()) {
    const path = `lines.${index}`;
    required(line.description, `${path}.description`);
    required(line.unit, `${path}.unit`);
    for (const field of ['quantity', 'unitPrice'] as const) {
      if (line[field] !== null) money(line[field], `${path}.${field}`);
    }
    const validAmount = money(line.amount, `${path}.amount`);
    if (line.quantity === null || line.unitPrice === null)
      issues.push(
        issue(
          'LINE_ARITHMETIC_UNCHECKED',
          path,
          'Nullable quantity/unit price are permitted; multiplication cannot be independently checked for this line.',
          { quantity: line.quantity, unitPrice: line.unitPrice },
          null,
          'warning',
        ),
      );
    const knownTax = line.taxCode !== null && codes.has(line.taxCode);
    if (
      knownTax &&
      !taxCodesForRate(line.taxRate, masters.taxCodes).some(
        (tax) => tax.tax_code === line.taxCode,
      )
    ) {
      issues.push(
        issue(
          'TAX_CODE_RATE_MISMATCH',
          `${path}.taxCode`,
          'Selected tax code does not match the source percentage in the current API master.',
          line.taxCode,
          taxCodesForRate(line.taxRate, masters.taxCodes).map(
            (tax) => tax.tax_code,
          ),
        ),
      );
    }
    if (!knownTax)
      issues.push(
        issue(
          'UNKNOWN_TAX_CODE',
          `${path}.taxCode`,
          'An unambiguous tax code from the API master is required.',
          line.taxCode,
        ),
      );
    if (
      validAmount &&
      isSafeInteger(line.quantity) &&
      isSafeInteger(line.unitPrice)
    ) {
      const expected = BigInt(line.quantity) * BigInt(line.unitPrice);
      if (expected !== BigInt(line.amount as number))
        issues.push(
          issue(
            'LINE_AMOUNT_MISMATCH',
            `${path}.amount`,
            'Quantity multiplied by unit price does not equal the printed line amount.',
            line.amount,
            expected.toString(),
          ),
        );
      if (!isSafeBigInt(expected))
        issues.push(
          issue(
            'UNSAFE_COMPUTED_AMOUNT',
            `${path}.amount`,
            'Line arithmetic exceeds the safe JSON integer range.',
            expected.toString(),
            'safe integer',
          ),
        );
    }
    if (!validAmount || !knownTax) {
      canCalculate = false;
      continue;
    }
    const amount = BigInt(line.amount as number);
    subtotal += amount;
    grouped.set(
      line.taxCode as string,
      (grouped.get(line.taxCode as string) ?? 0n) + amount,
    );
  }
  if (!canCalculate) {
    if (
      invoice.lines.length > 0 &&
      invoice.lines.every((line) => isSafeInteger(line.amount)) &&
      isSafeInteger(invoice.printedSubtotal)
    ) {
      const sum = invoice.lines.reduce(
        (total, line) => total + BigInt(line.amount!),
        0n,
      );
      if (sum !== BigInt(invoice.printedSubtotal))
        issues.push(
          issue(
            'SUBTOTAL_MISMATCH',
            'printedSubtotal',
            'Printed subtotal differs from the sum of signed line amounts.',
            invoice.printedSubtotal,
            sum.toString(),
          ),
        );
    }
    if (
      isSafeInteger(invoice.printedSubtotal) &&
      isSafeInteger(invoice.printedTaxAmount) &&
      isSafeInteger(invoice.printedTotalAmount)
    ) {
      const total =
        BigInt(invoice.printedSubtotal) + BigInt(invoice.printedTaxAmount);
      if (total !== BigInt(invoice.printedTotalAmount))
        issues.push(
          issue(
            'TOTAL_AMOUNT_MISMATCH',
            'printedTotalAmount',
            'Printed total differs from printed subtotal plus printed tax.',
            invoice.printedTotalAmount,
            total.toString(),
          ),
        );
    }
    return { issues, calculation: null };
  }
  const safe = (value: bigint, path: string) => {
    if (!isSafeBigInt(value))
      issues.push(
        issue(
          'UNSAFE_COMPUTED_AMOUNT',
          path,
          'Calculated amount exceeds the safe JSON integer range.',
          value.toString(),
          'safe integer',
        ),
      );
  };
  let taxAmount = 0n;
  const taxGroups: FinancialCalculation['taxGroups'] = [];
  for (const [taxCode, base] of grouped) {
    const rate = codes.get(taxCode);
    if (rate === undefined) continue;
    const tax = calculateTax(base, rate);
    safe(base, `calculation.taxGroups.${taxCode}.subtotal`);
    safe(tax, `calculation.taxGroups.${taxCode}.taxAmount`);
    if (isSafeBigInt(base)) {
      const apiTax = apiFloatTaxFloor(base, rate);
      if (apiTax !== tax)
        issues.push(
          issue(
            'API_TAX_ROUNDING_DIVERGENCE',
            `calculation.taxGroups.${taxCode}.taxAmount`,
            'Exact decimal tax disagrees with the immutable API binary64 calculation; require accounting/integration review instead of changing source values.',
            tax.toString(),
            apiTax.toString(),
          ),
        );
    }
    taxAmount += tax;
    taxGroups.push({
      taxCode,
      subtotal: base.toString(),
      taxAmount: tax.toString(),
    });
  }
  const totalAmount = subtotal + taxAmount;
  safe(subtotal, 'calculation.subtotal');
  safe(taxAmount, 'calculation.taxAmount');
  safe(totalAmount, 'calculation.totalAmount');
  for (const [field, computed, code] of [
    ['printedSubtotal', subtotal, 'SUBTOTAL_MISMATCH'],
    ['printedTaxAmount', taxAmount, 'TAX_AMOUNT_MISMATCH'],
    ['printedTotalAmount', totalAmount, 'TOTAL_AMOUNT_MISMATCH'],
  ] as const) {
    const printed = invoice[field];
    if (isSafeInteger(printed) && BigInt(printed) !== computed) {
      issues.push(
        issue(
          code,
          field,
          'Printed amount differs from the deterministic calculation; do not replace it automatically.',
          printed,
          computed.toString(),
        ),
      );
    }
  }
  const seenBreakdowns = new Set<string>();
  for (const [index, printed] of (
    invoice.printedTaxBreakdown ?? []
  ).entries()) {
    const path = `printedTaxBreakdown.${index}`;
    const matches = taxCodesForRate(printed.rate, masters.taxCodes);
    const taxCode = matches.length === 1 ? matches[0]?.tax_code : undefined;
    if (
      !taxCode ||
      !isSafeInteger(printed.taxableBase) ||
      !isSafeInteger(printed.taxAmount)
    ) {
      issues.push(
        issue(
          'INVALID_TAX_BREAKDOWN',
          path,
          'A printed tax breakdown must have an unambiguous supported rate and safe integer base/tax values.',
          printed,
        ),
      );
      continue;
    }
    if (seenBreakdowns.has(taxCode))
      issues.push(
        issue(
          'DUPLICATE_TAX_BREAKDOWN',
          path,
          'Multiple printed entries for one API tax group need review.',
          printed,
        ),
      );
    seenBreakdowns.add(taxCode);
    const base = grouped.get(taxCode) ?? 0n;
    const rate = codes.get(taxCode);
    if (rate === undefined) continue;
    const tax = calculateTax(base, rate);
    if (
      BigInt(printed.taxableBase) !== base ||
      BigInt(printed.taxAmount) !== tax
    ) {
      issues.push(
        issue(
          'TAX_BREAKDOWN_MISMATCH',
          path,
          'Printed tax-group amounts differ from line-group calculations.',
          printed,
          { taxableBase: base.toString(), taxAmount: tax.toString() },
        ),
      );
    }
  }
  return {
    issues,
    calculation: {
      subtotal: subtotal.toString(),
      taxAmount: taxAmount.toString(),
      totalAmount: totalAmount.toString(),
      taxGroups,
    },
  };
}
