export function validateEnvironment(env: Record<string, unknown>): Record<string, unknown> {
  const port = integer(env.PORT ?? 3000, 'PORT', 65535);
  const timeout = integer(env.ACCOUNTING_API_TIMEOUT_MS ?? 3000, 'ACCOUNTING_API_TIMEOUT_MS', 60000);
  const databaseUrl = url(env.DATABASE_URL, 'DATABASE_URL', ['postgres:', 'postgresql:']);
  const accountingUrl = url(env.ACCOUNTING_API_URL, 'ACCOUNTING_API_URL', ['http:', 'https:']);
  return {
    ...env,
    HOST: env.HOST || '0.0.0.0',
    PORT: port,
    DATABASE_URL: databaseUrl,
    ACCOUNTING_API_URL: accountingUrl,
    ACCOUNTING_API_TIMEOUT_MS: timeout,
  };
}

function integer(value: unknown, name: string, max: number): number {
  const parsed = Number(value);
  if (!Number.isInteger(parsed) || parsed < 1 || parsed > max) {
    throw new Error(`${name} must be an integer between 1 and ${max}`);
  }
  return parsed;
}

function url(value: unknown, name: string, protocols: string[]): string {
  try {
    const parsed = new URL(String(value));
    if (protocols.includes(parsed.protocol) && parsed.hostname) return String(value);
  } catch {}
  throw new Error(`${name} must be a valid ${protocols.join(' or ')} URL`);
}
