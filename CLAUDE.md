# Tellwind server — Tellwind: follow the boat

Self-hosted server for **Tellwind**. It receives snapshot uploads from the boat-side Signal K
plugin *Tellwind Logger* (`signalk-tellwind`, local checkout `../signalk-tellwind`), stores
them, and will later serve a web app (maps, charts; see `CONTEXT.md` for its features).
`BRIEF.md` is the original brief.

## Stack
- TypeScript, Node ≥ 24, ESM. Source runs directly via Node type stripping (`node src/main.ts`),
  so only **erasable** TS syntax (no enums/namespaces/parameter properties) and **`.ts` import
  extensions** (rewritten to `.js` by `tsc` for `dist/`).
- Fastify 5, `pg`, Ajv (requests validated with schemas loaded from `contract/ingest.yaml`).
- PostgreSQL 17 + PostGIS (image `db/Dockerfile`: official postgres + PGDG PostGIS, multi-arch).
  No TimescaleDB; can be added later if ever needed.
- Tests: vitest, run serially against a real Postgres (`tellwind_test`, created on demand).
- npm workspaces: `server/` now, `web/` (web app) later in this same repo.

## Commands (from the repository root)
```sh
npm install
npm run db:up            # docker compose: Postgres+PostGIS on 127.0.0.1:5432
npm test                 # vitest (needs db:up)
npm run typecheck
npm run build            # tsc → server/dist
npm run check:contract   # contract vs plugin (local checkout, else GitHub main); --remote / --local
npm run dev -w server    # watch mode, reads ../.env (copy .env.example)
npm run migrate -w server
```

## Layout
| Path | Role |
|---|---|
| `contract/ingest.yaml` | Upload contract (OpenAPI 3.1), copy of the plugin's `openapi/ingest.yaml` |
| `scripts/contract-sync.mjs` | Compares the contract with the plugin's copy (ignores our leading `#` header) |
| `server/src/config.ts` | Env config (`DATABASE_URL`, `PORT`, `HOST`, `LOG_LEVEL`, `TRUST_PROXY`, `MIGRATE_ON_START`) |
| `server/src/app.ts` | `buildApp({config, pool})`: Fastify instance, routes; `/healthz`, `/readyz` |
| `server/src/migrate.ts` | Applies `server/migrations/NNNN_name.sql` in order, one transaction each, advisory lock |
| `server/src/main.ts` | Entry: migrate, listen, graceful shutdown |
| `server/test/helpers/db.ts` | `testPool()`: creates + migrates the test database |

Migrations are append-only: never edit an applied migration, add a new file.

## The contract (source of truth: `contract/ingest.yaml`)
`POST /api/v1/ingest`, `Authorization: Bearer <apiKey>`, optional `Content-Encoding: gzip`
(accept gzip and identity). Body `{ schemaVersion: 1, boatId, sentAt, records: [{ ts, values }] }`.
- `boatId` = Signal K self id (`urn:mrn:signalk:uuid:…` / `urn:mrn:imo:mmsi:…`), opaque.
- `values` keyed by Signal K path, raw SI units, `null` = missing/stale, `navigation.position`
  = `{latitude, longitude}`. **Store unknown keys; never reject them.** Store raw values;
  unit conversion is the web app's job.
- **Idempotent on `(boatId, ts)`** (compare `ts` as an instant, not a string): store at most once,
  resends are normal → `200 {accepted, duplicates}`.
- Status codes and the plugin's reaction: 2xx delete locally · 401/403 plugin stops until
  reconfigured (403 = valid key, wrong `boatId`) · 413 plugin halves batch (also used for > 1000
  records) · 400 bad gzip/JSON, 422 invalid structure or unknown `schemaVersion` (3 retries,
  then set aside) · 429/5xx backoff, honours `Retry-After`.
- Behavioural reference: `../signalk-tellwind/test/mock/mockIngestServer.ts`.
- Contract changes are made in the plugin first, then copied here; `npm run check:contract`
  (and a test) must pass.
- Future `schemaVersion: 2` = aggregates (avg/min/max): storage keeps `schema_version` + raw
  JSONB so it needs no painful migration. v1 server rejects unknown versions with 422.

## Constraints
- Never log API keys or `Authorization` headers (logger redacts them; don't log bodies with keys).
- API keys: one or more per boat, bound to a `boatId`, stored as SHA-256 of a high-entropy secret,
  shown **once** on creation; revoke/regenerate instead of "show again".
- Cap the **decompressed** body (gzip bombs) → 413.
- Insert a batch atomically (single transaction).
- HTTPS is terminated by a reverse proxy (e.g. Traefik); the app speaks plain HTTP.
- Tests check real requests/responses against the OpenAPI spec.
- No backups needed; keep all data (no retention limit).
- Single user for now (no user management), but keep boats/ownership separable so multi-user
  can be added later.
- Repository is local only: ask before creating a GitHub repo or pushing.

## Decisions for later phases
- Tracks are derived from records; deleting a track deletes the track and **hides** its records.
- Dates in the UI use the browser's time zone.
- Reverse geocoding: OpenWeatherMap geocoding API (start and end of each track), key from settings.

## Phases
0 scaffold · 1 ingest + key CLI · 2 deployment (Docker, Traefik) · 3 derived tracks/status/geocoding ·
4 read API · 5 trips, sharing, settings, weather · 6 web app.
