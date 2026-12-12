import { Module } from '@nestjs/common';
import { AccountingModule } from '../accounting/accounting.module';
import { InvoiceValidationService } from './validation.service';

@Module({
  imports: [AccountingModule],
  providers: [InvoiceValidationService],
  exports: [InvoiceValidationService],
})
export class ValidationModule {}
