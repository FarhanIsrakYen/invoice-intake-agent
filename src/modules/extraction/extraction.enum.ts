export type DocumentMimeType = 'application/pdf' | 'image/jpeg';

export type ExtractionFailureCode =
  | 'FILE_NOT_FOUND'
  | 'NOT_A_FILE'
  | 'UNSUPPORTED_MIME_TYPE'
  | 'SIGNATURE_MISMATCH'
  | 'FILE_TOO_LARGE'
  | 'EMPTY_FILE'
  | 'FILE_CHANGED'
  | 'FILE_UNREADABLE'
  | 'MISSING_API_KEY'
  | 'INVALID_CONFIGURATION'
  | 'AUTHENTICATION_FAILED'
  | 'MODEL_UNAVAILABLE'
  | 'RATE_LIMITED'
  | 'TIMEOUT'
  | 'TRANSIENT_PROVIDER_ERROR'
  | 'INVALID_OUTPUT'
  | 'OUTPUT_TRUNCATED'
  | 'MODEL_REFUSED'
  | 'PROVIDER_ERROR'
  | 'QUEUE_FULL'
  | 'INTERNAL_ERROR';

export const annotationRelatedFields = [
  'issueDate',
  'dueDate',
  'amount',
  'payment',
  'currency',
  'other',
] as const;
