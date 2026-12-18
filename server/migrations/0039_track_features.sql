-- Release 0.23: "On the way" for tracks (bridges and locks passed, the harbours at both ends, border crossings) and
-- border crossings along planned routes (owner's decisions 2026-12-18). Worked out by the worker (seamap/features.ts)
-- from the same Seamap tiles, and from the bundled country map for borders (geo/countries.ts).

-- borders join a route's bridges, locks and harbours; every route is looked at again
ALTER TABLE route_features DROP CONSTRAINT route_features_kind_check;
ALTER TABLE route_features ADD CONSTRAINT route_features_kind_check CHECK (kind IN ('bridge', 'lock', 'harbour', 'border'));
UPDATE planned_routes SET features_checked_at = NULL;

-- the line a track's features were worked out for (md5 of its geometry): another line (rebuild, trim, split, merge)
-- makes them due again; NULL = never looked at
ALTER TABLE tracks ADD COLUMN features_key text;

CREATE TABLE track_features (
  id          bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  track_id    bigint NOT NULL REFERENCES tracks (id) ON DELETE CASCADE,
  kind        text NOT NULL CHECK (kind IN ('bridge', 'lock', 'harbour', 'border')),
  -- the OpenStreetMap object (bridges, harbours); a link in the pop-up
  osm_id      bigint,
  name        text,
  -- a bridge's or lock's point nearest the line, a harbour's own point, where the line enters a country
  position    geography (Point, 4326) NOT NULL,
  -- from the track's start along its line (m)
  distance_m  double precision NOT NULL,
  -- as route_features (a border's `from` and `to`: ISO 3166-1 alpha-2)
  details     jsonb NOT NULL DEFAULT '{}'
);
CREATE INDEX track_features_track ON track_features (track_id, distance_m);
