-- Release 0.15: routes keys, for sending planned routes from other apps (an iOS Shortcut sharing a
-- Navionics export to POST /api/v1/route-upload). One per user and boat; like a phone key it belongs to
-- a user and works only while that user is the boat's owner or crew and not deactivated. No app.
ALTER TABLE api_keys DROP CONSTRAINT api_keys_kind_check;
ALTER TABLE api_keys ADD CONSTRAINT api_keys_kind_check CHECK (kind IN ('signalk', 'phone', 'routes'));
ALTER TABLE api_keys DROP CONSTRAINT api_keys_phone_fields;
ALTER TABLE api_keys ADD CONSTRAINT api_keys_phone_fields
  CHECK (kind = 'signalk' OR (user_id IS NOT NULL AND (app IS NOT NULL) = (kind = 'phone')));
CREATE UNIQUE INDEX api_keys_routes_one ON api_keys (boat_id, user_id) WHERE kind = 'routes' AND revoked_at IS NULL;
