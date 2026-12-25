-- The ocean model's mean sea level over a year in a square of 0.2 degrees (tides/levels.ts, 0.36.0): what its daily average is
-- compared with to see how much the wind raises or lowers the water. NULL: the model has none there.
CREATE TABLE tide_means (
  x integer NOT NULL,
  y integer NOT NULL,
  mean real,
  fetched_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (x, y)
);
