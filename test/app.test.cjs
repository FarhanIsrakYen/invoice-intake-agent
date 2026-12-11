require('reflect-metadata');
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { Test } = require('@nestjs/testing');
const { ConfigModule } = require('@nestjs/config');
const { AppController } = require('../dist/app.controller');
const { HealthModule } = require('../dist/health/health.module');
const { DatabaseService } = require('../dist/database/database.service');
const { AccountingService } = require('../dist/accounting/accounting.service');
const { validateEnvironment } = require('../dist/config/environment');

test('environment validation applies defaults and rejects invalid settings', () => {
  const valid = {
    DATABASE_URL: 'postgresql://user:password@localhost/invoices',
    ACCOUNTING_API_URL: 'http://localhost:8080',
  };
  assert.equal(validateEnvironment(valid).PORT, 3000);
  assert.equal(validateEnvironment({ ...valid, PORT: '4000' }).PORT, 4000);
  assert.throws(() => validateEnvironment({ ...valid, PORT: '0' }), /PORT/);
  assert.throws(() => validateEnvironment({ ...valid, DATABASE_URL: '' }), /DATABASE_URL/);
  assert.throws(() => validateEnvironment({ ...valid, ACCOUNTING_API_URL: 'ftp://localhost' }), /ACCOUNTING_API_URL/);
  assert.throws(() => validateEnvironment({ ...valid, ACCOUNTING_API_TIMEOUT_MS: '-1' }), /ACCOUNTING_API_TIMEOUT_MS/);
});

test('HTTP liveness and readiness reflect dependency failures', async (t) => {
  let databaseDown = false;
  let accountingDown = false;
  const module = await Test.createTestingModule({
    imports: [ConfigModule.forRoot({ ignoreEnvFile: true, isGlobal: true }), HealthModule],
    controllers: [AppController],
  })
    .overrideProvider(DatabaseService)
    .useValue({ checkHealth: async () => { if (databaseDown) throw new Error('private database details'); } })
    .overrideProvider(AccountingService)
    .useValue({ checkHealth: async () => { if (accountingDown) throw new Error('private accounting details'); } })
    .compile();
  const app = module.createNestApplication();
  app.useLogger(false);
  t.after(() => app.close());
  await app.listen(0, '127.0.0.1');
  const base = await app.getUrl();

  const root = await fetch(base);
  assert.equal(root.status, 200);
  assert.equal((await root.json()).service, 'invoice-intake-agent');
  assert.equal((await fetch(`${base}/health/ready`)).status, 200);

  for (const failing of ['database', 'accounting', 'both']) {
    databaseDown = failing !== 'accounting';
    accountingDown = failing !== 'database';
    const response = await fetch(`${base}/health/ready`);
    assert.equal(response.status, 503);
    assert.deepEqual(await response.json(), {
      status: 'error',
      checks: { database: databaseDown ? 'down' : 'up', accounting: accountingDown ? 'down' : 'up' },
    });
    assert.equal((await fetch(`${base}/health/live`)).status, 200);
  }
});

test('accounting probe rejects unhealthy HTTP and payload responses', async (t) => {
  const { createServer } = require('node:http');
  let status = 200;
  let body = { success: true, data: { status: 'ok' } };
  const server = createServer((req, res) => {
    assert.equal(req.url, '/health');
    res.writeHead(status, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify(body));
  });
  t.after(() => new Promise((resolve) => server.close(resolve)));
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const values = {
    ACCOUNTING_API_URL: `http://127.0.0.1:${server.address().port}/`,
    ACCOUNTING_API_TIMEOUT_MS: 1000,
  };
  const service = new AccountingService({ getOrThrow: (key) => values[key] });
  await service.checkHealth();
  status = 503;
  await assert.rejects(service.checkHealth(), /unavailable/);
  status = 200;
  body = { success: true, data: { status: 'down' } };
  await assert.rejects(service.checkHealth(), /unhealthy/);
});
