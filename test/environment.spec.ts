import { validateEnvironment } from '../src/config/environment';

const valid = {
  DATABASE_URL: 'postgresql://demo:local@localhost:5432/invoices',
  ACCOUNTING_API_URL: 'http://localhost:8080',
  ACCOUNTING_API_KEY: 'demo-key-1234',
  GEMINI_MODEL: 'test-model-placeholder',
};

describe('environment validation', () => {
  it('coerces the port and supports infrastructure startup without a model key', () => {
    expect(validateEnvironment({ ...valid, PORT: '3001' })).toMatchObject({
      PORT: 3001,
      GOOGLE_GENERATIVE_AI_API_KEY: '',
    });
  });

  it.each([
    { PORT: '0' },
    { PORT: '65536' },
    { PORT: 'not-a-port' },
    { DATABASE_URL: 'https://localhost/database' },
    { ACCOUNTING_API_URL: 'file:///etc/passwd' },
    { ACCOUNTING_API_KEY: '' },
    { ACCOUNTING_API_TIMEOUT_MS: '0' },
    { ACCOUNTING_API_TIMEOUT_MS: '60001' },
    { EXTRACTION_MAX_CONCURRENCY: '0' },
    { EXTRACTION_MAX_RETRIES: '4' },
  ])('rejects invalid configuration %j', (override) => {
    expect(() => validateEnvironment({ ...valid, ...override })).toThrow(
      'Invalid environment configuration',
    );
  });

  it('reports fields without revealing rejected secrets', () => {
    expect(() =>
      validateEnvironment({
        ...valid,
        DATABASE_URL: 'invalid://user:SECRET@host',
      }),
    ).toThrow(/^Invalid environment configuration: DATABASE_URL$/);
  });
});
