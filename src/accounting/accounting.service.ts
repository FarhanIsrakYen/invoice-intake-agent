import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';

@Injectable()
export class AccountingService {
  constructor(private readonly config: ConfigService) {}

  async checkHealth(): Promise<void> {
    const baseUrl = this.config.getOrThrow<string>('ACCOUNTING_API_URL');
    const response = await fetch(`${baseUrl.replace(/\/$/, '')}/health`, {
      signal: AbortSignal.timeout(this.config.getOrThrow<number>('ACCOUNTING_API_TIMEOUT_MS')),
    });
    if (!response.ok) throw new Error('Accounting API is unavailable');
    const body = await response.json() as { success?: boolean; data?: { status?: string } } | null;
    if (body?.success !== true || body.data?.status !== 'ok') {
      throw new Error('Accounting API returned an unhealthy status');
    }
  }
}
