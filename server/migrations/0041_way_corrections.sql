-- Corrections to the bridges and locks on the way (owner's decisions 2026-12-18): renamed or removed by the owner or
-- crew, for the whole boat. Applied when routes' and tracks' features are read (seamap/on-the-way.ts): the worker
-- replaces those rows whenever a line changes, so a correction is matched by kind and OpenStreetMap id (bridges) or
-- position (seamap/corrections.ts).
CREATE TABLE way_corrections (
  id          bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  boat_id     bigint NOT NULL REFERENCES boats (id) ON DELETE CASCADE,
  kind        text NOT NULL CHECK (kind IN ('bridge', 'lock')),
  osm_id      bigint,
  position    geography (Point, 4326) NOT NULL,
  -- NULL: the name as mapped
  name        text,
  hidden      boolean NOT NULL DEFAULT false,
  updated_at  timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX way_corrections_boat ON way_corrections (boat_id, kind);

-- unnamed lock chambers now get a name from the canal, gates or bridge there, and every lock a point inside its chamber
-- for matching corrections (`details.anchor`, seamap/features.ts): look again at the routes and tracks with a lock (the
-- tiles are kept, so this fetches next to nothing)
UPDATE planned_routes SET features_checked_at = NULL WHERE id IN (SELECT route_id FROM route_features WHERE kind = 'lock');
UPDATE tracks SET features_key = NULL WHERE id IN (SELECT track_id FROM track_features WHERE kind = 'lock');
