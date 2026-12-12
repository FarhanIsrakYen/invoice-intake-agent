import { Injectable } from '@nestjs/common';
import { AccountingClient } from '../accounting/accounting.client';
import type { ExtractedInvoice } from '../extraction/extraction.schema';
import { validateInvoice } from './validate-invoice';
import type {
  InvoiceValidationResult,
  ValidationMasters,
} from './validation.types';

@Injectable()
export class InvoiceValidationService {
  constructor(private readonly accounting: AccountingClient) {}

  async validate(
    extraction: ExtractedInvoice,
  ): Promise<InvoiceValidationResult> {
    let masters: ValidationMasters;
    try {
      const [partners, taxCodes] = await Promise.all([
        this.accounting.getPartners(),
        this.accounting.getTaxCodes(),
      ]);
      masters = { partners, taxCodes };
    } catch {
      return validateInvoice(extraction, null);
    }
    return validateInvoice(extraction, masters);
  }
}
