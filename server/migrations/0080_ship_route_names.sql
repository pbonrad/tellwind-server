-- Shipping routes and deep-water routes by name (seamap/ship-routes.ts, owner's decision 2026-12-30). The Baltic's list is kept without
-- those names: its deep-water routes get the new shape, and it counts as old, so that it is fetched again. Every route is looked at again.
UPDATE ship_routes
   SET data = jsonb_set(data, '{deep}', (SELECT coalesce(jsonb_agg(jsonb_build_object('name', NULL, 'rings', d)), '[]') FROM jsonb_array_elements(data->'deep') d)),
       fetched_at = '2000-01-01';
UPDATE planned_routes SET features_checked_at = NULL;
