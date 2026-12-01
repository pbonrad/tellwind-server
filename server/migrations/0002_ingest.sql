-- Boats, API keys, ingest batches and raw records.

CREATE TABLE boats (
  id          bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  -- Signal K self id as sent by the plugin (urn:mrn:signalk:uuid:… or urn:mrn:imo:mmsi:…), opaque.
  signalk_id  text NOT NULL UNIQUE,
  name        text,
  created_at  timestamptz NOT NULL DEFAULT now()
);

-- One or more keys per boat. Only the SHA-256 of the token is stored; the token is shown once.
CREATE TABLE api_keys (
  id            bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  boat_id       bigint NOT NULL REFERENCES boats (id) ON DELETE CASCADE,
  token_hash    bytea NOT NULL UNIQUE,
  -- First characters of the token, to recognise a key in listings. Not a secret on its own.
  prefix        text NOT NULL,
  label         text,
  created_at    timestamptz NOT NULL DEFAULT now(),
  last_used_at  timestamptz,
  revoked_at    timestamptz
);
CREATE INDEX api_keys_boat_idx ON api_keys (boat_id);

-- Every accepted upload request (also all-duplicate ones): "last seen", clock skew, audit.
CREATE TABLE ingest_batches (
  id              bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  boat_id         bigint NOT NULL REFERENCES boats (id) ON DELETE CASCADE,
  api_key_id      bigint REFERENCES api_keys (id) ON DELETE SET NULL,
  received_at     timestamptz NOT NULL DEFAULT now(),
  -- Boat clock at send time; received_at - sent_at ≈ clock skew (+ transfer time).
  sent_at         timestamptz NOT NULL,
  schema_version  smallint NOT NULL,
  record_count    integer NOT NULL,
  accepted        integer NOT NULL,
  duplicates      integer NOT NULL,
  min_ts          timestamptz NOT NULL,
  max_ts          timestamptz NOT NULL
);
CREATE INDEX ingest_batches_boat_received_idx ON ingest_batches (boat_id, received_at DESC);

-- One row per snapshot. `data` is the record's `values` object exactly as received (unknown keys
-- included, raw SI units). `schema_version` says how to read it: v1 = instantaneous values,
-- a future v2 = aggregates. The typed columns are extracted copies for queries (map, tracks).
CREATE TABLE records (
  boat_id         bigint NOT NULL REFERENCES boats (id) ON DELETE CASCADE,
  ts              timestamptz NOT NULL,
  schema_version  smallint NOT NULL,
  data            jsonb NOT NULL,
  position        geography (Point, 4326),
  sog             double precision, -- navigation.speedOverGround, m/s
  batch_id        bigint NOT NULL REFERENCES ingest_batches (id),
  PRIMARY KEY (boat_id, ts)
);
CREATE INDEX records_batch_idx ON records (batch_id);
