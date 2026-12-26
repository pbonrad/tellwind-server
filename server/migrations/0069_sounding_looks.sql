-- Official soundings are kept with 3 x 3 looks per pixel (soundings/soundings.ts, 2026-12-26): only copies, fetched again where a route
-- needs them. The depths of routes there are worked out again, as are those near any mapped breakwater (its stones beside the line no longer
-- count in other fine surveys either); each keeps the depths it has until then.
DELETE FROM sounding_tiles;
UPDATE route_depths SET retry_at = now();
-- How far a route lies in the harbour at its ends (route_features.details.within).
UPDATE planned_routes SET features_checked_at = NULL;
