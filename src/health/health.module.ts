import { Module } from '@nestjs/common';
import { AccountingModule } from '../accounting/accounting.module';
import { DatabaseModule } from '../database/database.module';
import { HealthController } from './health.controller';

@Module({ imports: [DatabaseModule, AccountingModule], controllers: [HealthController] })
export class HealthModule {}
