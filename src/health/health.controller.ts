import { Controller, Get, ServiceUnavailableException } from '@nestjs/common';
import { AccountingService } from '../accounting/accounting.service';
import { DatabaseService } from '../database/database.service';

@Controller('health')
export class HealthController {
  constructor(private readonly database: DatabaseService, private readonly accounting: AccountingService) {}

  @Get(['', 'live'])
  live() {
    return { status: 'ok' };
  }

  @Get('ready')
  async ready() {
    const results = await Promise.allSettled([this.database.checkHealth(), this.accounting.checkHealth()]);
    const checks = {
      database: results[0].status === 'fulfilled' ? 'up' : 'down',
      accounting: results[1].status === 'fulfilled' ? 'up' : 'down',
    };
    if (results.some((result) => result.status === 'rejected')) {
      throw new ServiceUnavailableException({ status: 'error', checks });
    }
    return { status: 'ok', checks };
  }
}
