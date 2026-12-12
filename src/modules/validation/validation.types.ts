import type {
  AccountingPartner,
  AccountingTaxCode,
  CreateAccountingInvoice,
} from '../accounting/accounting.contracts';
import type { ExtractedInvoice } from '../extraction/extraction.schema';

export const VALIDATION_POLICY_VERSION = 'automatic-registration-v5';

export interface ValidationIssue {
  code: string;
  fieldPath: string;
  severity: 'error' | 'warning';
  message: string;
  actual: unknown;
  expected: unknown;
  blocksRegistration: boolean;
}
export function issue(
  code: string,
  fieldPath: string,
  message: string,
  actual: unknown,
  expected: unknown = null,
  severity: ValidationIssue['severity'] = 'error',
): ValidationIssue {
  return {
    code,
    fieldPath,
    severity,
    message,
    actual: structuredClone(actual ?? null),
    expected: structuredClone(expected ?? null),
    blocksRegistration: severity === 'error',
  };
}
export interface SupplierResolution {
  partner: AccountingPartner | null;
  method: 'registration_number' | 'name' | 'alias' | null;
  issues: ValidationIssue[];
}
export interface ValidationMasters {
  partners: readonly AccountingPartner[];
  taxCodes: readonly AccountingTaxCode[];
}
export interface NormalizedLine {
  description: string | null;
  quantity: number | null;
  unit: string | null;
  unitPrice: number | null;
  amount: number | null;
  taxRate: number | null;
  taxCode: string | null;
}
export interface NormalizedInvoice {
  originalSupplierName: string | null;
  supplierName: string | null;
  taxRegistrationNumber: string | null;
  partnerCode: string | null;
  invoiceNumber: string | null;
  issueDate: string | null;
  dueDate: string | null;
  currency: string | null;
  currencySource?:
    'explicit' | 'domestic_policy' | 'default_policy' | 'unresolved';
  lines: NormalizedLine[];
  printedSubtotal: number | null;
  printedTaxAmount: number | null;
  printedTotalAmount: number | null;
  printedTaxBreakdown: ExtractedInvoice['printedTaxBreakdown'];
}
export interface FinancialCalculation {
  subtotal: string;
  taxAmount: string;
  totalAmount: string;
  taxGroups: Array<{ taxCode: string; subtotal: string; taxAmount: string }>;
}
export interface InvoiceValidationResult {
  policyVersion: string;
  originalExtraction: ExtractedInvoice;
  extractionFingerprint: string;
  normalized: NormalizedInvoice;
  supplier: Omit<SupplierResolution, 'issues'>;
  calculation: FinancialCalculation | null;
  issues: ValidationIssue[];
  registrationBlocked: boolean;
  payload: CreateAccountingInvoice | null;
}
