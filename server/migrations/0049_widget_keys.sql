-- Widget keys: for the status widget on an iPhone or iPad (a script in the app Scriptable) and an Apple Shortcut,
-- which read GET /api/v1/boat-status. Like a routes key: one per user and boat, works only while that user is
-- the boat's owner or crew and not deactivated, no app. It can read the boat's status and nothing else.
ALTER TABLE api_keys DROP CONSTRAINT api_keys_kind_check;
ALTER TABLE api_keys ADD CONSTRAINT api_keys_kind_check CHECK (kind IN ('signalk', 'phone', 'routes', 'widget'));
CREATE UNIQUE INDEX api_keys_widget_one ON api_keys (boat_id, user_id) WHERE kind = 'widget' AND revoked_at IS NULL;
