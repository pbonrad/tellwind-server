-- Release 0.22: the harbours at a planned route's start and end (name and kind) join its bridges and locks, from the
-- same Seamap tiles (seamap/features.ts harboursAtEnds). Every route is looked at again by the worker.
ALTER TABLE route_features DROP CONSTRAINT route_features_kind_check;
ALTER TABLE route_features ADD CONSTRAINT route_features_kind_check CHECK (kind IN ('bridge', 'lock', 'harbour'));
UPDATE planned_routes SET features_checked_at = NULL;
