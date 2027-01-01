-- A short stop is not an arrival (tracks/stop.ts): whether the boat may be waiting for a lock or an opening bridge where it
-- stopped. Looked up once for each stop, which `stop_from` (the last fix under way) names; an older one says nothing.
ALTER TABLE boats
  ADD COLUMN stop_from timestamptz,
  ADD COLUMN stop_waits boolean;
