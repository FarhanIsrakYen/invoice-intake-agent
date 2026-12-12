import { accountingErrorStatus } from './accounting.enum';
import type {
  AccountingErrorCode,
  AccountingOperation,
  RegistrationOutcome,
  InfrastructureFailureReason,
} from './accounting.enum';

export const accountingRequiredIntervention = {
  PARTNER_NOT_FOUND:
    'Have accounting/IT resolve the supplier master outside this application; never substitute another supplier.',
  UNKNOWN_TAX_CODE:
    'Have accounting confirm the source tax treatment against the API master; do not invent a tax code.',
  DUE_DATE_BEFORE_ISSUE_DATE:
    'Have accounting confirm dates against the source or obtain a supplier correction.',
  DUPLICATE_INVOICE:
    'Review the existing registration through the API; do not change the invoice number to bypass the duplicate.',
  AMOUNT_MISMATCH:
    'Have accounting reconcile the source amounts with API rounding or obtain a corrected invoice; do not auto-balance.',
  VALIDATION_ERROR:
    'Correct the request mapping or confirm missing source information before a separately authorized submission.',
} as const;

export abstract class AccountingClientError extends Error {
  protected constructor(
    message: string,
    readonly operation: AccountingOperation,
    readonly registrationOutcome: RegistrationOutcome,
  ) {
    super(message);
    this.name = new.target.name;
  }
}

export class AccountingBusinessError extends AccountingClientError {
  readonly httpStatus: number;
  readonly requiredIntervention: string;

  constructor(readonly code: Exclude<AccountingErrorCode, 'UNAUTHORIZED'>) {
    super(
      `Accounting API rejected the request: ${code}`,
      'createInvoice',
      'rejected',
    );
    this.httpStatus = accountingErrorStatus[code];
    this.requiredIntervention = accountingRequiredIntervention[code];
  }
}

export class AccountingAuthenticationError extends AccountingClientError {
  readonly code = 'UNAUTHORIZED';
  readonly httpStatus = 401;

  constructor(operation: AccountingOperation) {
    super(
      'Accounting API authentication failed',
      operation,
      operation === 'createInvoice' ? 'rejected' : 'not_applicable',
    );
  }
}

export class AccountingInfrastructureError extends AccountingClientError {
  constructor(
    operation: AccountingOperation,
    readonly reason: InfrastructureFailureReason,
    readonly httpStatus?: number,
  ) {
    super(
      `Accounting API ${operation} failed: ${reason}`,
      operation,
      operation === 'createInvoice' ? 'unknown' : 'not_applicable',
    );
  }
}

export class AccountingRegistrationOutcomeUnknownError extends AccountingInfrastructureError {
  constructor(reason: InfrastructureFailureReason, httpStatus?: number) {
    super('createInvoice', reason, httpStatus);
  }
}

export class AccountingRequestValidationError extends AccountingClientError {
  constructor() {
    super(
      'Accounting request does not match the API contract',
      'createInvoice',
      'not_submitted',
    );
  }
}
