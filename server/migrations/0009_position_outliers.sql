-- GPS glitches: positions that are physically impossible for the boat are marked (not deleted) and
-- left out of tracks, distances, the latest position and exports; see server/src/tracks/outliers.ts.
ALTER TABLE records ADD COLUMN position_outlier boolean NOT NULL DEFAULT false;

-- One-off maintenance jobs (e.g. checking existing data for outliers with the current settings).
CREATE TABLE maintenance (
  name     text PRIMARY KEY,
  done_at  timestamptz NOT NULL DEFAULT now()
);
