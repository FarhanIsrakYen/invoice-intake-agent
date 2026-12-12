import {
  createAccountingInvoiceSchema,
  type CreateAccountingInvoice,
} from '../accounting/accounting.contracts';
import type { ExtractedInvoice } from '../extraction/extraction.schema';
import { validateFinancials } from './financial-validation';
import { extractionFingerprint } from './normalization';
import { normalizeInvoice } from './normalize-invoice';
import { resolveSupplier } from './supplier-resolution';
import {
  issue,
  VALIDATION_POLICY_VERSION,
  type InvoiceValidationResult,
  type ValidationMasters,
} from './validation.types';

export function validateInvoice(
  extraction: ExtractedInvoice,
  masters: ValidationMasters | null,
): InvoiceValidationResult {
  const originalExtraction = structuredClone(extraction);
  const fingerprint = extractionFingerprint(originalExtraction);
  const supplier = masters
    ? resolveSupplier(
        extraction.supplierName,
        extraction.taxRegistrationNumber,
        masters.partners,
      )
    : {
        partner: null,
        method: null,
        issues: [
          issue(
            'MASTER_DATA_UNAVAILABLE',
            'masters',
            'Cannot validate without current supplier and tax masters; restore API access and retry validation.',
            null,
          ),
        ],
      };
  const { normalized, issues } = normalizeInvoice(
    extraction,
    supplier.partner?.partner_code ?? null,
    masters?.taxCodes ?? null,
  );
  issues.push(...supplier.issues);
  for (const [index, annotation] of (
    extraction.handwrittenAnnotations ?? []
  ).entries()) {
    const path = `handwrittenAnnotations.${index}`;
    if (
      annotation.relatedField === 'other' &&
      /^(?:受領|受付|経理|至急|receipt|received|urgent|administrative)[\s\d/年月日:._-]*(?:経理|済|stamp|note)?$/iu.test(
        annotation.text ?? '',
      )
    ) {
      issues.push(
        issue(
          'HANDWRITING_NOTED',
          path,
          'Non-financial handwriting is retained for visibility.',
          annotation,
          null,
          'warning',
        ),
      );
      continue;
    }
    issues.push(
      issue(
        'HANDWRITTEN_REVIEW_REQUIRED',
        path,
        'Handwriting may conflict with printed information; automatic registration is blocked.',
        annotation,
      ),
    );
  }
  for (const uncertain of extraction.uncertainFields ?? []) {
    issues.push(
      issue(
        'UNRESOLVED_AMBIGUITY',
        uncertain.fieldPath,
        'Source information is ambiguous; automatic registration is blocked.',
        uncertain,
      ),
    );
  }
  if (
    extraction.handwrittenAnnotations === null ||
    extraction.uncertainFields === null
  ) {
    issues.push(
      issue(
        'SOURCE_REVIEW_INFORMATION_INCOMPLETE',
        'sourceReview',
        'Handwriting/ambiguity assessment is incomplete; automatic registration is blocked.',
        null,
        'source review',
        'error',
      ),
    );
  }
  if (extraction.evidence === null || extraction.evidence.length === 0) {
    issues.push(
      issue(
        'SOURCE_EVIDENCE_MISSING',
        'evidence',
        'No field evidence is available; automatic registration is blocked.',
        extraction.evidence,
        null,
        'error',
      ),
    );
  }
  if (
    !extraction.documentPageCount ||
    !extraction.pagesRead ||
    extraction.pagesRead.length !== extraction.documentPageCount ||
    new Set(extraction.pagesRead).size !== extraction.documentPageCount ||
    extraction.pagesRead.some((page) => page > extraction.documentPageCount!)
  )
    issues.push(
      issue(
        'PAGE_COVERAGE_UNCONFIRMED',
        'pagesRead',
        'Not all source pages were confirmed; automatic registration is blocked.',
        extraction.pagesRead,
        extraction.documentPageCount,
      ),
    );
  const financial = masters
    ? validateFinancials(normalized, masters)
    : { issues: [], calculation: null };
  issues.push(...financial.issues);
  let payload: CreateAccountingInvoice | null = null;
  if (!issues.some((entry) => entry.blocksRegistration)) {
    const parsed = createAccountingInvoiceSchema.safeParse({
      partner_code: normalized.partnerCode,
      invoice_number: normalized.invoiceNumber,
      issue_date: normalized.issueDate,
      due_date: normalized.dueDate,
      currency: normalized.currency,
      lines: normalized.lines.map((line) => ({
        description: line.description,
        quantity: line.quantity,
        unit: line.unit,
        unit_price: line.unitPrice,
        amount: line.amount,
        tax_code: line.taxCode,
      })),
      subtotal: normalized.printedSubtotal,
      tax_amount: normalized.printedTaxAmount,
      total_amount: normalized.printedTotalAmount,
    });
    if (parsed.success) payload = parsed.data;
    else
      issues.push(
        issue(
          'PAYLOAD_CONTRACT_MISMATCH',
          'payload',
          'Validated data did not satisfy the external transport contract; fix the application mapping.',
          parsed.error.issues.map((entry) => entry.path.join('.')),
        ),
      );
  }
  const errors = issues.filter((entry) => entry.blocksRegistration);
  return {
    policyVersion: VALIDATION_POLICY_VERSION,
    originalExtraction,
    extractionFingerprint: fingerprint,
    normalized,
    supplier: { partner: supplier.partner, method: supplier.method },
    calculation: financial.calculation,
    issues,
    registrationBlocked: errors.length > 0,
    payload,
  };
}
