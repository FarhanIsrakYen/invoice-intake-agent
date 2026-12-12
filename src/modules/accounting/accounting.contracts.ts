import { z } from 'zod';
import { accountingErrorStatus, type AccountingErrorCode } from './accounting.enum';

const integer = z.number().int();
const text = z.string().min(1);
const date = z.iso.date().refine((value) => !value.startsWith('0000-'));

export const accountingHealthSchema = z.object({
  status: z.literal('ok'),
  registered_invoices: integer.nonnegative(),
});

export const partnerSchema = z.object({
  partner_code: text,
  name: text,
  aliases: z.array(text),
  registration_no: text,
});

export const taxCodeSchema = z.object({
  tax_code: text,
  rate: z.number().min(0).max(1),
  label: text,
});

// This is the API's summary record, not a full invoice or read-back of its lines.
export const accountingInvoiceSchema = z.object({
  accounting_id: text,
  partner_code: text,
  invoice_number: text,
  issue_date: date,
  due_date: date,
  subtotal: integer,
  tax_amount: integer,
  total_amount: integer,
  line_count: integer.positive(),
});

export const createAccountingInvoiceSchema = z.object({
  partner_code: text,
  invoice_number: text,
  issue_date: date,
  due_date: date,
  currency: z.string().trim().min(1),
  lines: z
    .array(
      z.object({
        description: text,
        quantity: integer.nullable().optional(),
        unit: text,
        unit_price: integer.nullable().optional(),
        amount: integer,
        // Supplier/tax master membership and financial rules belong to later validation.
        tax_code: text,
      }),
    )
    .min(1),
  subtotal: integer,
  tax_amount: integer,
  total_amount: integer,
});

export const accountingFailureSchema = z.object({
  success: z.literal(false),
  data: z.null(),
  error: z.object({
    code: z.enum(
      Object.keys(accountingErrorStatus) as [
        AccountingErrorCode,
        ...AccountingErrorCode[],
      ],
    ),
    message: z.string(),
    details: z.record(z.string(), z.unknown()).nullable(),
  }),
});

export type AccountingHealth = z.infer<typeof accountingHealthSchema>;
export type AccountingPartner = z.infer<typeof partnerSchema>;
export type AccountingTaxCode = z.infer<typeof taxCodeSchema>;
export type AccountingInvoice = z.infer<typeof accountingInvoiceSchema>;
export type AccountingInvoiceIdentity = Pick<
  AccountingInvoice,
  'partner_code' | 'invoice_number'
>;
export type AccountingDuplicateCheck =
  | { status: 'not_found'; matches: [] }
  | { status: 'found'; matches: [AccountingInvoice] }
  | { status: 'multiple_matches'; matches: AccountingInvoice[] };
export type CreateAccountingInvoice = z.infer<
  typeof createAccountingInvoiceSchema
>;
