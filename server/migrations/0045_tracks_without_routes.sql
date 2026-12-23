-- Release 0.29: a search for tracks works also while the plugin shares no routes (owner's decision). The boat then can be
-- asked for tracks (tracks_seen_at) although routes and the course can't reach it (seen_at).
ALTER TABLE boat_course ALTER COLUMN seen_at DROP NOT NULL;
-- when a plugin that answers searches (0.6.0 or newer) was last heard; NULL = none
ALTER TABLE boat_course ADD COLUMN tracks_seen_at timestamptz;
UPDATE boat_course SET tracks_seen_at = seen_at WHERE can_send_tracks;
ALTER TABLE boat_course DROP COLUMN can_send_tracks;
