-- "Online again" says how long the boat was offline (2026-12-24; notify/watch.ts): the last upload before the
-- "offline" that was notified. NULL: online, or offline since before this migration.
ALTER TABLE boat_alerts ADD COLUMN offline_since timestamptz;
