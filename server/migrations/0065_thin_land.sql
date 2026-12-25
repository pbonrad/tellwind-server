-- land narrower than 50 m with open water on both sides (a breakwater the map has as land only) is a crossing too
-- (seamap/land.ts): every route is looked at again (the tiles are kept, so this fetches next to nothing)
UPDATE planned_routes SET features_checked_at = NULL;
