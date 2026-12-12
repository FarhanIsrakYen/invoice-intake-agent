export const accountingErrorStatus = {
  UNAUTHORIZED: 401,
  PARTNER_NOT_FOUND: 400,
  UNKNOWN_TAX_CODE: 400,
  DUE_DATE_BEFORE_ISSUE_DATE: 400,
  DUPLICATE_INVOICE: 409,
  AMOUNT_MISMATCH: 422,
  VALIDATION_ERROR: 422,
} as const;

export type AccountingErrorCode = keyof typeof accountingErrorStatus;

export type AccountingOperation =
  'getHealth' | 'getPartners' | 'getTaxCodes' | 'getInvoices' | 'createInvoice';
export type RegistrationOutcome =
  'not_submitted' | 'rejected' | 'unknown' | 'not_applicable';
export type InfrastructureFailureReason =
  'timeout' | 'network' | 'http' | 'protocol';

