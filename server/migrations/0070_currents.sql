-- Currents from Rijkswaterstaat's model (currents/): only copies, fetched again where a place needs them. Shared by all boats.
-- the forecast in a square of 0.2° by 0.1° (x, y = counted from 0° / 0°): deflated int16 (mm/s, 32767 = none), for each hour the grid's
-- values towards the east, then for each hour those towards the north. `data` NULL = the model has no water there
CREATE TABLE current_squares (
  x integer NOT NULL,
  y integer NOT NULL,
  grid jsonb,
  data bytea,
  fetched_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (x, y)
);
-- tidal constants at points along the channels of a region, for the days beyond the forecast and in the past
CREATE TABLE current_constants (
  region text PRIMARY KEY,
  names text[] NOT NULL,
  data bytea NOT NULL,
  fetched_at timestamptz NOT NULL DEFAULT now()
);
