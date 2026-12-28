-- Release 0.38: where a planned route lies in the lanes of a traffic separation scheme (seamap/schemes.ts, owner's decision
-- 2026-12-28): details {length, line}, as `land`. Every route is looked at again.
ALTER TABLE route_features DROP CONSTRAINT route_features_kind_check;
ALTER TABLE route_features ADD CONSTRAINT route_features_kind_check CHECK (kind IN ('bridge', 'lock', 'harbour', 'border', 'rock', 'land', 'area', 'breakwater', 'lanes'));
UPDATE planned_routes SET features_checked_at = NULL;
