-- Official soundings on top of Seascape's depths (soundings/, 0.36.0; Rijkswaterstaat's for the Netherlands so far).

-- the shallowest sounding in each pixel of a depth tile (deflated int16, cm), shared by all boats; fetched again after
-- 30 days. `data` NULL = none in this tile
CREATE TABLE sounding_tiles (LIKE seascape_tiles INCLUDING ALL);

-- when a route's depths are worth another look, as soundings could not be had; NULL: never
ALTER TABLE route_depths ADD COLUMN retry_at timestamptz;
-- those in the Netherlands and its waters are worked out again, with the soundings
UPDATE route_depths d SET retry_at = now() FROM planned_routes r
 WHERE r.id = d.route_id AND r.geom && ST_MakeEnvelope(2.5, 50.6, 7.3, 55.8, 4326)::geography;
