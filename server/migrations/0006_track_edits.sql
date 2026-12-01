-- Track editing: deleted tracks hide their time range; edited place names are kept.

-- Time ranges whose records are hidden everywhere (charts, latest values, weather, track
-- detection), e.g. the range of a deleted track. Records stay stored, so this can be undone later,
-- and late data arriving inside a range is hidden too.
CREATE TABLE hidden_ranges (
  id          bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  boat_id     bigint NOT NULL REFERENCES boats (id) ON DELETE CASCADE,
  start_ts    timestamptz NOT NULL,
  end_ts      timestamptz NOT NULL,
  reason      text NOT NULL,
  created_at  timestamptz NOT NULL DEFAULT now(),
  CHECK (end_ts >= start_ts)
);
CREATE INDEX hidden_ranges_boat_idx ON hidden_ranges (boat_id, start_ts);

-- Is this boat's moment hidden? Used by every read of records and weather.
CREATE FUNCTION is_hidden(boat bigint, t timestamptz) RETURNS boolean
  LANGUAGE sql STABLE PARALLEL SAFE
  AS $$ SELECT EXISTS (SELECT 1 FROM hidden_ranges h WHERE h.boat_id = boat AND t BETWEEN h.start_ts AND h.end_ts) $$;

-- Place names set by the user; reverse geocoding leaves them alone.
ALTER TABLE tracks
  ADD COLUMN start_place_edited boolean NOT NULL DEFAULT false,
  ADD COLUMN end_place_edited boolean NOT NULL DEFAULT false;
