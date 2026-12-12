import { z } from 'zod';
import { annotationRelatedFields } from './extraction.enum';

const text = z.string().nullable();
const numeric = z
  .number()
  .min(-Number.MAX_SAFE_INTEGER)
  .max(Number.MAX_SAFE_INTEGER)
  .nullable();
const page = z.number().int().positive().nullable();

export const extractedInvoiceSchema = z.object({
  supplierName: text,
  taxRegistrationNumber: text,
  invoiceNumber: text,
  issueDate: text,
  dueDate: text,
  currency: text,
  lines: z
    .array(
      z.object({
        description: text,
        quantity: numeric,
        unit: text.describe(
          'Literal value from this row’s 単位 (unit) column, e.g. 個, 箱 or 式. Repeated values still belong to every row. Null only if absent or unreadable.',
        ),
        unitPrice: numeric,
        amount: numeric,
        taxRate: numeric.describe(
          'Printed percentage, e.g. 8 or 10, not an API tax code. Null if not established.',
        ),
      }),
    )
    .max(500)
    .nullable(),
  printedSubtotal: numeric,
  printedTaxAmount: numeric,
  printedTotalAmount: numeric,
  printedTaxBreakdown: z
    .array(
      z.object({ rate: numeric, taxableBase: numeric, taxAmount: numeric }),
    )
    .max(20)
    .nullable(),
  handwrittenAnnotations: z
    .array(
      z.object({
        text,
        page,
        relatedField: z.preprocess(
          (value) => {
            if (
              typeof value !== 'string' ||
              annotationRelatedFields.some((field) => field === value)
            )
              return value;
            if (/issue.?date/i.test(value)) return 'issueDate';
            if (/due.?date/i.test(value)) return 'dueDate';
            if (/payment|bank/i.test(value)) return 'payment';
            if (/amount|total|subtotal|tax/i.test(value)) return 'amount';
            return null;
          },
          z.enum(annotationRelatedFields).nullable(),
        ),
      }),
    )
    .max(100)
    .nullable(),
  uncertainFields: z
    .array(
      z.object({
        fieldPath: z.string(),
        reason: text,
        candidates: z.array(z.string()).nullable(),
      }),
    )
    .max(100)
    .nullable(),
  evidence: z
    .array(z.object({ fieldPath: z.string(), page, quote: text }))
    .max(200)
    .nullable(),
  documentPageCount: page,
  pagesRead: z.array(z.number().int().positive()).nullable(),
});

export type ExtractedInvoice = z.infer<typeof extractedInvoiceSchema>;

export const extractionGenerationSchema = z.toJSONSchema(
  extractedInvoiceSchema,
  {
    target: 'draft-7',
    override: ({ jsonSchema }) => {
      delete jsonSchema.minimum;
      delete jsonSchema.maximum;
      delete jsonSchema.exclusiveMinimum;
      delete jsonSchema.exclusiveMaximum;
      delete jsonSchema.maxItems;
    },
  },
);
