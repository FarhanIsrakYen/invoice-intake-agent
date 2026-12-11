# Invoice Intake Agent

Initial NestJS foundation using the supplied Node 24, PostgreSQL 17, and Python accounting API Docker setup. Includes configuration validation, a PostgreSQL pool, dependency health checks, and graceful shutdown. Invoice ingestion, Gemini extraction, database tables, and accounting writes are future work. `accounting_api.py` is a local health-only stub, not a real accounting service.

## Docker

```sh
docker compose up --build -d
docker compose ps
curl http://localhost:3000/health/ready
docker compose down
```

Compose provides local defaults; an `.env` file is optional. Copy `.env.example` to `.env` to change ports or future extraction settings. PostgreSQL data persists in the `postgres-data` volume. The sample credentials are for local development.

## Local development

Use Node 24 and pnpm 10.34.9. If pnpm is missing, run `npm install --global pnpm@10.34.9`.

```sh
cp .env.example .env
pnpm install --frozen-lockfile
docker compose up -d postgres accounting-api
pnpm start:dev
```

The development script compiles TypeScript in watch mode and restarts the server after successful builds.

On PowerShell, use `Copy-Item .env.example .env` instead of `cp`; use `pnpm.cmd` if script execution policy blocks `pnpm`.

The example uses localhost for dependency URLs; Compose overrides these with service names inside the app container. If you change `POSTGRES_PORT` or `ACCOUNTING_PORT`, update the matching localhost URL in `.env` too.

## Endpoints

| Route | Behavior |
| --- | --- |
| `GET /` | Service name, version, and status |
| `GET /health/live` | Process liveness |
| `GET /health/ready` | Checks PostgreSQL and accounting API; returns 503 if either fails |

## Verification

```sh
pnpm typecheck
pnpm test
pnpm build
pnpm start:prod
```

Tests run HTTP requests against the Nest application with dependency health probes replaced by test doubles. They do not require Docker. The Dockerfile uses the same build script and lockfile as local development.
