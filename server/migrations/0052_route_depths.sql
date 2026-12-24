-- Release 0.33: depths along planned routes, and mapped rocks near them, in "On the way" (owner's decisions 2026-12-24).
-- Depths from Open Waters Seascape (seascape/along.ts), rocks from the Seamap tiles read for bridges (seamap/features.ts).

-- Seascape's depth tiles (WebP, zoom 11 along a route, zoom 8 to tell lakes from the sea) and which survey they come from
-- (vector tiles, zoom 8), shared by all boats; fetched again after 180 days. `data` NULL = the tile does not exist.
CREATE TABLE seascape_tiles (
  z           smallint NOT NULL,
  x           integer NOT NULL,
  y           integer NOT NULL,
  data        bytea,
  fetched_at  timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (z, x, y)
);
CREATE TABLE seascape_coverage (LIKE seascape_tiles INCLUDING ALL);

-- a route's depths, evenly along its line from start to end. Not what is tight or too shallow: that follows from the
-- boat's draft on reading. No row, or one for another line (`geom_hash`): still to be done by the worker
CREATE TABLE route_depths (
  route_id     bigint PRIMARY KEY REFERENCES planned_routes (id) ON DELETE CASCADE,
  geom_hash    text NOT NULL,
  -- the line's length as measured for the samples (m)
  length_m     double precision NOT NULL,
  -- least depth within 25 m of the line at the lowest tide (cm; 0 or less: falls dry), NULL: not known
  depths       smallint[] NOT NULL,
  -- how far the correction to the lowest tide may be wrong (cm)
  uncertainty  smallint[] NOT NULL,
  checked_at   timestamptz NOT NULL DEFAULT now()
);

-- rocks, wrecks and obstructions join a route's bridges and locks; every route is looked at again
ALTER TABLE route_features DROP CONSTRAINT route_features_kind_check;
ALTER TABLE route_features ADD CONSTRAINT route_features_kind_check CHECK (kind IN ('bridge', 'lock', 'harbour', 'border', 'rock'));
UPDATE planned_routes SET features_checked_at = NULL;
