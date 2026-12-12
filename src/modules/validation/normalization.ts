import { stableHash } from '../../common/stable-json';
import type { ExtractedInvoice } from '../extraction/extraction.schema';
import type { AccountingTaxCode } from '../accounting/accounting.contracts';
import { decimalRatio } from './money';

export const nullableText = (value: string | null): string | null =>
  value?.trim() || null;

export function normalizeSupplierName(value: string | null): string | null {
  return value?.normalize('NFKC').replace(/\s+/gu, '') || null;
}

export function normalizeRegistrationNumber(
  value: string | null,
): string | null {
  return value?.normalize('NFKC').replace(/\s+/gu, '').toUpperCase() || null;
}

export function normalizeCurrency(value: string | null): string | null {
  const text = nullableText(value)?.normalize('NFKC').toUpperCase() ?? null;
  return text === '円' || text === '日本円' || text === '¥' ? 'JPY' : text;
}

export function isCalendarDate(value: string): boolean {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
  if (!match) return false;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  if (year < 1 || year > 9999 || month < 1 || month > 12 || day < 1)
    return false;
  const leap = year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0);
  const days = [31, leap ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];
  return day <= (days[month - 1] ?? 0);
}

export function normalizeDate(value: string | null): string | null {
  const text = value?.normalize('NFKC').trim();
  if (!text) return null;
  const gregorian =
    /^(\d{4})年(\d{1,2})月(\d{1,2})日$/.exec(text) ??
    /^(\d{4})-(\d{1,2})-(\d{1,2})$/.exec(text) ??
    /^(\d{4})\/(\d{1,2})\/(\d{1,2})$/.exec(text);
  const reiwa = /^令和(元|\d+)年(\d{1,2})月(\d{1,2})日$/.exec(text);
  if (!gregorian && !reiwa) return null;
  const parts = gregorian ?? reiwa;
  if (!parts) return null;
  const eraYear = parts[1] === '元' ? 1 : Number(parts[1]);
  const year = reiwa ? eraYear + 2018 : eraYear;
  if (reiwa && eraYear < 1) return null;
  const iso = `${String(year).padStart(4, '0')}-${String(Number(parts[2])).padStart(2, '0')}-${String(Number(parts[3])).padStart(2, '0')}`;
  if (!isCalendarDate(iso) || (reiwa && iso < '2019-05-01')) return null;
  return iso;
}

export function extractionFingerprint(extraction: ExtractedInvoice): string {
  return stableHash(extraction);
}

export function taxCodesForRate(
  percentage: number | null,
  taxes: readonly AccountingTaxCode[],
): AccountingTaxCode[] {
  if (
    percentage === null ||
    !Number.isFinite(percentage) ||
    percentage < 0 ||
    percentage > 100
  )
    return [];
  const printed = decimalRatio(percentage);
  return taxes.filter((tax) => {
    if (!Number.isFinite(tax.rate) || tax.rate < 0 || tax.rate > 1)
      return false;
    const master = decimalRatio(tax.rate);
    return (
      printed.numerator * master.denominator ===
      master.numerator * 100n * printed.denominator
    );
  });
}
