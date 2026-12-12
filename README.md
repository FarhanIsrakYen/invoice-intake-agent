# Invoice Intake Agent

NestJS invoice workflow using Node 24, PostgreSQL 17, and a Python accounting API Docker setup. Includes invoice ingestion, Gemini extraction, validation, stored workflow state, and review pages. Application and CLI startup initialize TypeORM and apply pending invoice migrations under a PostgreSQL advisory lock. `accounting_api.py` is a local health-only stub; registration requires the full accounting service, including partner, tax-code, and invoice endpoints.

## Docker

```sh
docker compose up --build -d
docker compose ps
curl http://localhost:3000/health/ready
docker compose down
```

Compose provides local defaults; an `.env` file is optional. Copy `.env.example` to `.env` to change ports or future extraction settings. PostgreSQL data persists in the `postgres-data` volume. The sample credentials are for local development.

For invoice extraction, set `GOOGLE_GENERATIVE_AI_API_KEY` and `GEMINI_MODEL` in `.env`, then recreate the app with `docker compose up -d`. The service can start without these settings, but extraction cannot succeed. The bundled health-only accounting stub cannot validate or register invoices; configure the full accounting service before processing real documents.

```sh
docker compose exec app node dist/cli.js list
docker compose exec app node dist/cli.js process-directory invoices
```

Review stored invoice results at `http://localhost:3000/review`.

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
| `GET /health`, `GET /health/live` | Process liveness |
| `GET /health/ready` | Checks PostgreSQL and accounting API; returns 503 if either fails |

## Verification

```sh
pnpm typecheck
pnpm test
pnpm build
pnpm start:prod
```

Tests run HTTP requests against the Nest application with dependency health probes replaced by test doubles. They do not require Docker. The Dockerfile uses the same build script and lockfile as local development.

Run the unit tests with `npx.cmd pnpm test:unit`, or use `npx.cmd pnpm test:unit:coverage` for coverage. Document-loader tests use the supplied files in `invoices/`.

The separate source-preservation audit runs with `npx.cmd pnpm test:accounting-boundary`. It requires the original `TAKE_HOME.md` in the project root to compare section 8 against `accounting_api.py`; that assignment file is not included in this checkout.
