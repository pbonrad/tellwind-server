-- Boat details (model, home port, year built, MMSI, call sign, length, beam, draft, air height):
-- what the owner entered in the web app, and what the boat's Signal K reports (via the plugin).
-- The owner's value wins; Signal K only fills fields the owner left empty. Lengths in metres.
ALTER TABLE boats
  ADD COLUMN details jsonb NOT NULL DEFAULT '{}'::jsonb CHECK (jsonb_typeof(details) = 'object'),
  ADD COLUMN signalk_details jsonb NOT NULL DEFAULT '{}'::jsonb CHECK (jsonb_typeof(signalk_details) = 'object'),
  ADD COLUMN signalk_details_at timestamptz;
