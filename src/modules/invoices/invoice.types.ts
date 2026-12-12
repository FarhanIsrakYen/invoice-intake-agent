import type {
  AccountingInvoice,
  CreateAccountingInvoice,
} from '../accounting/accounting.contracts';

import type { InvoiceStatus } from './invoice.enum';

const transitions: Record<InvoiceStatus, readonly InvoiceStatus[]> = {
  RECEIVED: ['NEEDS_REVIEW', 'READY_TO_REGISTER', 'FAILED', 'DUPLICATE'],
  NEEDS_REVIEW: [],
  READY_TO_REGISTER: [
    'NEEDS_REVIEW',
    'READY_TO_REGISTER',
    'REGISTERING',
    'FAILED',
    'DUPLICATE',
  ],
  REGISTERING: [
    'REGISTERED',
    'DUPLICATE',
    'FAILED',
    'NEEDS_REVIEW',
    'RECONCILIATION_REQUIRED',
  ],
  REGISTERED: [],
  DUPLICATE: [],
  FAILED: [],
  RECONCILIATION_REQUIRED: ['REGISTERED', 'FAILED', 'RECONCILIATION_REQUIRED'],
};
export class InvoiceWorkflowError extends Error {
  constructor(readonly code: string) {
    super(`Invoice workflow stopped: ${code}`);
    this.name = 'InvoiceWorkflowError';
  }
}
export function assertTransition(from: InvoiceStatus, to: InvoiceStatus): void {
  if (!transitions[from].includes(to))
    throw new InvoiceWorkflowError('INVALID_STATE_TRANSITION');
}
export interface RegistrationResult {
  attemptId: string;
  revision: number;
  payload: CreateAccountingInvoice;
  payloadHash: string;
  startedAt: string;
  postStartedAt: string | null;
  outcome: string;
  code?: string;
  confirmed?: AccountingInvoice;
  reconciliation?: {
    checkedAt: string;
    reason: string;
    matches: AccountingInvoice[];
    summaryEquivalent: boolean;
  };
  resolution?: {
    by: string;
    reference: string;
    at: string;
    fullRecordConfirmed: boolean;
  };
}
