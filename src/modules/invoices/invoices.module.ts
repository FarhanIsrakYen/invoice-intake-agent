import { Module } from '@nestjs/common';
import { AccountingModule } from '../accounting/accounting.module';
import { ExtractionModule } from '../extraction/extraction.module';
import { ValidationModule } from '../validation/validation.module';
import { InvoicesService } from './invoices.service';
import { InvoiceStatusController } from './invoice-status.controller';

@Module({
  imports: [AccountingModule, ExtractionModule, ValidationModule],
  providers: [InvoicesService],
  controllers: [InvoiceStatusController],
  exports: [InvoicesService],
})
export class InvoicesModule {}
