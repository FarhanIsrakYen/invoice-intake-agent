import type { AccountingTaxCode } from '../accounting/accounting.contracts';
import type { ExtractedInvoice } from '../extraction/extraction.schema';
import { isSafeBigInt, isSafeInteger } from './money';
import {
  normalizeCurrency,
  normalizeDate,
  normalizeRegistrationNumber,
  normalizeSupplierName,
  nullableText,
  taxCodesForRate,
} from './normalization';
import {
  issue,
  type NormalizedInvoice,
  type ValidationIssue,
} from './validation.types';

export function normalizeInvoice(
  extraction: ExtractedInvoice,
  partnerCode: string | null,
  taxes: readonly AccountingTaxCode[] | null,
): { normalized: NormalizedInvoice; issues: ValidationIssue[] } {
  const issues: ValidationIssue[] = [];
  const date = (field: 'issueDate' | 'dueDate') => {
    const value = normalizeDate(extraction[field]);
    if (nullableText(extraction[field]) && value === null)
      issues.push(
        issue(
          'INVALID_SOURCE_DATE',
          field,
          'Date is invalid, ambiguous or outside supported Gregorian/Japanese/Reiwa formats; request confirmation.',
          extraction[field],
          'unambiguous real calendar date',
        ),
      );
    return value;
  };
  const invoiceNumber = nullableText(extraction.invoiceNumber);
  if (
    invoiceNumber !== extraction.invoiceNumber &&
    extraction.invoiceNumber !== null
  ) {
    issues.push(
      issue(
        'INVOICE_NUMBER_TRIMMED',
        'invoiceNumber',
        'Only surrounding whitespace was removed; punctuation, case and leading zeros are preserved.',
        extraction.invoiceNumber,
        invoiceNumber,
        'warning',
      ),
    );
  }
  let currency = normalizeCurrency(extraction.currency);
  const currencyConflict =
    (extraction.uncertainFields ?? []).some((entry) =>
      /currency/i.test(entry.fieldPath),
    ) ||
    (extraction.evidence ?? []).some(
      (entry) =>
        /currency/i.test(entry.fieldPath) &&
        /USD|CNY|RMB|EUR|GBP|AUD|CAD|CHF|HKD|SGD|KRW|INR|NZD|THB|BDT|人民元|美元|米ドル|ユーロ|\$|€|£|₩|₹/iu.test(
          entry.quote ?? '',
        ),
    );
  let currencySource: NormalizedInvoice['currencySource'] =
    currency === 'JPY' && !currencyConflict ? 'explicit' : 'unresolved';
  if (currency === null) {
    currency = 'JPY';
    currencySource = 'default_policy';
    issues.push(
      issue(
        'CURRENCY_DEFAULTED_JPY',
        'currency',
        'Currency was not specified. JPY is assumed for the Japanese domestic invoice workflow; this is policy, not printed evidence.',
        extraction.currency,
        'JPY',
        'warning',
      ),
    );
  }
  if (currencyConflict)
    issues.push(
      issue(
        'CURRENCY_REVIEW_REQUIRED',
        'currency',
        'Conflicting or ambiguous currency evidence blocks automatic registration.',
        extraction.currency,
        null,
      ),
    );
  const breakdown = extraction.printedTaxBreakdown ?? [];
  const rates = [...new Set(breakdown.map((row) => row.rate))];
  const lineAmounts = extraction.lines ?? [];
  const summaryCoversLines =
    breakdown.length === 1 &&
    isSafeInteger(breakdown[0]?.taxableBase) &&
    lineAmounts.length > 0 &&
    lineAmounts.every((line) => isSafeInteger(line.amount)) &&
    lineAmounts.reduce((sum, line) => sum + BigInt(line.amount!), 0n) ===
      BigInt(breakdown[0].taxableBase);
  const summaryRate =
    rates.length === 1 &&
    summaryCoversLines &&
    lineAmounts.every(
      (line) => line.taxRate === null || line.taxRate === rates[0],
    )
      ? (rates[0] ?? null)
      : null;
  let printedTaxAmount = extraction.printedTaxAmount;
  if (printedTaxAmount === null && breakdown.length > 0) {
    let total = 0n;
    let complete = true;
    for (const row of breakdown) {
      if (!isSafeInteger(row.taxAmount)) {
        complete = false;
        break;
      }
      total += BigInt(row.taxAmount);
    }
    if (complete && isSafeBigInt(total)) {
      printedTaxAmount = Number(total);
      issues.push(
        issue(
          'TAX_TOTAL_FROM_BREAKDOWN',
          'printedTaxAmount',
          'Tax total is the sum of the printed tax breakdown amounts.',
          null,
          printedTaxAmount,
          'warning',
        ),
      );
    }
  }
  const normalized: NormalizedInvoice = {
    originalSupplierName: extraction.supplierName,
    supplierName: normalizeSupplierName(extraction.supplierName),
    taxRegistrationNumber: normalizeRegistrationNumber(
      extraction.taxRegistrationNumber,
    ),
    partnerCode,
    invoiceNumber,
    issueDate: date('issueDate'),
    dueDate: date('dueDate'),
    currency,
    currencySource,
    lines: (extraction.lines ?? []).map((line, index) => {
      let taxRate = line.taxRate;
      if (taxRate === null && summaryRate !== null) {
        taxRate = summaryRate;
        issues.push(
          issue(
            'TAX_RATE_FROM_SUMMARY',
            `lines.${index}.taxRate`,
            'Line rate uses the single distinct rate printed in the tax summary.',
            null,
            taxRate,
            'warning',
          ),
        );
      }
      const matches = taxes === null ? [] : taxCodesForRate(taxRate, taxes);
      if (taxes !== null && matches.length !== 1)
        issues.push(
          issue(
            matches.length > 1 ? 'AMBIGUOUS_TAX_RATE' : 'UNSUPPORTED_TAX_RATE',
            `lines.${index}.taxRate`,
            'A line rate or a single distinct printed summary rate must resolve to exactly one API tax code.',
            taxRate,
            matches.map((tax) => tax.tax_code),
          ),
        );
      return {
        description: nullableText(line.description),
        quantity: line.quantity,
        unit: nullableText(line.unit),
        unitPrice: line.unitPrice,
        amount: line.amount,
        taxRate,
        taxCode: matches.length === 1 ? (matches[0]?.tax_code ?? null) : null,
      };
    }),
    printedSubtotal: extraction.printedSubtotal,
    printedTaxAmount,
    printedTotalAmount: extraction.printedTotalAmount,
    printedTaxBreakdown: structuredClone(extraction.printedTaxBreakdown),
  };
  return { normalized, issues };
}
