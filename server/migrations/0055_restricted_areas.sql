-- Release 0.34: where a planned route lies in an area with entry prohibited or restricted (seamap/restricted.ts, owner's
-- decision 2026-12-24): details {entry, categories, length, line}, the position is the middle of the stretch.
ALTER TABLE route_features DROP CONSTRAINT route_features_kind_check;
ALTER TABLE route_features ADD CONSTRAINT route_features_kind_check CHECK (kind IN ('bridge', 'lock', 'harbour', 'border', 'rock', 'land', 'area'));
UPDATE planned_routes SET features_checked_at = NULL;
