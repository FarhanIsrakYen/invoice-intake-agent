export const invoiceStatuses = [
  'RECEIVED',
  'NEEDS_REVIEW',
  'READY_TO_REGISTER',
  'REGISTERING',
  'REGISTERED',
  'DUPLICATE',
  'FAILED',
  'RECONCILIATION_REQUIRED',
] as const;
export type InvoiceStatus = (typeof invoiceStatuses)[number];
