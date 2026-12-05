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
npm run cli -w server -- boat owner <boat> <username> | boat clear <boat> [--yes]   # clear: delete a boat's data, keep boat + keys (dry run without --yes)
# <boat> = number from `boat list` or Signal K id; new boats belong to --user, default the only user (else error)
npm run simulate -- list | day-trip | lock | week | passage | live [--speed 60]   # Demo Boat test data
npm run demo:up [-- --local-plugin ../signalk-tellwind]   # Signal K + plugin in Docker → dev server
npm run demo:down | demo:reset
npm run dev:web          # Vite dev server :5173, proxies /api to :3000 (no changeOrigin: same-origin check passes)
npm run gen:api          # contract/api.yaml → web/src/api/schema.gen.ts (typecheck/CI fail when stale)
npm run check:sim-routes # simulator harbours/routes on the water (Chrome + OpenFreeMap tiles); new routes: scripts/sim-routes/build.mjs
npm run screenshots      # docs/screenshots/*.png for the README (simulator data only; own server :3400 + DB tellwind_screenshots)
npm run e2e              # Playwright (needs db:up + build; DB tellwind_e2e; PLAYWRIGHT_CHANNEL=chrome locally)
```
`npm test`, `npm run typecheck` and `npm run build` cover both workspaces.

## CI
`.github/workflows/ci.yml` on pushes to main, tags `v*` and pull requests: test job (PostGIS service as in
production) → typecheck, contract check against the plugin's GitHub main, tests, build; docker job starts the
production stack with the app built from the commit (`docker-compose.build.yml`) and smoke-tests readyz,
/api/docs answering 404 (no API reference in production), a web app deep link, CLI key creation and a gzip upload; the test job also runs the Playwright tests; publish job (pushes only, after both) builds amd64+arm64 and
pushes `ghcr.io/pbonrad/tellwind-server` (`edge` from main; `X.Y.Z`, `X.Y`, `X`, `latest` from tags `vX.Y.Z`).
`.github/dependabot.yml`: weekly npm, Dockerfile, compose and Actions updates (no Node, @types/node or PostgreSQL majors).
Releases: bump versions, tag `vX.Y.Z`, push the tag, then a GitHub release with notes (`gh release create`).
Public open-source repo (Apache-2.0): `CONTRIBUTING.md`, `SECURITY.md` (private vulnerability reporting is on),
issue templates and a PR template in `.github/`; keep them in step with the rules here.
GitHub rulesets on main: "no force push or deletion" (no bypass; never rewrite pushed history) and "CI must pass"
(the test and docker checks before merging a pull request; admins bypass, so direct pushes work).

## Layout
| Path | Role |
|---|---|
| `contract/ingest.yaml` | Upload contract (OpenAPI 3.1), copy of the plugin's `openapi/ingest.yaml` |
| `scripts/contract-sync.mjs` | Compares the contract with the plugin's copy (ignores our leading `#` header) |
| `server/src/config.ts` | Env config (`DATABASE_URL`, `PORT`, `HOST`, `LOG_LEVEL`, `TRUST_PROXY`, `MIGRATE_ON_START`, `MAX_BODY_BYTES`, `RATE_LIMIT_PER_MINUTE`, `OPENWEATHERMAP_API_KEY`, `IMPORT_MAX_BYTES`, `MAX_SPEED_KN`, `SIMULATED_WEATHER`, `SETUP_CODE`) |
| `server/src/contract.ts` | Loads `contract/ingest.yaml`, compiles its schemas with Ajv 2020 (`validateIngestRequest`, `MAX_RECORDS`) |
| `server/src/ingest/route.ts` | `POST /api/v1/ingest`: rate limit → auth (before the body is read) → Content-Type → gunzip with decompressed cap → schemaVersion (2 only) → >1000 records = 413 → Ajv (422) → boatId vs key: a boat without Signal K id takes the first upload's (`bindSignalkId`), else mismatch = 403 → store. Only `kind = 'signalk'` keys; a boat whose `source` is `phone` → 403 |
| `server/src/records.ts` | v2 record types and readers (`IntervalRecord`, `Linear`, `Circular`, `central`, `avgOf`, `maxOf`, `meanOf`, `positionOf`, `SCHEMA_VERSION`) |
| `server/src/aggregate.ts` | Summaries like the plugin for server-side producers: `summariseLinear` (weighted avg, min, max, n), `summariseCircular` (circular mean, spread, signed/unsigned), `summariseSamples`, `CIRCULAR_PATHS`, `COG_MIN_SOG` |
| `server/src/ingest/store.ts` | `storeBatch`: one transaction, `INSERT … ON CONFLICT (boat_id, ts) DO NOTHING`, logs the batch |
| `server/src/boat-data.ts` | `BOAT_DATA` (every table with a boat's data, children first), `countBoatData`, `clearBoatData` (one transaction under the track lock; keeps the boat row and, unless `keys`, its API keys). Used by CLI `boat clear` and `simulate --reset`. **A new table with `boat_id` must be added here.** |
| `server/src/keys.ts` | Boats and API keys (`tw_` + 32 random bytes, SHA-256 stored), `authenticate`, `resolveBoat` (number or Signal K id), `createBoat` (no Signal K id), `upsertBoat` (owner only set when none), `bindSignalkId`, `createKeyFor`, `replaceKey` (revokes all active plugin keys, phones keep theirs; one transaction) |
| `server/src/phones/` | Phones as a data source (migration 0015; owner's decisions: Traccar Client + OwnTracks, one source per boat (`boats.source` signalk \| phone, owner switches it, the other source gets 403), owner and crew connect their own phones, tracking switched on aboard only). `phones.ts`: phone keys in `api_keys` (`kind` 'phone', `user_id`, `app`, label = name, `last_fix` {received, kept}); `authenticatePhone` only while the user is not deactivated and still owner/crew of the boat; `listPhones` / `createPhone` / `removePhone` (its user or the owner). `routes.ts`: `/api/v1/traccar` (GET/POST; OsmAnd query/form `id`/`deviceid` + `lat`/`lon`/`location`/`timestamp`, or the current client's JSON `{device_id, location: {timestamp, coords}}`; 200 empty) and `/api/v1/owntracks` (POST, HTTP Basic password = key, checked in onRequest; `_type: location` only; 200 `[]`); rate limit per IP, 64 KiB bodies; `parseTime` (epoch s/ms, ISO, `yyyy-MM-dd HH:mm:ss`). `receive.ts`: `receiveFix` queued per phone: invalid / resent (≤ kept) / faster than MAX_SPEED_KN from the last received (beyond 200 m: car, train) / within 10 s of the last kept are dropped (still 200); else one record via `pointRecord` (shared with imports) from the last kept fix (none after a too-fast stretch), stored with `storeBatch` (own ingest batch, glitch check) → live notify + worker. Keys in Traccar query strings are masked in logs (`maskShareTokens`). Web: `settings/PhonesCard.tsx` (`SourceRow` for the owner: a row of the boat's facts, "Change" opens a dialog with both options and what switching means; Phones card for owner and crew: list, "Connect a phone" dialog (name + app) → key and server URL shown once with the app's steps (`CopyField`); Traccar also a QR code (`traccarQr`: `<url>?id=<key>&accuracy=high&interval=60`, the format Traccar Client's scanner reads: http(s) origin + path = server URL, query = settings), OwnTracks a QR code and an "Open in OwnTracks" link (`owntracksLink`: `owntracks:///config?inline=` + base64 of `{_type: configuration, mode: 3, url, auth, username 'tellwind', password: key, monitoring: 2}`, percent-encoded since Android URL-decodes the query (`+` → space); iOS needs "Allow external configuration" on, Android has no scanner of its own, both confirm before importing); codes drawn by `components/QrCode.tsx` (`uqr`, no dependencies; black on white SVG in the browser, never an outside service), Disconnect) |
| `server/src/errors.ts` | `HttpError`, error handler → `{error, message}`; DB unreachable → 503 + `Retry-After: 60` |
| `server/src/rate-limit.ts` | In-memory fixed-window limiter (429 + `Retry-After`) |
| `server/src/cli.ts` | Admin CLI (boats, keys) |
| `server/src/tracks/params.ts` | Thresholds: moving = SOG > 0.5 kn or > 100 m since previous; gap 30 min; min 0.25 nm; offline after 30 min |
| `server/src/tracks/detect.ts` | Pure detection: moving flags, clusters → tracks (departure/arrival snapshot included) |
| `server/src/tracks/rebuild.ts` | `rebuildTracks` for a boat after new data in [from, to]: grows the window, updates tracks in place |
| `server/src/tracks/geocode.ts` | `Geocoder` interface, `geocodePending` (cache by rounded coordinates) |
| `server/src/openweathermap.ts` | OpenWeatherMap clients: `OpenWeatherMapGeocoder`, `OpenWeatherMapWeather` (errors never contain the key/URL) |
| `server/src/weather/observe.ts` | `recordWeather`: fresh data (≤ 15 min old) → current weather every 15 min or after > 5 km; `extractWeather` → Signal K units |
| `server/src/tracks/status.ts` | `getBoatStatus`: sailing / motoring / moored / offline (motoring = moving and the newest record's engine battery above the threshold; owner's decision). Web: `.status-motoring` uses `--motoring-text` (darker amber in light mode for 4.5:1 on its tint); the engine's battery row in `Batteries` (dashboard, replay; `engine` from the outlet's `UserBoat`) shows `EngineTag` Engine on / off |
| `contract/api.yaml` | Read API for the web app (OpenAPI 3.1, owned here); tests validate every response against it |
| `server/src/contract.ts` | `Spec` loader (Ajv 2020) for both YAML files; `ingestSpec`, `apiSpec` |
| `server/src/auth/` | first-run setup (`setup.ts`: `GET/POST /api/v1/setup` while no user exists; needs the setup code = `SETUP_CODE` (≥ 8 chars, never logged) or a generated one written to the log at start (`main.ts`); wrong codes rate-limited like logins; the first user takes over ownerless boats; web `/setup` page (`SetupPage`), `/login` redirects there while needed), scrypt passwords (`password.ts`), users + CLI helpers (`users.ts`), sessions (`sessions.ts`: cookie `tellwind_session`, SHA-256 of token stored, 30 days sliding), routes + `requireUser` + origin check (`routes.ts`), hidden terminal input (`read-secret.ts`) |
| `server/src/crew/` | Crew (migration 0013): `crew.ts` (`boat_crew` (boat, user), `invites` (token SHA-256, `note`, 7 days, one use: accepting deletes it in the same transaction, `FOR UPDATE`), `users.disabled_at`; `acceptInvite` (new account or the logged-in one; `InviteError` gone / taken / aboard / invalid), `listCrew` with `manageable` = the account owns no boat and is crew nowhere else, `setCrewActive` (only manageable; deactivating ends their sessions), `removeCrew` (manageable: deletes the account, else only the crew row)), `invite-routes.ts` (public `GET/POST /api/v1/invites/{token}`; unknown tokens count like failed logins per IP; POST with username + password = new account + session cookie, empty body = the logged-in account). Crew may do everything except the owner's things: `ownBoatFor` in api/routes.ts (403) guards boat name, API key, crew and invites; imports check `role` in import-routes.ts. Deactivated users: `sessionUser` ignores them, login answers 403 only after the right password. Crew and invites are kept by `boat clear` (like API keys). Invite tokens are masked in request logs (`maskShareTokens`) |
| `server/src/api/` | Read routes (`routes.ts`; boats: `POST /boats` (409 above `MAX_BOATS_PER_USER` = 1 owned boat; crew boats don't count), `PATCH /boats/{id}` (name), `GET/POST /boats/{id}/api-key` (prefix/dates; POST replaces all keys, token once)), queries → DTOs (`queries.ts`; `getUserBoat` / `listBoats` = boats the user owns or is crew on, with `role` owner | crew and `owner` (username), own first; `listBoats` includes each boat's status; `getBoat` has no access check), time series with buckets/circular means (`series.ts`) |
| `server/src/api/queries.ts` (engine) | Engine detection (migration 0016, owner's decision: by a battery that only the alternator charges, e.g. the starter; threshold default 13.3 V): `boats.engine_battery` / `engine_threshold` (both NULL = off), `PUT/DELETE /boats/{id}/engine` (owner), `GET /boats/{id}/batteries` (ids + newest voltage from the last 300 records). `engineSteps` (SQL): each step between two good visible fixes counts as motored when the record ending it has `electrical.batteries.<id>.voltage` avg > threshold (no value = neither). Track DTOs carry `engine {motorSeconds, motorDistance, sailSeconds, sailDistance}` (LATERAL in `trackSelect`; null when off or no values), track detail `motoring` (MultiLineString of the motored steps). Nothing stored: changing the setting applies at once. Share pages show `engine` and the shared track page `motoring` too (owner's decision: how much was sailed is fine for visitors, battery values never). Share pages: `EngineSplit` on the shared track page and a single shared track, `SailedShare` in a trip's track rows (also on the owner's TripPage). Web: `settings/EngineCard.tsx` (Signal K boats, owner: battery select with current voltage + threshold), `tracks/EngineSplit.tsx` (`EngineSplit` bar + legend in the track summary, `SailedShare` "85 % sailed" on cards, by distance), `BoatMap motoring` (layer `motoring-line`, dashed `MAP_COLORS.motoring`, CSS `--motoring`). Totals: `engineJoin(t)` (LATERAL sums per track) + `engineDto`, reused by trips (`TripSummary.engine`, summed over the trip's tracks in SQL), statistics (`totals.engine`, `sumEngine` in summarise) and shared trips (`sumEngine` over the view's tracks); null when no track has a split. Web: `EngineSplit` on TripPage, a shared trip and in the Statistics totals card, `SailedShare` on trip cards. ~0.7 s more for all-years statistics / the trip list at 94k records (spheroid distances). Polar diagram: see `stats/polar.ts` |
| `server/src/stats/stats.ts` | `getStats` (`GET /boats/{id}/stats?tz=&year=`, crew too): one query over the year's tracks (local year/month by start, every local calendar day a track touches via `generate_series`, TWS max avg / max gust LATERAL over visible records, simplified geometry 0.0005° a year / 0.002° all years), then `summarise` (pure): totals, records (top speed = `max_sog`, strongest wind, gust, longest sail by distance (its time shown with it), each with a `StatsTrack`), countries (start/end place country codes, tracks per country), places (by name + country, else by position rounded to 0.01°; pin at the average position), periods (months with tracks, or years for all years), lines (MultiLineString). Nothing stored |
| `server/src/api/queries.ts` (received) | "What the boat sends" (owner's wish): `listReceived` = every path with a value in the boat's newest `RECEIVED_RECORDS` (300) plugin records (imports and hidden ranges left out): records with it, last seen, newest value as stored; null-only paths left out. `GET /boats/{id}/received` (owner and crew). Web: `settings/ReceivedCard.tsx` (Signal K boats; groups position and speed / wind / depth / heel and pitch / batteries / other paths; newest value in the user's units, "in N % of the records" below 90 %, for missing values a hint what it takes (`GROUPS` with `hint` or a function of what else arrives: apparent wind there but no true wind = plugin older than 0.3.0)) |
| `server/src/stats/polar.ts` | Polar diagram (owner's decisions: Statistics page only, its own tab; always all data, never per year; only with engine detection, else `engineDetection: false` and no curves): `GET /boats/{id}/stats/polar` (loaded when the tab opens; `first`/`last` = period of the intervals used). Records within the year's tracks that are sailed (engine battery value present and ≤ threshold), not hidden, `samples ≥ 0.8 × interval`, with TWS avg + TWA (`angleTrueWater`) mean; `buildPolar` (pure): STW (or SOG when < 80 % of moving records have STW), TWA spread ≤ `STEADY_SPREAD` 0.03, ≥ 3 kn wind, ≥ 1 kn speed; TWS bins `TWS_BINS` (nearest centre, 3–27.5 kn), TWA 5° folded; 90th percentile, `MIN_N` 3; best VMG beat/run per curve. Web: `stats/PolarChart.tsx` (own SVG half circle, 0° at the top, curves one hue `--series-1` → `--text` by wind (`curveColor`), lines break across gaps > 20° (`runsOf`), VMG dots, wind speed written at a line end (`placeLabels`, skipping taken spots), hover tooltip, legend buttons highlight a curve, `PolarTable` in a details), `stats/polarFile.ts` (`polarFile`: `TWA\TWS` grid, knots / degrees always, `.pol` tab- / `.csv` semicolon-separated, CRLF, gaps empty; `polarFileName`; `downloadText`, made in the browser) behind `PolarDownload` buttons, `PolarView` in StatsPage: `Tabs` Overview (year select shown only there) / Polar diagram, `?view=polar` (note + Settings link without engine detection). Simulator: route legs from `Itinerary.sail` have `polar: true` (speed from `polarSpeed` in instruments.ts; motors below `LIGHT_WIND` 2.1 m/s or closer than `MOTOR_TWA` 30°) |
| `server/src/docs/routes.ts` | `/api/docs`: Swagger UI from `swagger-ui-dist` (served locally, whitelisted files, strict CSP, validator off), both specs as JSON with `servers` = this server. **Development only** (owner's decision): `swagger-ui-dist` is a dev dependency (not in the image, so neither is its Scarf install telemetry), `config.apiDocs` = `NODE_ENV !== 'production'`, loaded with a dynamic import in app.ts |
| `server/src/trips/trips.ts` | Trips: CRUD, state (planned/current/past), summary, simplified MultiLineString; members = tracks with `start_ts >= trip.start AND end_ts <= trip.end` |
| `server/src/shares/shares.ts` | Share links (token 128 bit, stored plain), `resolveShare` (unknown/expired → undefined), `sharedView` (privacy rules below) |
| `server/src/api/shared-routes.ts` | Public `GET /api/v1/shared/{token}` and `/events` (409 when not live), rate-limited per IP |
| `server/src/api/sse.ts` | `streamFeed`: one SSE implementation for dashboard and shared pages |
| `server/src/export/` | `data.ts` (`loadExport`: tracks by ids or trip + visible snapshots), `formats.ts` (GPX 1.1 + Garmin TrackPointExtension v2 with SOG avg / COG mean, CSV RFC 4180 with `interval_seconds`, `samples` and `<path>.avg/.min/.max/.n` / `.mean/.spread/.n` columns, TXT logbook in nautical units and a tz with averages and gusts (`G` = TWS max), Tellwind JSON `tellwind-export` **v2** (records as stored), file names) |
| `server/src/import/` | `parse.ts` (format detection; GPX, KML/KMZ with times, GeoJSON/OwnTracks-like JSON, CSV by column names, Tellwind JSON v2), `prepare.ts` (range, validity, glitches left out, spacing = median gap between points; thinning `minInterval` (unset: 10 s for files denser than 10 s, else every point; 0 = every point); one record per point at its own time covering the stretch from the previous point: SOG `{avg=min=max}` and COG `{mean, spread 0}` from the two positions, `intervalSeconds` = `samples` = seconds between them; speed across gaps up to max(15 min, 3 × spacing), first point / after longer gaps position only (`intervalSeconds` 1, `samples` 0); preview reports `spacing` and warns above 30 min spacing (tracks split); Tellwind exports kept as they are), `imports.ts` (preview, run as one transaction + own ingest batch, list, undo = delete its records + rebuild) |
| `server/src/api/import-routes.ts` | Import endpoints; encapsulated raw-body parser, `IMPORT_MAX_BYTES` |
| `server/src/live/hub.ts` | `LiveHub`: SSE subscribers per boat, each with a `Feed` (dashboard or share link; same key = one load); `notify(boatId)` (debounced) reloads and sends changed sections; a feed loading `undefined` ends its streams; `notifyAll()` every 30 s (offline, trip over, link expired) |
| `server/src/tracks/outliers.ts` | GPS glitches: `classifyOutliers` (pure), `classifyPositions` (DB, in the storing transaction), `checkAllPositions` (once per MAX_SPEED_KN at start, marker in `maintenance`) |
| `server/src/tracks/edit.ts` | `deleteTrack` (→ hidden range), `mergeTracks` (consecutive only, keeps first id, locked), `updatePlaces` (edited flag; null = automatic again), `trimTrack` (owner's decision: the cut-off parts are hidden, not deleted: hidden ranges [old start, new start) / (new end, old end]; keeps id, locked; ≥ 2 positions left), `splitTrack` (first part ends at the last position ≤ `at`, keeps id + share links, its end place reset; second starts at the next position, keeps the end place; both locked; ≥ 2 positions each). Both only for finished tracks (owner's decision): under way → 409. Routes `POST …/tracks/{id}/trim` `{start?, end?}`, `…/split` `{at}` (crew too) |
| `server/src/tracks/lock.ts` | `withTrackLock`: transaction + per-boat advisory lock shared by worker rebuilds and user edits |
| `server/src/sim/` | Simulator: `voyage.ts` (generator shared with tests: stay/sail/route/gap legs), `instruments.ts` (all plugin values, consistent and seeded), `scenarios.ts` (harbours, routes, scenarios; harbours and routes lie on the water, found by a shortest path over OpenFreeMap's water areas and checked every 50 m at zoom 14, only the Holtenau lock gates excepted: keep new routes on the water too, screenshots show them; `scripts/sim-routes/`: `build.mjs` + `plan.json` find them, `check.mjs` = `npm run check:sim-routes`), `client.ts` (plugin-like gzip uploads), `cli.ts` (`npm run simulate`; Demo Boat `…de00`, key label `simulator`, `--reset` deletes the boat's data but keeps the boat row, so its id and open dashboards stay valid; refuses boats with non-simulator keys; past scenarios get simulated weather written directly via `backfillWeather` in weather/observe.ts, since the server only records weather for fresh data) |
| `server/src/sim/` (engine) | Engine in the simulator: `Leg.motor` (`true` = whole leg, `{start, end}` = minutes out of / into the harbour); `Itinerary.sail` motors 15 min at both ends, the Kiel Canal routes all the way (`MOTOR_ROUTES`); with instruments also below `LIGHT_WIND` (2.1 m/s) and, on polar legs, closer than `MOTOR_TWA` (30°) to the wind. `instrumentValues`: under engine no heel, starter battery ≈ 14.1 V with current, else ≈ 12.75 V plus a surface charge decaying over ~15 min after stopping (`sinceMotor`). `simulate` switches engine detection on for the Demo Boat (starter, 13.3 V) while none is set |
| `server/src/sim/fake-weather.ts` | `SIMULATED_WEATHER=true` (dev only; `loadConfig` refuses it with `NODE_ENV=production`; a real OWM key wins): `SimulatedWeather` (OWM-shaped, smooth in time/place, deterministic, description "(simulated)", raw `simulated: true` → API `WeatherObservation.simulated`) and `SimulatedGeocoder` (nearest simulator harbour ≤ 8 km) plug into the worker in main.ts |
| `server/src/sim/signalk-demo.ts`, `demo/signalk/entrypoint.sh` | `demo:up`: Signal K (`signalk/signalk-server`, profile `demo` in docker-compose.dev.yml, `--sample-n2k-data`) with the plugin installed into its volume; script reads the self id, creates a key (label `signalk-demo`), writes `plugin-config-data/signalk-tellwind.json`, restarts |
| `server/src/worker.ts` | `BackgroundWorker`: tracks for batches with `tracks_processed_at IS NULL`, then weather, then geocoding; kicked after each ingest + every 60 s; external steps back off 5 min after a failure |
| `server/src/app.ts` | `buildApp({config, pool})`: Fastify instance, routes; `/healthz`, `/readyz`; `onSend` gzips JSON answers ≥ 1 KB when accepted (string/Buffer payloads only, so SSE streams and files stay untouched) |
| `server/src/migrate.ts` | Applies `server/migrations/NNNN_name.sql` in order, one transaction each, advisory lock |
| `server/src/main.ts` | Entry: migrate, listen, graceful shutdown |
| `server/src/version.ts` | `VERSION` from server/package.json (in the image too). Only in the session answer (`Session.version`, logged-in users), never in public answers (owner's decision; a test checks healthz/readyz). Clients: migration 0017 `api_keys.client` = the User-Agent of the last upload (`noteClient` / `cleanClient` in keys.ts: printable, ≤ 200, written only on change; ingest after storing, phones per request) → `ApiKey.client`, `Phone.client`. Web: `components/Version.tsx` (`VersionLink` "Tellwind X" → GitHub release notes, end of the account menu and of Settings; `knownClient` names Tellwind Logger / Traccar Client / OwnTracks with version, unknown phone clients fall back to the app's name, the API key card shows the raw value). No update check (owner's decision: no outside calls) |
| `server/test/helpers/db.ts` | `testPool()`: creates + migrates the test database; `resetData()` |
| `server/test/helpers/spec.ts` | `expectSpecResponse()`: status declared in the spec, body/headers match it |
| `server/test/helpers/api.ts` | `call()` (validates against api.yaml), `login()`, `EventStream` (SSE client) |
| `server/test/helpers/voyage.ts` | Re-exports the generator from `src/sim/voyage.ts`; `toPoints()` |
| `server/src/web/routes.ts` | Serves `web/dist` (in memory, gzip, ETag; `/assets/*` immutable, rest `no-cache`); paths without extension → `index.html`, missing files → 404, `/api/*` never; `APP_CSP` + `Referrer-Policy: same-origin` on pages. `buildApp({webDir})`, default `web/dist`; test helper passes `false` |
| `scripts/gen-api-types.mjs` | Generates `web/src/api/schema.gen.ts`: a type per schema (`Error` → `ErrorBody`), `Operations` (params/query/body/response by operationId) and the runtime `operations` table; `--check` |
| `web/src/api/client.ts` | `api(operationId, {params, query, body})` typed from the contract, `ApiError` (status, code), `urlFor` for links/downloads/event streams |
| `web/src/app/` | `routes.tsx` (URLs: `/login`, `/share/:token` and `/invite/:token` public, `/settings`, `/shares`, `/boats/:boatId/{,tracks,trips,imports,crew}`; `/` → last-used boat; `RequireBoat`: a user without a boat is sent to `/settings`, nothing else opens), `session.ts` (query client: any 401 → session `null` → login with `?next=`), `boats.ts` (`isOwner`: the owner's things are hidden for crew) |
| `web/src/i18n/` | All texts (`en.ts`, `{name}` placeholders, `_one`/`_other` plurals via `tn`); new language = file with the same keys |
| `web/src/format/` | `units.ts`: the only SI → display conversion, in the user's units (`applyUnits`: module state set while rendering, from the session in `RequireSession` (routes.tsx) and `UnitsCard`, on share pages from the visitor's choice in `useSharedView` (`shares/shareUnits.ts`: preset in localStorage `tellwind.shareUnits`, nautical until chosen; `ShareUnitsMenu` in the share top bar, the three sets, no custom); speed kn/km/h/mph, wind separately kn/m/s/km/h (`windSpeed` quantity: TWS, AWS, gusts, weather wind, charts' wind), distance nm/km/mi, depth m/ft/fm, °C/°F, hPa/inHg; `UNIT_PRESETS` nautical (default) / nauticalImperial / metric, else custom; `toDisplay` + `currentUnitsKey` for charts; ° , %, V, A fixed), numbers in the browser locale; `time.ts`: dates in the browser time zone |
| `web/src/settings/` | `UnitsCard` (preset select + Custom with six selects, saved at once via `setUnits`, example line), `AccountCard` (username; "Change password" opens a dialog: current / new / repeat, `MIN_PASSWORD` from session.ts; the result is shown in the card), `SettingsPage` (no boat: "Set up your boat" form; else the boat chosen in the header (owner's decision: one own boat; crew may be aboard others) in `Tabs` (`page-tabs`, `?tab=`): Boat / Instruments (Signal K boats: `ReceivedCard`, `EngineCard` for the owner) / Account (`UnitsCard`, `AccountCard`, version); Boat tab: name (saved explicitly), last online, Signal K id or "not linked yet", *Records with* (`SourceRow`); source phone: Phones card instead of the API key card (crew get it too); API key card: prefix/created/last used, Generate (confirm `Dialog` when replacing), new token shown once with Copy and plugin steps incl. `window.location.origin`), `queries.ts` |
| `web/src/components/AppShell.tsx` | Header (boat switcher, light/dark switch, account menu on the user name: Settings, Shared links, Crew and Imports (current boat, owner only; rarely needed, so not in the section nav, owner's decision), Log out; section nav = Dashboard, Tracks, Trips), section nav: top bar ≥ 720 px, bottom tab bar on phones; boat icon with an online dot (green = last upload < 30 min, grey = offline; from `listBoats`' `status`, polled every 60 s and updated at once from the dashboard stream in useLiveDashboard); 721–1100 px compact (brand, user name, "Log out" as icons; ≤ 860 px nav links without icons) |
| `web/src/charts/` | `TimeChart` (uPlot canvas: 2px lines, AWS as area wash, y from 0 in round kn steps, hairline grid, shared crosshair via `syncKey`, theme colours from CSS vars, rebuilt on theme change), `series.ts` (`toChartData`: knots, line breaks at pauses > max(15 min, 3 buckets); `rangeWindow`: track / 6 h / 24 h) |
| `web/src/dashboard/HistoryCharts.tsx` | Speed (SOG `--series-1`, STW `--series-2`) and wind (TWS `--series-1`, AWS `--series-2` area) from `getSeries` (max 300 points); legend shows values at the crosshair, else the newest; series without values left out. Colours: dataviz reference slots blue/green, validated light and dark on the app's surfaces |
| `web/src/components/WeatherIcon.tsx` | Own SVG icons for OpenWeatherMap icon codes (9 conditions × day/night; fallback by condition id); never loaded from openweathermap.org (privacy on share pages, offline); colours `--wi-*`, cloud fill = background of the spot (`--wi-cloud-fill`) |
| `web/src/app/connection.ts`, `components/ConnectionBanner.tsx` | Connection state `ok` / `offline` (browser events) / `unreachable` (reported by `api()` on every request: network error or 5xx; any answer < 500 = reachable again); the banner under the top bar (AppShell, ShareShell) says so, keeps the page, retries active queries every 20 s and on "Try again". Pages use `showError(query)` (misc.tsx): error page only without data or on 404, so a failed reload keeps what was loaded; `errorText` words network / 5xx errors |
| `web/src/app/title.ts` | `usePageTitle(...parts)`: every page sets the tab title "page · boat · Tellwind" (track: its route, trip: its title, share pages: title · boat) |
| `web/public/manifest.webmanifest`, icons | Installable (standalone, `id`/`start_url` `/`); `favicon.svg` + PNGs `icon-192/512`, `icon-maskable-512`, `apple-touch-icon` rendered from `favicon.svg` / `web/icons/maskable.svg` by `web/scripts/render-icons.mjs` (committed; rerun after changing the SVGs); iOS meta tags in `index.html`. No service worker |
| `web/src/app/theme.ts` | Light/dark: device setting until the user toggles (`ThemeToggle`, also on the login page), choice in localStorage `tellwind.theme`; sets `<html data-theme>`, `color-scheme`, theme-color meta; CSS keys on `[data-theme]` (device media query only as fallback before JS); `useColorScheme` for the map |
| `web/src/live/useLiveDashboard.ts` | Dashboard query + `EventSource` on `/events` (`applyDashboardEvent`: `dashboard` replaces, sections replace their part); refused stream → session re-checked, retry 2 s … 60 s; `LiveState`; `useNow` |
| `web/src/map/` | `BoatMap` (MapLibre: track line, start/end pins, boat marker rotated by heading/COG, modes `nextFollowMode`: fit (start, "Show all") / follow (zoom gestures or "Follow boat": boat centred, zoom around centre) / free (drag); remounted per boat; style switch reloads the base map, our layers re-added; tile errors swallowed), `mapStyle.ts` (styles nautical = OpenFreeMap positron + OpenSeaMap seamarks, standard = liberty without seamarks; both maps always light, also in dark mode (owner's decision), so `MAP_COLORS` has light-map colours only; `BoatMap defaultStyle`: nautical in the app, standard planned for share pages; user choice in localStorage `tellwind.mapStyle` via `mapPreference.ts`, "Map" menu bottom right; `MAP_HOSTS` = server `MAP_HOSTS`, a test compares them); worker via `setWorkerUrl(…?url)` |
| `web/src/dashboard/` | `DashboardPage` (Instruments labels as short names STW, COG, AVG, GUST, TWA, HEEL, SOG, HDG with the full name as tooltip and for screen readers; header + status + "Reconnecting…" badge only while the live connection is lost, map; panel = fixed part (offline note, conditions row, track summary) + `Tabs` Instruments (SOG / `WindDial` / heading + a fixed set of tiles (STW, COG, average speed, gusts, TWA, heel; "—" without a value, so sailing and moored look the same) + `Batteries`: one row per `electrical.batteries.<id>` found (`batteries()` in values.ts; house, starter first), SoC meter (low < 30 %, critical < 15 %, flagged in words), V, A with charging/discharging) · History · Weather (always; "Weather not available" without weather), tab remembered in localStorage `tellwind.dashboardTab`; on desktop only the tab panel scrolls; empty state), `values.ts` (Signal K paths) |
| `web/src/tracks/TrackEditPage.tsx` | `/boats/:id/tracks/:trackId/edit` (scissors icon "Trim or split" in the track page's action bar, finished tracks only like Replay; opened for a track under way it says so): `Tabs` Trim (sliders Start / End over the track's positions from `getTrackRecords` via `prepareReplay`, never crossing) / Split (one slider, two positions at least on each side); `BoatMap` with `ghost` = whole route (dashed) and the kept part / first part solid; summary (times, distance, duration) of what is kept / hidden or of both parts; save → back to the track |
| `web/src/replay/` | `ReplayPage` (`/boats/:id/tracks/:trackId/replay`, ▷ icon in the track page's action bar for finished tracks): `BoatMap` with `ghost` = the whole route (dashed) and `track` = sailed so far, `instant` (follow without animation, fit only on `fitKey` change); player (play/pause, `range` timeline, speed `SPEEDS` 10×–3000×, default ≈ 1 min per track via `defaultSpeed`), then `ConditionsRow` / `Instruments` / `Tiles` / `Batteries` fed with `LiveValues` of that moment; clock redraws ≈ 30/s. `replay.ts` (pure): `prepareReplay` (fixes = each snapshot's own position, glitches skipped, cumulative distance), `frameAt` (snapshot as `latest`, position interpolated between fixes, line so far, distance, average, weather up to then). Data: `GET /boats/{id}/tracks/{trackId}/records` (`getTrackRecords` in api/queries.ts: every snapshot as `Latest`, `position` = newest good fix so far, hidden ranges left out). `video.ts` + `VideoDialog`: "Download video" in the player → length (15 s – 3 min or 5–600 s) → `makeVideo`: a hidden MapLibre map 1280 × 720 at pixelRatio 1.5 fitted to the whole track, drawn once (the camera stands still), then per frame on a 1920 × 1080 canvas: that picture, ghost (dashed), sailed line, pins, boat, caption (route, boat, date, time, SOG, true wind), Tellwind + map credits; ghost and caption are checkboxes (`VideoOptions.ghost` / `caption`, without caption less top padding); `frameTimes` (30 fps, 1 s still at the start, 2 s at the end, from 8 s on); encoded in the browser with `mediabunny` (WebCodecs: H.264/MP4, else VP9/WebM), faster than real time, cancellable. 16:9 only. Parked (owner's decision, no further video features for now): camera following the boat as an option, the side panel in the video |
| `web/src/tracks/` | `TracksPage` (search field above the months: `searchTracks` (`GET …/tracks/search?q=`, 2–100 chars, start/end place name or region ILIKE with `%`/`_` escaped, newest first, max 200; `searchTracks` in api/queries.ts) after 300 ms, `?q=` in the URL (back from a track keeps it), results as one list instead of the months, Escape clears; Year / Month selects next to it (`?year=&month=`, only years and months with tracks, from `listTrackMonths`, no server call; they narrow the months and the search results by local start month); a line under the fields while something is set ("Only “laboe”, November 2026" + "Show all", which clears search and filter; the fields keep their size); cards show `CountryFlags` (stats/flags.tsx, shared with trip cards) of start then end, so their route has names without country codes. Country display everywhere (owner's decision): routes and titles without codes (`trackRoute`, `shortEndName` in dashboard/values.ts, also tab titles, video caption, share pages); cards and trip track lists (TripPage, SharePage) add `CountryFlags` of start then end (`trackCountries`); a single start or end (track page places, dashboard, shared track page) = flag + name (`FlaggedName` in stats/flags.tsx, country named for screen readers), the track page also writes the country out; months from `listTrackMonths` in the browser tz; a card of a track still under way links to the live dashboard, finished ones to their track; a month's tracks load when it scrolls into view; select mode → merge (409 = not consecutive, explained) / export several), `TrackPage` (BoatMap without boat, title = route without country codes (`trackRoute`), summary, `Places`: flag, name, country name and time (the position only instead of a missing name); pencil opens the edit form; for a corrected name the form also offers "Back to automatic" (the server kicks the worker; the page shows "Looking up the place…" and re-checks), tabs History (`SpeedWindCharts` over the track) / Weather (list, or "Weather not available"; choice in localStorage `tellwind.trackTab`), `ExportMenu` and delete via `Dialog` in an action bar fixed to the bottom (≤ 440 px: Share and Export as icons, `.button-label` hidden, so it stays one row), outside the scrolling details (desktop: bottom of the panel; narrower: of the window, above the phone tab bar)), `TrackThumb` / `MapThumb` (card picture for any `Lines` (LineString | MultiLineString, `map/geometry.ts`): map thumbnail of a finished track, a live MapLibre map (`LiveTrackMap`, same look, line follows the list's refetches) for the one unended track, `TrackOutline` (SVG, no tiles) until drawn or without WebGL), `thumbnails.ts` (one hidden MapLibre map, style standard without symbol layers, line only, draws queued 128×88 pictures of cards near the screen; IndexedDB `tellwind-thumbnails` by track id with a signature = version + style + size + hash of the list geometry, so changed tracks are redrawn; bump `VERSION` when the look changes), credits line under the list, `queries.ts` (keys `['tracks', boatId, …]`; `invalidateTracks` also refreshes dashboard + series; lists/tracks with an unended track refetch every 30 s) |
| `web/src/shares/` | `ShareButton` (action bar of trip and track pages; always "Share", accent outline while a working link exists) + `SharedBadge` (next to the dates); a track inside a shared trip (`sharedTripsWith` in trips/queries.ts, client-side by time) gets one "In shared trip" badge linking to it ("In N shared trips" → trip list when trips overlap, which is allowed) and a note in its share dialog (`alsoIn`); its own link stays possible → `ShareDialog` (one link per trip/track (owner's decision): without one an `ExpiryForm` + "Create link"; with one: Copy, the expiry in words, buttons Change expiry (`updateShare`, same URL; "Make it work again" when expired) and Delete link (outlined; confirmed in a red box with Cancel / solid Delete link); checkbox "Visitors can open each track" (trip) / "… see the charts and weather" (track) when creating, and in the link's row (saves at once); choices until deleted / end of trip (trips whose end is ahead) / 1 day / 1 week / 30 days / chosen time; two links only after merging two shared tracks, both listed), `queries.ts` (create/delete refresh trips + tracks), `useSharedView` (public view: `getShared` once, `sharedEvents` SSE only while `live`; `applySharedEvent`; `end` stops; refused stream → reload view) |
| `web/src/imports/` | `ImportsPage` (`/boats/:id/imports`, from the account menu, the Tracks page's "Import" and its empty state: drop zone / file picker → `Preview`: `previewImport` with the `File` as body, re-run on every change (`keepPreviousData`, dimmed while updating): map (MultiLineString of the preview tracks), points / tracks / distance, "Time on board" from/to (`datetime-local`, empty = the file's span from the first preview; a typed end covers its whole minute), track list with "Only this one" (range = that track), notes worded from `ImportPreview.notes` (codes + numbers; the server's `warnings` stay English for the CLI), Details (counts, thinning select → `minInterval`); "Import N points" → `importFile`, success banner with link to the tracks; "Earlier imports" with Undo (confirm `Dialog`) → `deleteImport`), `queries.ts` (after import/undo: imports list + `invalidateTracks` now and again after 4 s, since the worker rebuilds tracks in the background). Lists load with `ListSkeleton` (misc.tsx; Tracks, Trips, Shared links) |
| `web/src/shares/SharesPage.tsx` | `/shares` ("Shared links" in the account menu): every link of the user's boats (grouped by boat when several) from `listShares` (`subject`: trip title or track places, times; working links first, expired at the end), no URL shown; per row the kind icon, linked title, dates, expiry, track setting, and icon buttons Copy / Edit (opens the same `ShareDialog` as trip and track pages, with `subject` named) / Delete (confirm dialog) |
| `web/src/stats/` | `StatsPage` (`/boats/:id/stats`, section nav "Statistics"; `?year=YYYY` / `?year=all`, none = current year; years select = current year + years with tracks; totals, `PlacesCard` with `StatsMap` (MapLibre, a focusable pin button per place sized by tracks, popup "N tracks started or ended here", lines toggle: on for a year, off for all years, style menu `StyleMenu` from BoatMap), `RecordsCard` (links to the tracks with router state `BackState`, so the track page's back link is "‹ Statistics" to the same year), `CountriesCard` (`Flag` + `Intl.DisplayNames` name), `PeriodsCard`: `DistanceChart` (own SVG at the measured width, one series `--series-1`, rounded bar tops, hover tooltip kept inside the chart, all 12 months / every year incl. empty ones) + table (rows with tracks, total)), `flags.tsx` (`import.meta.glob` over `flag-icons/flags/4x3` with `?url&no-inline`: one file per flag, only shown ones load), `queries.ts` (key `['stats', boatId, year, tz]`, refreshed by `invalidateTracks`) |
| `web/src/crew/` | `CrewPage` (`/boats/:id/crew`, "Crew" in the account menu for the owner (owner's decision), crew gets "only the owner"): `CrewCard` "Members" (joined / last online, Deactivate / Reactivate / Delete for accounts of this boat alone, else Remove from boat (confirm `Dialog`)), open invites with Withdraw, "Invite someone" dialog: note → link shown once with Copy; `queries.ts` |
| `web/src/pages/InvitePage.tsx` | Public `/invite/:token`: `getInvite` (boat, owner, expiry, who is logged in here); new account form (username, password, repeat; "Join <boat>") → logged in, to the boat; logged in: "Join as <name>" or "Use another account" (logs out); "Already have an account? Log in" (`?next=` back here); gone → "This invite does not work" |
| `web/src/pages/SharedTrackPage.tsx` | Public `/share/:token/tracks/:trackId` (only when the link's `trackDetails` is on): back link to the trip, map (standard), stats, wind, start/end with times, `TrackTabs` (exported from TrackPage) with `SpeedWindCharts source={{token, trackId}}` (`getSharedSeries`) and the weather list; uses `useSharedView(token, {stream: false})` for titles |
| `web/src/pages/SharePage.tsx` | Public `/share/:token` (no session calls; `ShareShell`, `ShareError`, `trackRoute` exported): own top bar (brand, theme), finished tracks link to their shared page when `trackDetails`, a shared single track gets `TrackTabs` then; map with all tracks + current one (`defaultStyle="standard"`), boat marker only while live; live: status, `ConditionsRow` / `Instruments` / `Tiles` (exported from DashboardPage with `LiveValues`), newest weather; summary, description, tracks (newest first, `TripTracks`); a trip while live with values gets tabs Instruments (first, not remembered) / Weather / Tracks under the conditions and trip numbers (`LiveTripTabs`), otherwise no tabs (owner's decision); 404 → "This link does not work" |
| `web/src/components/Dialog.tsx` | Modal on native `<dialog>` (focus trap, Escape, backdrop click; focus returns to the opener, since closing unmounts it; `className` e.g. `dialog-wide` for forms) |
| `web/src/trips/` | `TripsPage` (sections Now / Planned (soonest first) / Past, cards reuse `.track-card` with `MapThumb` cache key `trip-<id>` (live map for the current trip, flag icon without tracks), country flags (`Trip.countries`: where its tracks started or ended, in the order first reached; `CountryFlags` from stats/flags.tsx, at the end of the title line, at most 5, names for screen readers), `tripRoute` ("A → B", "Round trip from A")), `TripPage` (BoatMap with a MultiLineString of the tracks' full geometry, pins first start / last end, stats, description (pre-wrap), tracks newest first, linked (unended → dashboard; router state `BackState` makes the track page's back link "‹ <trip title>" to the trip (the dashboard's "Track details" likewise: "‹ Dashboard"), else "‹ Tracks"), pencil next to the title = Edit, action bar Share / Export (`ExportMenu tripId`) / Delete (icon only, as on the track page)), `TripForm` (dialog; `datetime-local` in the browser tz via `toLocalInput`/`fromLocalInput`; new = today 00:00 … day 7 23:59), `queries.ts` (keys `['trips', boatId, …]`; current trips refetch every 30 s; `invalidateTracks` also refreshes trips) |
| `web/e2e/` | `a11y.spec.ts` (axe, WCAG 2.1 A/AA incl. contrast, on every page + dialogs + the public share page, light and dark, desktop only; keyboard-only walkthrough: skip link, menu, cards, dialog focus stays in and returns to its button), `imports.spec.ts` (anonymized Traccar sample: preview, one track, import, undo), `prepare.mjs` (creates/migrates/empties `tellwind_e2e`, user + boat from `data.ts`), `app.spec.ts`, `dashboard.spec.ts` (own boat + key per run via CLI, uploads through ingest, live update); `map-stub.ts` answers the map hosts locally; Playwright starts the real server (`webServer`) on :3100 |
| `server/test/helpers/server.ts` | Real HTTP server on a random port; `postIngest()` (gzip by default) checks every response against the spec |

## Deployment (README.md has the user-facing guide)
- `docker-compose.yml` pulls the published images; `docker-compose.build.yml` builds the app from source.
- `Dockerfile` (repo root context): multi-stage, node:24-alpine, runs `server/dist/main.js` as user
  `node`, HEALTHCHECK on `/healthz`. Image needs `contract/` (validation) and `server/migrations/`.
- `docker-compose.yml`: production stack (project `tellwind`): `db` (not published) + `app`
  (published on `${TELLWIND_BIND:-127.0.0.1}:${TELLWIND_PORT:-3000}`), migrations on start.
  `POSTGRES_PASSWORD` required in `.env` (URL-safe, it goes into `DATABASE_URL`).
- `docker-compose.traefik.yml`: override with Traefik labels (`TELLWIND_DOMAIN`, `TRAEFIK_NETWORK`,
  `TRAEFIK_ENTRYPOINT`, `TRAEFIK_CERTRESOLVER`), removes the published port, sets `TRUST_PROXY`.
- CLI in production: `docker compose exec app node server/dist/cli.js …`.
- `/healthz` and `/readyz` are not request-logged.
- README.md is user-facing (features, self-hosting, operations); keep it in sync when behaviour,
  configuration or commands change. When the web app's look changes noticeably, refresh the
  screenshots (`npm run build && npm run screenshots`, script `web/screenshots/take.ts`) and check them
  before committing: simulator data only, never real positions. The plugin's Appstore entry links
  `dashboard-desktop-light.png`, `share-phone-light.png` and `trip-desktop-light.png` on main by name: keep
  those names (or update the plugin's `package.json`). CONTEXT.md is the owner's private notes: never commit it.

## Database
- `boats` (`signalk_id` unique, NULL until the first upload for boats set up in the web app; `user_id` owner, NULL =
  nobody's, ON DELETE SET NULL; migration 0011 gave existing boats to the only user; `source` signalk | phone, migration 0015; `engine_battery` + `engine_threshold` for engine detection, migration 0016), `api_keys` (`token_hash`, `prefix`, `revoked_at`, `last_used_at`;
  `kind` signalk | phone, phones with `user_id`, `app`, `last_fix`; `boat clear` resets `last_fix`),
  `ingest_batches` (every accepted request: `sent_at` vs `received_at` = clock skew, counts),
  `records` (PK `(boat_id, ts)`, `ts` = **end** of the interval, `schema_version` = 2 (CHECK),
  `interval_seconds`, `samples`, `data` jsonb = `values` verbatim, extracted `position geography(Point)`
  (the fix at the interval's end), `sog` = SOG **avg**, `sog_max` = SOG max, `batch_id`). Migration 0010
  wiped all v1 data (owner's decision). Readers of `data` use `src/records.ts` (`central` = avg/mean,
  `avgOf`, `maxOf`, `meanOf`, `positionOf`); never assume numbers.
- Track DTOs (`trackSelect`/`trackDto` in api/queries.ts) carry `trueWind {min, max}` (TWS m/s over the
  track's visible snapshots, LATERAL over `records`), null without wind data.
- `tracks`: derived, inclusive `[start_ts, end_ts]`, never overlapping per boat (deferred exclusion
  constraint), `geom` LineString, `distance_m` (PostGIS spheroid), `ended` (an unended track is
  also finished once `end_ts < now - 30 min`), `start_place`/`end_place` `{name, state?, country}`
  with `*_place_key` (rounded coords looked up), `locked` (user-edited: detection keeps its range,
  only refreshes stats; merge/delete in phase 5 will set it).
- `hidden_ranges` + SQL function `is_hidden(boat_id, ts)`: time ranges hidden everywhere (a deleted
  track's range; late data inside stays hidden). **Every read of `records` or `weather_observations`
  must filter `NOT is_hidden(...)`**; track detection loads hidden points as protected (they split
  tracks and never join one). Records stay stored (undo possible later).
- `records.position_outlier`: GPS glitch (jump > MAX_SPEED_KN + 200 m that a later fix contradicts: reachable
  from the last good fix but not from the jump; within 5 fixes). Newest fixes: impossible jumps are marked until
  later fixes decide. **Every reader of positions must filter `NOT position_outlier`** (tracks, status, latest
  position, weather); getLatest nulls an outlier's `navigation.position`; GPX/TXT skip, CSV/JSON mark. Checked
  in `storeBatch` and `runImport` (same transaction) over the new range plus the 5 fixes before it.
- `tracks.start_place_edited` / `end_place_edited`: user-set names; geocoding skips them.
- `trips` (required start/end, end > start), `share_links` (trip_id XOR track_id, `expires_at` NULL =
  never; `track_details` (default true, migration 0012): visitors may open each track, i.e. public
  `GET /shared/{token}/tracks/{id}` (+ `/records`, exactly the track's time, no `electrical.*`) for tracks
  the shared view shows (`sharedTrack` in shares.ts), else 404; one link per trip/track: `createShare` locks the target row and answers 409 when one exists,
  `PATCH /shares/{id}` changes the expiry; not a unique index, since merges may move two links onto one track). Track share links move to the replacing track on merges and automatic rebuilds.
- Sizes (checked with 5 seasons: 255 tracks, 60 trips, 94k records): tracks load per month, other lists stay small, so
  no paging. `getTrip` has **no weather** (a season trip had 5,000 observations = 2.3 MB, unused); a shared trip's
  `weather` is only the newest observation in its window (`latestWeatherIn`), a shared track's the whole list.
- Shared views: only the window (trip [start, end] / the track), no `electrical.*` values (the sailed/motored split derived from them is shown), live data
  (status, latest) only while live, latest/position only if inside the window; finished tracks are
  sent once (simplified for trips), only the current track/latest/status/weather change while live.
  Share tokens are masked in request logs (`maskShareTokens` in app.ts).
- `geocode_cache`: by `round(lat,2),round(lon,2)`; `result` NULL = nothing found.
- `weather_observations`: one per (boat, `record_ts` = snapshot it was fetched for), `observed_at`
  (OWM `dt`), `position`, extracted columns in Signal K units (K, Pa, ratio, m/s, rad, m; rain/snow
  mm per hour), raw response in `data`. Linked to tracks by time only (survives track rebuilds).
  Only fetched for fresh data: late (catch-up) data can't get weather (free API is current-only).
- Track rebuild rules: grow the window until it contains every unlocked track it touches and no
  moving snapshot within 30 min of either edge; match detected tracks to existing ones by overlap
  (ids stay stable for URLs); delete leftovers. Worker = one transaction per boat with an advisory lock.
- Error bodies use the mock's codes: `unauthorized`, `forbidden`, `too_large`, `invalid`,
  `bad_json`, `bad_gzip`, `unsupported_encoding`, `unsupported_media_type`, `rate_limited`,
  `unavailable`, `internal`.

Migrations are append-only: never edit an applied migration, add a new file.

## The contract (source of truth: `contract/ingest.yaml`)
Contract 2.1.0 (plugin 0.3.0; 2.1 only documents `belowKeel` and that true wind may be calculated by the plugin). `POST /api/v1/ingest`, `Authorization: Bearer <apiKey>`, optional
`Content-Encoding: gzip` (accept gzip and identity). Body
`{ schemaVersion: 2, boatId, sentAt, records: [{ ts, intervalSeconds, samples, values }] }`.
**Only schemaVersion 2**: 1 (withdrawn, plugin 0.1.0) and anything else → 422 `unsupported schemaVersion N`.
- `boatId` = Signal K self id (`urn:mrn:signalk:uuid:…` / `urn:mrn:imo:mmsi:…`), opaque. The API key identifies
  the boat; a boat without Signal K id stores the first upload's (owner's decision), later a different one = 403.
- A record summarises `(ts − intervalSeconds, ts]` (plugin default 300 s); `samples` = seconds sampled.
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
  `KMZ_MAX_KML_BYTES` (zip bombs) → 422.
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
- Repository is local only: ask before creating a GitHub repo or pushing.

## Decisions for later phases
- Tracks are derived from records; deleting a track deletes the track and **hides** its records.
- Dates in the UI use the browser's time zone.
- Reverse geocoding: OpenWeatherMap geocoding API (start and end of each track), key from settings.
- Permissions (owner's decision): crew may do everything except the owner's things (boat name, API key,
  imports, crew and invites); the web app hides those for crew (`isOwner` in app/boats.ts), the server answers 403.
- Share links (phase 5, step 2): for trips **and** single tracks. Public read-only page like the
  dashboard. Live updates (SSE) only while current: a trip while now is within [start, end] (or no
  end); a track while the boat is still under way on it. At the end the server sends a final update
  and closes the stream; old trips/tracks load once and get no stream (server refuses it).
  Server-side privacy: only data inside the shared time window, never the position before/after;
  battery/electrical values (`electrical.*`) are never served on shared pages. Expired links = not
  found; deleting a link ends open streams. Tokens random ≥ 128 bit, rate-limited, stored in plain
  text so the owner can copy the link again (read-only access to data the owner chose to share).
- Imports (phase 5, step 5): sources mainly Traccar and Dawarich, but any GPS export. Formats GPX,
  GeoJSON (Dawarich default), KML and CSV (Traccar positions API), Tellwind JSON; not XLSX. Phone
  trackers follow the person, not the boat: import only a chosen time range, preview the resulting
  tracks before storing, each import undoable as a unit. One reader per format converting to Signal K
  units (Traccar speed is knots). Waiting for sample exports from the owner.
- Imports: reported speeds are ignored (units vary; Dawarich ~3.6× off), SOG/COG derived from positions
  (no speed across gaps > max(15 min, 3 × the file's spacing)); one record per point, not grouped into
  intervals (owner's decision: files keep their own timestamps; other users' trackers have other rhythms,
  so limits follow each file's spacing instead of fixed values); `ingest_batches.import_id` links an import's records (undo deletes only
  those); imports don't count for "last seen". Traccar KML/KMZ have no times → 422. Sample exports from
  the owner live in `server/test/fixtures/import/`, anonymized (longitude −25°, which keeps all distances;
  times −1000 days; device names, places and geodata removed). Never commit un-anonymized location data.
- Exports include electrical values (owner only); hidden ranges never. Tellwind JSON is the import
  round-trip format for step 5.
- Phase 5 order: 1 track editing (merge, delete = hide records, edit places) ✅ · 2 trips + share links ✅ ·
  3 settings: boat settings ✅ (web app `/settings`, from the account menu: name, last online, API key
  generate-only, a new key replaces the old one after a warning; first login without a boat = setup, owner's
  decisions); other configuration stays in `.env` · 4 exports ✅ · 5 imports ✅ ·
  6 statistics ✅ (owner's decisions: a year or all years, the current year first; no record count; countries =
  where tracks started or ended; flags bundled (`flag-icons`, MIT), not emoji, since Windows shows letters).

- Phase 6 (web app), owner's decisions: web app before deploying to the boat; React (no preference,
  recommendation taken); MapLibre GL + OpenFreeMap tiles + OpenSeaMap seamarks (hosts in `APP_CSP`); maps always light; English with all texts in `i18n/` so German can follow; **units per user** (migration 0014 `users.units` jsonb, NULL = default kn, nm, m, °C, hPa; `server/src/auth/units.ts`; session carries them, `PUT /api/v1/session/units`; share pages don't use the owner's units: visitors pick a ready-made set, nautical by default (owner's decision); presets + Custom, no Beaufort (owner's decision); exports stay SI / nautical),
  conversions only in `format/units.ts`. Same origin: served by this server from the same image.
  Dashboard layout inspired by sailserver.com's app (owner's wish): own design, no assets taken; follows the
  device's light/dark (owner's decision), with a sun/moon switch in the menu bar to override it (owner's wish). Sea temperature isn't recorded by the plugin: depth takes its slot. Depth = `depthOf` in dashboard/values.ts: below surface, else below transducer, else below keel (owner's decision: label "Depth" like on board, which one in a tooltip via `Short`); the TXT export uses the same order.
  Step 3 (owner's decisions): track outlines first, later map thumbnails (drawn in the browser, stored there, not on the server; line only; the track under way = a small live map, at most one per boat); share buttons wait for step 4; detail
  charts speed + wind only.
  Steps: 1 foundation ✅ · 2 dashboard (live map, status, sailing data, weather; SSE) ✅ · 3 tracks ✅ · 4 trips ✅,
  share links ✅, public `/share/:token` page ✅ · 5 imports ✅ · 6 polish (installable, empty/error/offline
  states, accessibility). Then deploy to blue-haven.de.

## Phases
0 scaffold · 1 ingest + key CLI · 2 deployment (Docker, Traefik) · 3 derived tracks/status/geocoding
(+ weather recording) · 4 read API, login, live dashboard events · 5 trips, sharing, settings, merge/delete
tracks, exports + imports (GPX, Tellwind JSON, maybe CSV; undoable per import), statistics · 6 web app.
