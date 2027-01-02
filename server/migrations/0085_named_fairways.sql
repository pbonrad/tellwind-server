-- The named fairways a planned route goes along (seamap/named-fairways.ts, owner, 2027-01-02): details {length, line}, as `lanes`.
-- Every route is looked at again.
ALTER TABLE route_features DROP CONSTRAINT route_features_kind_check;
ALTER TABLE route_features ADD CONSTRAINT route_features_kind_check CHECK (kind IN ('bridge', 'lock', 'harbour', 'border', 'rock', 'land', 'area', 'breakwater', 'lanes', 'fairway'));
UPDATE planned_routes SET features_checked_at = NULL;
