-- Trips (a time window grouping tracks) and public share links for trips and tracks.

CREATE TABLE trips (
  id           bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  boat_id      bigint NOT NULL REFERENCES boats (id) ON DELETE CASCADE,
  title        text NOT NULL,
  description  text NOT NULL DEFAULT '',
  -- A track belongs to the trip when it lies entirely within [start_ts, end_ts].
  start_ts     timestamptz NOT NULL,
  end_ts       timestamptz NOT NULL,
  created_at   timestamptz NOT NULL DEFAULT now(),
  updated_at   timestamptz NOT NULL DEFAULT now(),
  CHECK (end_ts > start_ts)
);
CREATE INDEX trips_boat_start_idx ON trips (boat_id, start_ts DESC);

-- Read-only public links. The token is stored as is so the owner can copy the link again
-- (it only grants read access to data the owner chose to share).
CREATE TABLE share_links (
  id          bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  boat_id     bigint NOT NULL REFERENCES boats (id) ON DELETE CASCADE,
  token       text NOT NULL UNIQUE,
  trip_id     bigint REFERENCES trips (id) ON DELETE CASCADE,
  track_id    bigint REFERENCES tracks (id) ON DELETE CASCADE,
  expires_at  timestamptz, -- NULL: no expiry
  created_at  timestamptz NOT NULL DEFAULT now(),
  CHECK ((trip_id IS NULL) <> (track_id IS NULL))
);
CREATE INDEX share_links_boat_idx ON share_links (boat_id);
CREATE INDEX share_links_trip_idx ON share_links (trip_id);
CREATE INDEX share_links_track_idx ON share_links (track_id);
