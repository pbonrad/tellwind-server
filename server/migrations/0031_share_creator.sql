-- Who made each share link (security review X3): when a crew member is deactivated or removed, the
-- links they made are deleted, so they cannot keep following the boat through them. Links made
-- before this migration have no creator (NULL) and stay.
ALTER TABLE share_links ADD COLUMN created_by bigint REFERENCES users (id) ON DELETE SET NULL;
CREATE INDEX share_links_created_by_idx ON share_links (created_by) WHERE created_by IS NOT NULL;
