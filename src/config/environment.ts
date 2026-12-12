import { z } from 'zod';

const integer = (fallback: number, min: number, max: number) =>
  z.coerce.number().int().min(min).max(max).default(fallback);

const serviceUrl = (protocols: string[]) =>
  z.string().refine((value) => {
    try {
      const parsed = new URL(value);
      return protocols.includes(parsed.protocol) && Boolean(parsed.hostname);
    } catch {
      return false;
    }
  });

const environmentSchema = z.object({
  HOST: z.string().min(1).default('0.0.0.0'),
  PORT: integer(3000, 1, 65535),
  DATABASE_URL: serviceUrl(['postgres:', 'postgresql:']),
  ACCOUNTING_API_URL: serviceUrl(['http:', 'https:']),
  ACCOUNTING_API_KEY: z.string().min(1).default('demo-key-1234'),
  ACCOUNTING_API_TIMEOUT_MS: integer(3000, 1, 60000),
  GOOGLE_GENERATIVE_AI_API_KEY: z.string().default(''),
  GEMINI_MODEL: z.string().default(''),
  EXTRACTION_TIMEOUT_MS: integer(120000, 1, 2147483647),
  EXTRACTION_MAX_RETRIES: integer(2, 0, 3),
  EXTRACTION_RETRY_BASE_MS: integer(1000, 1, 60000),
  EXTRACTION_MAX_CONCURRENCY: integer(1, 1, 100),
  EXTRACTION_MAX_FILE_BYTES: integer(10485760, 1, Number.MAX_SAFE_INTEGER),
  EXTRACTION_MAX_OUTPUT_TOKENS: integer(16384, 1, 1000000),
});

export type Environment = z.infer<typeof environmentSchema>;

export function validateEnvironment(env: Record<string, unknown>): Environment {
  const result = environmentSchema.safeParse(env);
  if (!result.success) {
    const fields = [
      ...new Set(result.error.issues.map((issue) => issue.path.join('.'))),
    ];
    throw new Error(`Invalid environment configuration: ${fields.join(', ')}`);
  }
  return { ...env, ...result.data };
}
