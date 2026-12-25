-- Bridges and locks past the end of a line are no longer on its way (seamap/features.ts, pastTheEnd, 2026-12-25): routes and
-- tracks with one close to an end are looked at again.
UPDATE planned_routes r SET features_checked_at = NULL
 WHERE EXISTS (SELECT 1 FROM route_features f WHERE f.route_id = r.id AND f.kind IN ('bridge', 'lock')
                  AND (f.distance_m < 60 OR f.distance_m > ST_Length(r.geom::geography) - 60));
UPDATE tracks t SET features_key = NULL
 WHERE EXISTS (SELECT 1 FROM track_features f WHERE f.track_id = t.id AND f.kind IN ('bridge', 'lock')
                  AND (f.distance_m < 60 OR f.distance_m > ST_Length(t.geom::geography) - 60));
