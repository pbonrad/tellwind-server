-- Imports of GPS data from other apps (Traccar, Dawarich, any GPX/GeoJSON/KML/CSV) and Tellwind exports.

CREATE TABLE imports (
  id           bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  boat_id      bigint NOT NULL REFERENCES boats (id) ON DELETE CASCADE,
  file_name    text NOT NULL,
  format       text NOT NULL,
  -- time range of the imported snapshots
  from_ts      timestamptz NOT NULL,
  to_ts        timestamptz NOT NULL,
  point_count  integer NOT NULL,
  accepted     integer NOT NULL,
  duplicates   integer NOT NULL,
  created_at   timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX imports_boat_idx ON imports (boat_id, created_at DESC);

-- An import stores its snapshots through an ingest batch of its own; deleting the import deletes
-- exactly the snapshots it added (never the plugin's).
ALTER TABLE ingest_batches ADD COLUMN import_id bigint REFERENCES imports (id) ON DELETE CASCADE;
CREATE INDEX ingest_batches_import_idx ON ingest_batches (import_id) WHERE import_id IS NOT NULL;
