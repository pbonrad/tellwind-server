-- Soundings of a breakwater's stones beside the line no longer count (seascape/along.ts, 2026-12-25): routes in the Netherlands and
-- its waters are worked out again, and keep the depths they have until then.
UPDATE route_depths d SET retry_at = now() FROM planned_routes r
 WHERE r.id = d.route_id AND r.geom && ST_MakeEnvelope(2.5, 50.6, 7.3, 55.8, 4326)::geography;
