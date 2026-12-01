-- Tracks derived from records, and a cache for reverse geocoding.

CREATE EXTENSION IF NOT EXISTS btree_gist;

-- Batches whose records have not yet been folded into tracks (processed by the track worker).
ALTER TABLE ingest_batches ADD COLUMN tracks_processed_at timestamptz;
CREATE INDEX ingest_batches_tracks_pending_idx ON ingest_batches (boat_id) WHERE tracks_processed_at IS NULL;

CREATE TABLE tracks (
  id              bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  boat_id         bigint NOT NULL REFERENCES boats (id) ON DELETE CASCADE,
  -- Inclusive range of the records that make up the track (departure .. arrival snapshot).
  start_ts        timestamptz NOT NULL,
  end_ts          timestamptz NOT NULL,
  geom            geography (LineString, 4326) NOT NULL,
  point_count     integer NOT NULL,
  distance_m      double precision NOT NULL,
  max_sog         double precision,              -- m/s
  start_position  geography (Point, 4326) NOT NULL,
  end_position    geography (Point, 4326) NOT NULL,
  -- false while the boat may still be under way on this track (no stationary snapshot after it yet).
  ended           boolean NOT NULL,
  -- Reverse-geocoded places {name, state, country}; NULL = not looked up yet or nothing found.
  -- *_place_key = rounded coordinates the place was looked up for (a moved endpoint is looked up again).
  start_place     jsonb,
  start_place_key text,
  end_place       jsonb,
  end_place_key   text,
  -- Set by user edits (e.g. merge): automatic track detection keeps this track's range as it is.
  locked          boolean NOT NULL DEFAULT false,
  created_at      timestamptz NOT NULL DEFAULT now(),
  updated_at      timestamptz NOT NULL DEFAULT now(),
  CHECK (end_ts > start_ts),
  -- Tracks of one boat never overlap (checked at commit: a rebuild may move ranges around).
  CONSTRAINT tracks_no_overlap EXCLUDE USING gist (boat_id WITH =, tstzrange(start_ts, end_ts, '[]') WITH &&)
    DEFERRABLE INITIALLY DEFERRED
);
CREATE INDEX tracks_boat_start_idx ON tracks (boat_id, start_ts DESC);

-- Reverse geocoding results by rounded coordinates ("54.32,10.14"); result NULL = nothing found (at sea).
CREATE TABLE geocode_cache (
  key         text PRIMARY KEY,
  result      jsonb,
  fetched_at  timestamptz NOT NULL DEFAULT now()
);
