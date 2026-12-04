-- Phones as a data source: tracker apps (Traccar Client, OwnTracks) send single positions.
-- A boat records either with the Signal K plugin or with phones, never both (owner's decision).
ALTER TABLE boats ADD COLUMN source text NOT NULL DEFAULT 'signalk' CHECK (source IN ('signalk', 'phone'));

-- Phone keys live in api_keys too: kind 'phone', the user whose phone it is, the app and a name
-- (label). A phone key works only while its user is the boat's owner or crew and not deactivated.
ALTER TABLE api_keys ADD COLUMN kind text NOT NULL DEFAULT 'signalk' CHECK (kind IN ('signalk', 'phone'));
ALTER TABLE api_keys ADD COLUMN user_id bigint REFERENCES users (id) ON DELETE CASCADE;
ALTER TABLE api_keys ADD COLUMN app text CHECK (app IN ('traccar', 'owntracks'));
-- The phone's last fixes: `received` (also dropped ones: the speed filter compares with it) and
-- `kept` (the last stored one: speed and course are derived from it). {ts (ms), lat, lon}.
ALTER TABLE api_keys ADD COLUMN last_fix jsonb;
ALTER TABLE api_keys ADD CONSTRAINT api_keys_phone_fields
  CHECK (kind = 'signalk' OR (user_id IS NOT NULL AND app IS NOT NULL));
