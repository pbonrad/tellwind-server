-- Release 0.22: bridges and locks along a planned route, from Open Waters Seamap tiles (OpenStreetMap data). Worked out
-- by the worker after a route is saved (seamap/features.ts) and stored; `features_checked_at` NULL = still to be done
-- (new routes, a changed line, and every route that existed before this release).
ALTER TABLE planned_routes ADD COLUMN features_checked_at timestamptz;

CREATE TABLE route_features (
  id          bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  route_id    bigint NOT NULL REFERENCES planned_routes (id) ON DELETE CASCADE,
  kind        text NOT NULL CHECK (kind IN ('bridge', 'lock')),
  -- the OpenStreetMap object (a bridge's) or the tile feature's id (a lock's); a link in the pop-up
  osm_id      bigint,
  name        text,
  -- the point of the bridge or lock nearest to the route
  position    geography (Point, 4326) NOT NULL,
  -- from the route's start along its line (m)
  distance_m  double precision NOT NULL,
  -- a bridge's category, clearances, width, VHF channel, opening hours, note (seamap/features.ts BridgeDetails)
  details     jsonb NOT NULL DEFAULT '{}'
);
CREATE INDEX route_features_route ON route_features (route_id, distance_m);

-- Seamap vector tiles fetched for routes (z14), shared by all boats: overlapping routes reuse them. Fetched again
-- after 30 days. `data` NULL = the tile does not exist (404: nothing mapped there).
CREATE TABLE seamap_tiles (
  z           smallint NOT NULL,
  x           integer NOT NULL,
  y           integer NOT NULL,
  data        bytea,
  fetched_at  timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (z, x, y)
);
