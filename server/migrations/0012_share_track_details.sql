-- Share links: may visitors open each track (speed and wind charts, weather)? On by default,
-- also for existing links (owner's decision: same time window, nothing more private).
ALTER TABLE share_links ADD COLUMN track_details boolean NOT NULL DEFAULT true;
