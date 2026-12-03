-- Boats belong to users; a boat set up in the web app has no Signal K id until its first upload.

-- The API key identifies the boat. The plugin's boatId (Signal K self id) is stored on the first
-- accepted upload; afterwards a different boatId is refused (403), as before.
ALTER TABLE boats ALTER COLUMN signalk_id DROP NOT NULL;

-- Owner. NULL = nobody's (only reachable through the CLI). Deleting a user keeps its boats.
ALTER TABLE boats ADD COLUMN user_id bigint REFERENCES users (id) ON DELETE SET NULL;
CREATE INDEX boats_user_idx ON boats (user_id);

-- Existing boats go to the only user, if there is exactly one.
UPDATE boats SET user_id = (SELECT id FROM users)
 WHERE user_id IS NULL AND (SELECT count(*) FROM users) = 1;
