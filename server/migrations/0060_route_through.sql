-- Points a planned route has to pass ("Route through here"), kept for the next calculation: [[lon, lat], …] in route order,
-- each a point of its line; NULL = none. Goes with the line: another line from a file or the boat clears it.
ALTER TABLE planned_routes ADD COLUMN through jsonb;
