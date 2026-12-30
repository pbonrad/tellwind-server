-- MCP keys: for an AI assistant that asks about the boat through POST /api/v1/mcp. Like a widget key: one per user and
-- boat, works only while that user is the boat's owner or crew and not deactivated, no app. It can read the boat's
-- status and its tracks (places, never coordinates) and nothing else.
ALTER TABLE api_keys DROP CONSTRAINT api_keys_kind_check;
ALTER TABLE api_keys ADD CONSTRAINT api_keys_kind_check CHECK (kind IN ('signalk', 'phone', 'routes', 'widget', 'mcp'));
CREATE UNIQUE INDEX api_keys_mcp_one ON api_keys (boat_id, user_id) WHERE kind = 'mcp' AND revoked_at IS NULL;
