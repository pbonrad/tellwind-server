-- A road's carriageways are one bridge on the way (registers/merge.ts, joinCarriageways, 2026-12-26): routes and tracks with two
-- bridges of a register close together are looked at again.
UPDATE planned_routes r SET features_checked_at = NULL
 WHERE EXISTS (SELECT 1 FROM route_features a JOIN route_features b ON b.route_id = a.route_id AND b.id > a.id AND ST_DWithin(a.position, b.position, 100)
                WHERE a.route_id = r.id AND a.kind = 'bridge' AND b.kind = 'bridge' AND a.details ? 'register' AND b.details ? 'register');
UPDATE tracks t SET features_key = NULL
 WHERE EXISTS (SELECT 1 FROM track_features a JOIN track_features b ON b.track_id = a.track_id AND b.id > a.id AND ST_DWithin(a.position, b.position, 100)
                WHERE a.track_id = t.id AND a.kind = 'bridge' AND b.kind = 'bridge' AND a.details ? 'register' AND b.details ? 'register');
