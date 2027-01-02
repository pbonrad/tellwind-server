# Tellwind server — Tellwind: follow the boat

Self-hosted server for **Tellwind**. It receives interval records (schemaVersion 2) from the boat-side Signal K
plugin *Tellwind Logger* (`signalk-tellwind`, local checkout `../signalk-tellwind`), stores
them, and will later serve a responsive web app: dashboard (boat status Sailing/Motoring/Moored/Offline,
current or last track on a map, weather, sailing data), tracks (list by month, merge, delete,
export CSV/TXT/GPX/JSON, edit start/end place names), trips (date ranges grouping tracks, public
share links with optional expiry), statistics (miles, days, countries per year), users (later)
and settings (boat name, plugin API key, OpenWeatherMap key).
`BRIEF.md` is the original brief.

## Stack
- TypeScript, Node ≥ 24, ESM. Source runs directly via Node type stripping (`node src/main.ts`),
  so only **erasable** TS syntax (no enums/namespaces/parameter properties) and **`.ts` import
  extensions** (rewritten to `.js` by `tsc` for `dist/`).
- Fastify 5, `pg`, Ajv (requests validated with schemas loaded from `contract/ingest.yaml`).
- PostgreSQL 17 + PostGIS: image `imresamu/postgis:17-3.6` (multi-arch build by a docker-postgis maintainer;
  the official `postgis/postgis` is amd64 only). Stay on PG 17 (major upgrade = dump/restore).
  No TimescaleDB; can be added later if ever needed.
- Tests: vitest, run serially against a real Postgres (`tellwind_test`, created on demand).
- npm workspaces: `server/` and `web/` (web app) in this same repo.
- Web app: React 19 + Vite 8, React Router 8 (data router), TanStack Query; plain CSS with theme
  variables (light/dark via `<html data-theme>`, see `app/theme.ts`), no UI kit. TypeScript 7 for both workspaces
  (no JS API, hence our own type generator instead of openapi-typescript). Tests: vitest + jsdom +
  Testing Library; Playwright browser tests (`web/e2e/`) against the real server.

## Commands (from the repository root)
```sh
npm install
npm run db:up            # dev Postgres+PostGIS on 127.0.0.1:5432 (docker-compose.dev.yml, project tellwind-dev)
npm test                 # vitest (needs db:up)
npm run typecheck
npm run build            # tsc → server/dist
npm run check:contract   # contract vs plugin (local checkout, else GitHub main); --remote / --local
npm run dev -w server    # watch mode, reads ../.env (copy .env.example)
npm run migrate -w server
npm run cli -w server -- key create <boat> [--label pi] [--name "Blue Haven"] [--user <name>]   # token shown once
npm run cli -w server -- key list | key revoke <id|prefix> | boat add [<signalkId>] [--name] [--user] | boat list
npm run cli -w server -- notify test [<url>]   # test message to NOTIFY_URLS
npm run cli -w server -- boat owner <boat> <username> | boat clear <boat> [--yes]   # clear: delete a boat's data, keep boat + keys (dry run without --yes)
# <boat> = number from `boat list` or Signal K id; new boats belong to --user, default the only user (else error)
npm run simulate -- list | day-trip | lock | week | funen | passage | live [--speed 60] | moored [--harbour kiel --minutes 60]   # Demo Boat test data
npm run demo:up [-- --local-plugin ../signalk-tellwind]   # Signal K + plugin in Docker → dev server
npm run demo:down | demo:reset
npm run dev:web          # Vite dev server :5173, proxies /api to :3000 (no changeOrigin: same-origin check passes)
npm run gen:api          # contract/api.yaml → web/src/api/schema.gen.ts (typecheck/CI fail when stale)
npm run check:sim-routes # simulator harbours/routes on the water (Chrome + OpenFreeMap tiles); new routes: scripts/sim-routes/build.mjs
npm run check:routes     # 60 known suggested routes all over Europe against scripts/routes/expected.json, about two minutes; `!` = a rule of the marks broken (`-- <name>`; `-- --accept` after looking at a wanted change); after every change of server/src/routing/ or seamap/
node scripts/routes/long.mjs [<name>…] [--exact] [--at-once 3]   # 18 passages too long for one search (rough.ts, long.ts), pictures in .route-check/long/; look at them after a change of ROUGH in rules.ts; about 7 minutes with --exact
npm run screenshots      # docs/screenshots/*.png for README and docs/autopilot.md; `-- course` = only those whose name starts so (simulator data only; own server :3400 + DB tellwind_screenshots)
npm run screenshots -- live-   # the website's first screen (map and wind instrument), on another passage: only in a run of its own
npm run site             # the website → site/dist (fails on dead links, anchors and missing screenshots)
npm run e2e              # Playwright (needs db:up + build; DB tellwind_e2e; PLAYWRIGHT_CHANNEL=chrome locally)
npm run review:env       # review server for /role-review (simulator data only; :3500, DB tellwind_review, sails live until Ctrl-C; -- --state home: moored at the home berth; --state offline: there, silent since yesterday; --port 3501: a second one beside it)
```
`npm test`, `npm run typecheck` and `npm run build` cover both workspaces.

## CI
`.github/workflows/ci.yml` on pushes to main, tags `v*` and pull requests: test job (PostGIS service as in
production) → typecheck, contract check against the plugin's GitHub main, tests, build; docker job starts the
production stack with the app built from the commit (`docker-compose.build.yml`) and smoke-tests readyz,
/api/docs answering 404 (no API reference in production), a web app deep link, CLI key creation and a gzip upload; the test job also runs the Playwright tests; publish job (pushes only, after both) builds amd64+arm64 and
pushes `ghcr.io/pbonrad/tellwind-server` (`edge` from main; `X.Y.Z`, `X.Y`, `X`, `latest` from tags `vX.Y.Z`).
`.github/workflows/pages.yml` publishes the website (`site/`, https://pbonrad.github.io/tellwind-server/) on pushes to main that touch it, `docs/`, the README or the icons.
`.github/dependabot.yml`: weekly npm, Dockerfile, compose and Actions updates (no Node, @types/node or PostgreSQL majors).
Releases: bump versions, push main and wait for its CI to pass, then tag `vX.Y.Z`, push the tag, and once its image is
published a GitHub release with notes (`gh release create`). (v0.14.0 was tagged before CI had passed: no image exists.)
Public open-source repo (Apache-2.0): `CONTRIBUTING.md`, `SECURITY.md` (private vulnerability reporting is on),
issue templates and a PR template in `.github/`; keep them in step with the rules here.
GitHub rulesets on main: "no force push or deletion" (no bypass; never rewrite pushed history) and "CI must pass"
(the test and docker checks before merging a pull request; admins bypass, so direct pushes work).

## Where things are
- Module table (one row per file, with the rules and decisions behind it): [docs/layout.md](docs/layout.md). Read the rows for the code you touch.
- Tables, columns and their rules: [docs/database.md](docs/database.md).
- What the course does together with an autopilot, for skippers: [docs/autopilot.md](docs/autopilot.md). Keep it in step with the plugin's `course.ts` and `advance.ts`.
- Every notification with its text and rules, for users: [docs/notifications.md](docs/notifications.md). Keep it in step with `server/src/notify/`; redraw its pictures with `npm run screenshots:notifications` when a text changes.
- What the iPhone widget and the watch Shortcut show, for users: [docs/widget.md](docs/widget.md). Keep it in step with `server/src/widget/status.ts` and `web/src/settings/widget-script.js`; redraw its pictures with `npm run screenshots:widget` when either changes.
- The website: [site/](site/), built by `scripts/site/build.mjs`. Its own pages are in `site/pages/`; the guides come from `docs/*.md` and the list of outside services from the README's *Privacy* section, never written twice. Keep its claims in step with the README. Very little text (start page at most 250 words, pages about 300), and the look "a passage on a sea chart": the track line runs through every page (owner, 2026-12-29).
- Owner's decisions by phase and release (settled, do not re-litigate): [docs/history.md](docs/history.md).

## Invariants
- Every read of `records` or `weather_observations` filters `NOT is_hidden(boat_id, ts)`. Hidden ranges are never shown or exported.
- Every reader of positions filters `NOT position_outlier` (tracks, status, latest position, weather).
- A new table with `boat_id` goes into `BOAT_DATA` in `server/src/boat-data.ts`, or `boat clear` leaves its data behind.
- Migrations are append-only: never edit an applied migration, add a new file.
- Anything that may change a dashboard calls `app.live.notify(boatId)`.
- Share pages never serve `electrical.*` values, a trip's planned legs unless the link shows them (`share_links.show_plan`, off by default; never which routes they are), the boat's position outside the shared window, the course on the instruments, MMSI or call sign, or owner-only weather warnings.
- Live on board (`web/src/onboard/`): the ships around the boat never leave the device and never show on share pages; values are shown as the boat's only when the Signal K that answers has its `signalkId`; no collision alarms.
- AI assistants (`mcp/`) only read, the status and tracks of the key's own boat, and never get coordinates or a track's line.
- Tellwind never engages a pilot, never replaces or stops a plotter's course, starts nothing while the pilot is in Track mode
  or its mode is unknown (the plugin's setting `ignoreUnknownPilot` allows the latter, off by default),
  and only when course control is on in the plugin (off by default). It moves on to the next waypoint only with the plugin's `advanceWaypoints` (off by default), then in every pilot mode. Course commands expire (2 min). The plugin enforces all of it; the server never sends anything that asks for more.
- A planned route is deleted because the boat said so only on an explicit `DELETE`, never because it is missing somewhere.
- Never log API keys, `Authorization` headers or share and invite tokens (request logs mask them via `maskShareTokens`).
- Units are converted only in `web/src/format/units.ts`; all UI text lives in `web/src/i18n/`.
- Weather comes from Open-Meteo, the tide from Open Waters' tide gauges (`tides/`, `TIDES_ENABLED`; its data never into the repository, some of it is
  non-commercial), currents from Rijkswaterstaat's model where it reaches and BSH's in the western Baltic (`currents/`, `CURRENTS_ENABLED`; never into the repository, no page waits for them; the arrows on the map never show Open-Meteo's), from the Channel Islands to Brest the tide alone from Shom's atlas
  (`server/data/shom.gz`, built by `scripts/currents/shom.py`, `currents/atlas.ts`; no wind added: owner, 2026-12-30), after the forecast within 5 nm of the German coast the tide alone too
  (`server/data/german-bight.gz`, built by `scripts/currents/german-bight.py`, `currents/bight.ts`); OpenWeatherMap is used for place names only; bridges and locks along routes and
  tracks from Open Waters Seamap tiles the server fetches (`seamap/`, `SEAMAP_ENABLED`); borders from the bundled
  Natural Earth map on land and Marine Regions at sea (`server/data/countries.json.gz`, `waters.json.gz`, `geo/countries.ts`; the maps' sea borders
  come from the same build, `scripts/countries/waters.mjs`), never an online lookup. Tests, e2e and screenshots read the tiles
  in `server/test/fixtures/seamap` (`SEAMAP_TILES_URL=file://…`), never the internet. Depths along planned routes from Open Waters
  Seascape (`seascape/`, `DEPTHS_ENABLED`; test tiles in `server/test/fixtures/seascape`, `SEASCAPE_TILES_URL`), taken down to the lowest tide with
  `server/data/msl-lat.gz`. They mark a route and never say that the boat fits; not under way (dashboard) and not on share pages.
  Official soundings go before Seascape's depths where a country has them (`soundings/`, `SOUNDINGS_ENABLED`; the Netherlands so far): an addition only, everything works without them.
  What ships' lanes are: official data in the image (`server/data/ship-routes.json.gz`), in the Baltic HELCOM's, fetched (`seamap/helcom.ts`, `SHIP_ROUTES_ENABLED`; non-commercial, never into the repository; off in tests, e2e and screenshots).
  Official registers of bridges and locks (`registers/`, `REGISTERS_ENABLED`; the Netherlands so far) go before the map's: never a single bridge or lock in the code;
  a closure is shown; a suggested route goes round it where there is a way, and the much shorter one through it is offered beside it (owner, 2026-12-27). Both off in tests, e2e and screenshots (`REGISTERS_ENABLED=false`, `SOUNDINGS_ENABLED=false`).
  Suggested routes (`routing/`, `ROUTING_ENABLED`, off by default) use the same tiles: "suggested, check it on a chart", never "safe", never the destination by themselves.
- A new setting also goes into `docker-compose.yml`'s `environment`, or `.env` never reaches the container.
- Tellwind is for planning, reviewing and the logbook, never for navigation. Say "not for navigation" where a sailor might take a number as a fix.

## Deployment (README.md has the user-facing guide)
- `docker-compose.yml` pulls the published images; `docker-compose.build.yml` builds the app from source.
- `Dockerfile` (repo root context): multi-stage, node:24-alpine, runs `server/dist/main.js` as user
  `node`, HEALTHCHECK on `/healthz`. Label `net.unraid.docker.icon` = `web/public/icon-512.png` on main by URL: keep that path. Label `dev.dozzle.icon` = `web/public/favicon.svg` as a base64 data URI: renew it when the icon changes. Image needs `contract/` (validation) and `server/migrations/`.
- `docker-compose.yml`: production stack (project `tellwind`): `db` (not published) + `app`
  (published on `${TELLWIND_BIND:-127.0.0.1}:${TELLWIND_PORT:-3000}`), migrations on start.
  `POSTGRES_PASSWORD` required in `.env` (URL-safe, it goes into `DATABASE_URL`).
- `docker-compose.traefik.yml`: override with Traefik labels (`TELLWIND_DOMAIN`, `TRAEFIK_NETWORK`,
  `TRAEFIK_ENTRYPOINT`, `TRAEFIK_CERTRESOLVER`), removes the published port, sets `TRUST_PROXY` to 1.
- CLI in production: `docker compose exec app node server/dist/cli.js …`.
- `/healthz` and `/readyz` are not request-logged.
- README.md is user-facing (features, self-hosting, operations); keep it in sync when behaviour,
  configuration or commands change. When the web app's look changes noticeably, refresh the
  screenshots (`npm run build && npm run screenshots`, script `web/screenshots/take.ts`) and check them
  before committing: simulator data only, never real positions. Screenshots taken to check a change are kept in `review-screenshots/<date>-<topic>/` (gitignored, owner's wish: never discarded, never committed). The plugin's Appstore entry links
  `dashboard-desktop-light.png`, `share-phone-light.png` and `trip-desktop-light.png` on main by name: keep
  those names (or update the plugin's `package.json`). CONTEXT.md is the owner's private notes: never commit it.

## The contract (source of truth: `contract/ingest.yaml`)
Contract 2.4.1 (plugin 0.7.0; 2.4.1 in words only: one record per minute under way, `intervalSeconds` may change from record to record; 2.4 adds `PUT /api/v1/boat/tracks` and `tracks` in the plan: positions Signal K recorded, sent only when the owner looks for them, see `import/signalk.ts`; 2.3 adds `/api/v1/boat/plan` (long poll), `/boat/routes/{id}` and `/boat/course`: routes, destination and course with the boat's Signal K, see `planned/signalk.ts` and `planned/course.ts`; 2.1 only documents `belowKeel` and that true wind may be calculated by the plugin; 2.2 adds `PUT /api/v1/vessel`, the vessel's MMSI, call sign and dimensions from Signal K, see `boats/details.ts`, and documents the plugin's short first record ≈ 15 s after a start, uploaded at once (ts on a whole second, not a boundary; `intervalSeconds` = time covered). `POST /api/v1/ingest`, `Authorization: Bearer <apiKey>`, optional
`Content-Encoding: gzip` (accept gzip and identity). Body
`{ schemaVersion: 2, boatId, sentAt, records: [{ ts, intervalSeconds, samples, values }] }`.
**Only schemaVersion 2**: 1 (withdrawn, plugin 0.1.0) and anything else → 422 `unsupported schemaVersion N`.
- `boatId` = Signal K self id (`urn:mrn:signalk:uuid:…` / `urn:mrn:imo:mmsi:…`), opaque. The API key identifies
  the boat; a boat without Signal K id stores the first upload's (owner's decision), later a different one = 403.
- A record summarises `(ts − intervalSeconds, ts]` (plugin default 300 s, 60 s under way since 0.7.0); `samples` = seconds sampled.
- `values` keyed by Signal K path, raw SI units: linear `{avg, min, max, n}` (speeds, depths, roll,
  pitch, batteries), angles `{mean, spread, n}` (headings, COG, AWA/TWA −π…π, TWD; circular mean,
  spread 0..1), `navigation.position` = latest fix at the boundary `{latitude, longitude}`, `null` = no
  data. **Store unknown keys** (they must still have one of these shapes, as the schema says). Store raw
  values; unit conversion is the web app's job.
- Server-side producers (simulator, imports) summarise like the plugin via `src/aggregate.ts`
  (`summariseLinear`, `summariseCircular`, `summariseSamples`; COG skipped below 0.15 m/s).
- **Idempotent on `(boatId, ts)`** (compare `ts` as an instant, not a string): store at most once,
  resends are normal → `200 {accepted, duplicates}`.
- Status codes and the plugin's reaction: 2xx delete locally · 401/403 plugin stops until
  reconfigured (403 = valid key, wrong `boatId`) · 413 plugin halves batch (also used for > 1000
  records) · 400 bad gzip/JSON, 422 invalid structure or unknown `schemaVersion` (3 retries,
  then set aside) · 429/5xx backoff, honours `Retry-After`.
- Behavioural reference: `../signalk-tellwind/test/mock/mockIngestServer.ts`.
- Contract changes are made in the plugin first, then copied here; `npm run check:contract`
  (and a test) must pass.
- Rollout: server and plugin 0.2.0 are pushed together (each CI checks the contract against the other
  repo's main; re-run the first one after the second push).

## Constraints
- Never log API keys or `Authorization` headers (logger redacts them; don't log bodies with keys).
- API keys: one or more per boat, bound to a `boatId`, stored as SHA-256 of a high-entropy secret,
  shown **once** on creation; revoke/regenerate instead of "show again".
- Cap the **decompressed** body (gzip bombs) → 413. KMZ imports: only the first `.kml` is unpacked, at most
  `KMZ_MAX_KML_BYTES` (64 MiB; route files `ROUTE_KMZ_MAX_KML_BYTES` 40 MiB, security review X4) (zip bombs) → 422.
- Authentication runs in `onRequest` (session: `requireUser`; ingest: API key), i.e. before any body is read:
  strangers can't make the server take in large uploads (imports allow 64 MiB).
- Error answers sent before the body was read (413, 401, bad gzip …) first drain the rest of the body
  (`drainRequest` in errors.ts, up to 10 MiB / 15 s; then the connection stays reusable). Otherwise
  the client gets EPIPE instead of the status, and the plugin only halves its batch on a real 413.
  Do not use `stream.pipeline()` on the request in preParsing: it destroys the request on teardown.
- Insert a batch atomically (single transaction).
- HTTPS is terminated by a reverse proxy (e.g. Traefik); the app speaks plain HTTP.
- Tests check real requests/responses against the OpenAPI spec.
- No backups needed; keep all data (no retention limit).
- The first user is created in the web app (`/setup`, guarded by the setup code: owner's decision, so a
  bot can't claim a fresh server); users change their own password in Settings → Account
  (`POST /api/v1/session/password`: current password required, wrong ones count as failed logins,
  all of the user's sessions end, this device gets a new one); further users join as crew through invite
  links (Crew in the account menu, owner's decision), other accounts and forgotten passwords with CLI `user set-password`
  (reset links later, owner's decision). Each user sees the boats they own (`boats.user_id`, one per user for
  now: owner's decision; several may follow) and those they are crew on (`boat_crew`); exactly one owner per
  boat (owner's decision): checked in `boatFor` (`api/routes.ts`, twin in `api/import-routes.ts`); other users'
  boats answer 404, the owner's things answer 403 for crew. SSE streams also end when the user is taken off the boat.
- Web auth: session cookie HttpOnly, SameSite=Lax, Secure when `req.protocol` is https; state-
  changing `/api/` requests with a foreign `Origin` → 403 (ingest exempt: it uses API keys);
  failed logins rate-limited per IP (10 / 5 min; once used up, every attempt gets 429); wrong user and wrong password answer identically.
- Live updates: anything that may change a dashboard calls `app.live.notify(boatId)` (ingest does,
  the worker calls `notifyAll()` after each run). SSE streams are ended in `preClose`, re-check
  their session every ping (25 s) and end on logout.

