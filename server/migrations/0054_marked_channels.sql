-- Release 0.34: between the red and green marks of a channel a coarse depth survey is not believed (seamap/channels.ts,
-- owner's decision 2026-12-24). Per sample like `depths`: whether it lies in such a channel.
ALTER TABLE route_depths ADD COLUMN marked boolean[] NOT NULL DEFAULT '{}';
-- worked out from the tiles, again for every route
DELETE FROM route_depths;
