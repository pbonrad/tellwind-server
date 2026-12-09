-- Home harbour: the boat's berth, set by the owner from the boat's position ("use the boat's
-- current position"). Within HOME_RADIUS (300 m, tracks/params.ts) slow movement counts as moored,
-- moves that never leave it are no tracks, and track ends there are marked. NULL = not set.
ALTER TABLE boats
  ADD COLUMN home_position geography(Point, 4326),
  ADD COLUMN home_set_at timestamptz;
