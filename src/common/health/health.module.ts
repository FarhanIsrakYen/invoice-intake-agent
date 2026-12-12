import { Module } from '@nestjs/common';
import { AccountingModule } from '../../modules/accounting/accounting.module';
import { HealthController } from './health.controller';
import { HealthService } from './health.service';

@Module({
  imports: [AccountingModule],
  controllers: [HealthController],
  providers: [HealthService],
})
export class HealthModule {}
