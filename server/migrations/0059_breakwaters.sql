-- Where a planned route crosses a breakwater, mole, groyne or training wall (seamap/breakwaters.ts, 2026-12-25), beside its
-- bridges and rocks: no details, the position is where it does. Every route is looked at again.
ALTER TABLE route_features DROP CONSTRAINT route_features_kind_check;
ALTER TABLE route_features ADD CONSTRAINT route_features_kind_check CHECK (kind IN ('bridge', 'lock', 'harbour', 'border', 'rock', 'land', 'area', 'breakwater'));
UPDATE planned_routes SET features_checked_at = NULL;
