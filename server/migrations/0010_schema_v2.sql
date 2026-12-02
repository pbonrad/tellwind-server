-- Upload contract 2.0.0: records are interval aggregates (schemaVersion 2); version 1 (instant
-- snapshots) is withdrawn. Existing v1 data was test data only (owner's decision): it is wiped
-- together with everything derived from it. Boats, API keys, users and trips stay.

-- derived from v1 records
DELETE FROM share_links WHERE track_id IS NOT NULL;
DELETE FROM tracks;
DELETE FROM weather_observations;
DELETE FROM hidden_ranges;
-- the v1 records, their uploads and imports
DELETE FROM records WHERE schema_version <> 2;
DELETE FROM ingest_batches WHERE schema_version <> 2;
DELETE FROM imports WHERE NOT EXISTS (SELECT 1 FROM ingest_batches b WHERE b.import_id = imports.id);
-- the GPS-glitch check of existing data runs again on the next start (nothing to check now)
DELETE FROM maintenance WHERE name LIKE 'position-outliers:%';

-- A record covers (ts - interval_seconds, ts]; samples = seconds actually sampled.
ALTER TABLE records
  ADD COLUMN interval_seconds integer NOT NULL CHECK (interval_seconds >= 1),
  ADD COLUMN samples integer NOT NULL CHECK (samples >= 0),
  -- navigation.speedOverGround: `sog` is now the interval's avg, `sog_max` its max (m/s)
  ADD COLUMN sog_max double precision,
  ADD CONSTRAINT records_schema_v2 CHECK (schema_version = 2);
COMMENT ON COLUMN records.sog IS 'navigation.speedOverGround avg over the interval, m/s';
COMMENT ON COLUMN records.position IS 'navigation.position: latest fix at the end of the interval';

ALTER TABLE ingest_batches ADD CONSTRAINT ingest_batches_schema_v2 CHECK (schema_version = 2);
