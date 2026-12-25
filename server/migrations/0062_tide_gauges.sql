-- Tides from Open Waters' tide gauges (tides/, 0.35.1): the gauges in and around each degree square, and their predictions.
CREATE TABLE tide_squares (
  x integer NOT NULL,
  y integer NOT NULL,
  gauges jsonb NOT NULL,
  fetched_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (x, y)
);
-- a gauge's predicted level (m above mean sea level) every 10 minutes over 8 days; block = days since 1970 / 8
CREATE TABLE tide_levels (
  gauge text NOT NULL,
  block integer NOT NULL,
  levels real[] NOT NULL,
  fetched_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (gauge, block)
);
-- The sea levels stored so far came from Open-Meteo's ocean model, an hour or more early in the Wadden Sea: asked for again.
DELETE FROM harbour_sea_levels;
UPDATE weather_observations SET marine_checked_at = NULL WHERE sea_level IS NOT NULL;
