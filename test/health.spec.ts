import type { INestApplication } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Test } from '@nestjs/testing';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { DataSource } from 'typeorm';
import { HealthController } from '../src/common/health/health.controller';
import { HealthService } from '../src/common/health/health.service';
import { AccountingClient } from '../src/modules/accounting/accounting.client';

describe('health HTTP endpoints', () => {
  let app: INestApplication;
  let baseUrl: string;
  const query = jest.fn<Promise<unknown>, []>();
  const realFetch = global.fetch;
  let dependencyFetch: jest.SpyInstance;

  beforeAll(async () => {
    const module = await Test.createTestingModule({
      controllers: [HealthController],
      providers: [
        HealthService,
        AccountingClient,
        { provide: DataSource, useValue: { query } },
        {
          provide: ConfigService,
          useValue: new ConfigService({
            ACCOUNTING_API_URL: 'http://accounting.invalid',
            ACCOUNTING_API_KEY: 'test-key',
            ACCOUNTING_API_TIMEOUT_MS: 3000,
          }),
        },
      ],
    }).compile();
    app = module.createNestApplication();
    await app.listen(0, '127.0.0.1');
    const server = app.getHttpServer() as Server;
    const address = server.address() as AddressInfo;
    baseUrl = `http://127.0.0.1:${address.port}`;
  });

  beforeEach(() => {
    query.mockReset().mockResolvedValue([{ initialized: true }]);
    dependencyFetch = jest.spyOn(global, 'fetch').mockResolvedValue(
      Response.json({
        success: true,
        data: { status: 'ok', registered_invoices: 0 },
        error: null,
      }),
    );
  });

  afterEach(() => jest.restoreAllMocks());
  afterAll(async () => app.close());

  it('serves liveness without calling dependencies', async () => {
    const response = await realFetch(`${baseUrl}/health`);
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ status: 'ok' });
    expect(query).not.toHaveBeenCalled();
    expect(dependencyFetch).not.toHaveBeenCalled();
  });

  it('reports readiness when the migrated database and accounting API respond', async () => {
    const response = await realFetch(`${baseUrl}/health/ready`);
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({
      status: 'ok',
      checks: { database: 'up', accounting: 'up' },
    });
  });

  it('returns 503 before the application schema exists', async () => {
    query.mockResolvedValue([{ initialized: false }]);
    const response = await realFetch(`${baseUrl}/health/ready`);
    expect(response.status).toBe(503);
    expect(await response.json()).toMatchObject({
      checks: { database: 'down' },
    });
  });

  it('returns 503 without leaking a database connection error', async () => {
    query.mockRejectedValue(new Error('postgres://user:SECRET@host'));
    const response = await realFetch(`${baseUrl}/health/ready`);
    expect(response.status).toBe(503);
    expect(await response.text()).not.toContain('SECRET');
  });

  it('returns 503 for accounting timeouts', async () => {
    dependencyFetch.mockRejectedValue(new Error('timeout'));
    const response = await realFetch(`${baseUrl}/health/ready`);
    expect(response.status).toBe(503);
    expect(await response.json()).toMatchObject({
      checks: { accounting: 'down' },
    });
  });

  it('rejects HTTP 200 with an unhealthy accounting envelope', async () => {
    dependencyFetch.mockResolvedValue(
      Response.json({ success: false, data: null }),
    );
    expect((await realFetch(`${baseUrl}/health/ready`)).status).toBe(503);
  });
});
