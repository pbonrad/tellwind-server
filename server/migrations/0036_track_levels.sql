-- A finished track's level (release 0.20, owner's wish 2026-12-18: compare tracks in every track list), worked out by
-- the worker as the track page does (tracks/weather.ts) and stored, so a list never rates its tracks itself. Good
-- for the track as it was at `track_updated_at`: a rebuild, merge or trim changes `tracks.updated_at`, and the lists
-- leave a stale level out until the worker has worked it out again; so does weather fetched or filled after
-- `computed_at`. NULL level: the track has no weather.
CREATE TABLE track_levels (
  track_id         bigint PRIMARY KEY REFERENCES tracks (id) ON DELETE CASCADE,
  track_updated_at timestamptz NOT NULL,
  level            smallint CHECK (level BETWEEN 1 AND 5),
  computed_at      timestamptz NOT NULL
);
