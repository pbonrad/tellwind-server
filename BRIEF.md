# Brief: Tellwind server

Read this whole brief, then propose a design and a phased plan, and **ask me any open
questions. Do not write implementation code until I approve the plan.**

## Context

**Tellwind: follow the boat** is a self-hosted product that stores and shows data from my
boat. It has two parts:

1. **Boat side — done.** The Signal K plugin *Tellwind Logger* (`signalk-tellwind`, v0.1.0)
   - Code: https://github.com/pbonrad/signalk-tellwind
     (local: `../signalk-tellwind`)
   - npm: https://www.npmjs.com/package/signalk-tellwind
   - Every N minutes (default 5) it takes one snapshot of boat data, queues it on the
     device and uploads queued records in batches whenever it has a connection.
2. **Server side — this repository.** It receives the uploads and stores them. Later it also
   serves a web app that shows the data (maps, charts). The web app is out of scope for the
   first phases, but the storage and API design must make it easy.

## The contract (source of truth)

`contract/ingest.yaml` (OpenAPI 3.1), copied from the plugin at tag v0.1.0. The server must
implement it exactly. Summary:

- `POST /api/v1/ingest`, header `Authorization: Bearer <apiKey>`.
- Body may be `Content-Encoding: gzip` (the plugin sends gzip by default); accept both.
- Body: `{ schemaVersion: 1, boatId, sentAt, records: [{ ts, values }] }`, 1–1000 records.
  - `boatId`: the vessel's Signal K self id, opaque string —
    `urn:mrn:signalk:uuid:<uuid>` or `urn:mrn:imo:mmsi:<mmsi>`.
  - `ts`: UTC ISO 8601 with milliseconds. The plugin aligns snapshots to interval
    boundaries, e.g. `2026-12-01T10:05:00.000Z`.
  - `sentAt`: the boat's clock at send time; compare with server time to detect skew.
  - `values`: keyed by Signal K path. Numbers in raw SI units (m/s, rad, m, V, A, ratio 0–1),
    `null` = missing or stale, `navigation.position` = `{latitude, longitude}` in degrees.
  - **Unknown value keys must be stored, not rejected**, so the plugin can add paths without
    a server release.
- **Idempotency:** `(boatId, ts)` is unique. Store each pair at most once. A resent record is
  not an error: respond `200 { accepted, duplicates }`. The plugin resends whenever it did not
  see a 2xx (e.g. lost reply on a bad link), so duplicates are normal.

### Response codes and how the plugin reacts

| Response | Plugin behaviour |
|---|---|
| `200 {accepted, duplicates}` | Deletes the records locally. Any 2xx counts as success. |
| `401` / `403` | Stops uploading and shows "Server rejected API key" until the user saves new config. Use `403` when the key is valid but not allowed to write for this `boatId`. |
| `413` | Halves its batch size and retries. A single record that is still too large is set aside. |
| `400` / `422` | Retries the same batch 3 times, then sets it aside (`queue/rejected/` on the boat). Use `422` for unknown `schemaVersion` or invalid structure. |
| `429` / `5xx` | Exponential backoff 30 s → 30 min with jitter; honours `Retry-After`. |
| Network error | Backoff capped at 5 min. |

### Value keys in schemaVersion 1

`navigation.speedOverGround`, `navigation.speedThroughWater`,
`environment.depth.belowSurface`, `environment.depth.belowTransducer`,
`navigation.headingTrue`, `navigation.headingMagnetic`, `navigation.courseOverGroundTrue`,
`navigation.position` (object), `environment.wind.angleApparent` (AWA),
`environment.wind.angleTrueWater` (TWA), `environment.wind.directionTrue` (TWD),
`environment.wind.speedApparent` (AWS), `environment.wind.speedTrue` (TWS),
`navigation.attitude.roll` (heel), `navigation.attitude.pitch`,
`electrical.batteries.<id>.voltage`, `.current`, `.capacity.stateOfCharge` (any number of
battery ids).

### Future: schemaVersion 2

The plugin's sampling is isolated so it can later send **aggregates (avg/min/max per
interval)** instead of instantaneous values, with `schemaVersion: 2`. Design storage so this
can be added without a painful migration. v1 servers must reject unknown versions with 422.

## Load profile

- About 290 records per boat per day at the default 5-minute interval (~1 KB JSON each).
- After time offline, a boat catches up in bursts: up to 20,000 queued records, sent in
  batches of 100 (one request after another until the queue is empty).
- Start with one boat (mine); several boats and users later are possible.

## Requirements

- HTTPS in production (e.g. behind a reverse proxy). Never log API keys or full
  `Authorization` headers.
- API keys: one per boat, stored hashed (never in plain text), with a way to create and
  revoke them. A key is bound to a `boatId`.
- Request limits: cap decompressed body size (protect against gzip bombs) and return `413`
  above it; the plugin adapts automatically.
- Validate against `contract/ingest.yaml`; tests should check real requests and responses
  against the spec.
- Insert a batch atomically, so a crash never leaves half a batch stored without the client
  knowing.
- Store raw values; unit conversion happens in the web app.
- Keep `contract/ingest.yaml` identical to the plugin's copy. Add a small check (script or
  test) that compares it with
  `https://raw.githubusercontent.com/pbonrad/signalk-tellwind/main/openapi/ingest.yaml`
  or `../signalk-tellwind/openapi/ingest.yaml`.

## References in the plugin repository

- **Reference implementation:** `../signalk-tellwind/test/mock/mockIngestServer.ts` — a mock
  of this endpoint (auth, gzip, dedup by `boatId|ts`, every status code). Match its
  behaviour, not its code (it is a test double with in-memory storage).
- **End-to-end testing without the boat:** `../signalk-tellwind/README.md` → *Testing with
  Signal K sample data*. Point the plugin's Server URL at this server instead of the mock.
  Sample data fills SOG, STW, depth below transducer, heading true, COG, position, AWA, AWS
  and battery `1`; the other values arrive as `null`.

## Open decisions (ask me)

- Stack (the plugin uses TypeScript/Node; not required here).
- Database: e.g. PostgreSQL (+ TimescaleDB for time-series queries) vs SQLite for a small
  single-boat setup. Consider the read patterns of the future web app: track on a map, time
  series charts, latest values.
- Hosting: home server, VPS, Docker, managed platform.
- API key management: CLI, admin page, or both.
- Scope of phase 1: ingest only, or also a read API for the web app.
- Users and boats: just me, or multi-user from the start.
- Data retention and backups.

## Process

1. First: give me (a) a short design doc, (b) your open questions, (c) risks, (d) a phased
   plan where each phase has a testable outcome. Wait for my approval.
2. Then implement phase by phase: run the tests and commit after each working phase with a
   clear message.
3. Create a `CLAUDE.md` capturing the stack, the contract, run/test commands and these
   constraints.

Git identity for this repository is already set (GitHub noreply email). The repository is
local only for now; ask me before creating a GitHub repository or pushing anywhere.
