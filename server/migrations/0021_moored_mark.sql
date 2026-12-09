-- "Mark as moored" (release 0.12, mooring mode): the owner or crew says the boat lies still when
-- detection missed it (e.g. before going offline). The newest track was ended at moored_from, where the
-- boat stopped; around moored_position (HOME_RADIUS) fixes up to moored_set_at count as still, later
-- ones move only above HOME_MOVING_SOG (tracks/detect.ts MooredMark). Cleared once a track starts after
-- it, or by hand ("Under way again"), which also gives the track it cut (moored_track_id, only when it
-- was not locked before) back to detection. All NULL = no mark.
ALTER TABLE boats
  ADD COLUMN moored_from timestamptz,
  ADD COLUMN moored_position geography(Point, 4326),
  ADD COLUMN moored_set_at timestamptz,
  ADD COLUMN moored_track_id bigint REFERENCES tracks (id) ON DELETE SET NULL;
