import { Injectable, ServiceUnavailableException } from '@nestjs/common';
import { DataSource } from 'typeorm';
import { z } from 'zod';
import { AccountingClient } from '../../modules/accounting/accounting.client';

@Injectable()
export class HealthService {
  constructor(
    private readonly database: DataSource,
    private readonly accounting: AccountingClient,
  ) {}

  async readiness() {
    const [database, accounting] = await Promise.allSettled([
      this.checkDatabase(),
      this.accounting.getHealth(),
    ]);
    const checks = {
      database: database.status === 'fulfilled' ? 'up' : 'down',
      accounting: accounting.status === 'fulfilled' ? 'up' : 'down',
    };
    if (database.status === 'rejected' || accounting.status === 'rejected') {
      throw new ServiceUnavailableException({ status: 'not_ready', checks });
    }
    return { status: 'ok', checks };
  }

  private async checkDatabase(): Promise<void> {
    const rows: unknown = await this.database.query(
      "SELECT to_regclass('invoice_intake.invoices') IS NOT NULL AND to_regclass('invoice_intake.registration_claims') IS NOT NULL AS initialized",
    );
    z.array(z.object({ initialized: z.literal(true) }))
      .min(1)
      .parse(rows);
  }
}
