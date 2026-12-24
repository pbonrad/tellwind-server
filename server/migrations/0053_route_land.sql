-- Release 0.33: where a planned route crosses land (seamap/land.ts, owner's decision 2026-12-24), beside its bridges and rocks:
-- details {length, line}, the position is the middle of the stretch. Every route is looked at again.
ALTER TABLE route_features DROP CONSTRAINT route_features_kind_check;
ALTER TABLE route_features ADD CONSTRAINT route_features_kind_check CHECK (kind IN ('bridge', 'lock', 'harbour', 'border', 'rock', 'land'));
UPDATE planned_routes SET features_checked_at = NULL;
