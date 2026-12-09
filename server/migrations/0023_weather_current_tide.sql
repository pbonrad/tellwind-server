-- Water current and sea level with the weather (release 0.13.1), from Open-Meteo's marine model (about 8 km,
-- tides included): an estimate, not for navigation. NULL where the model has none (on land) and for older rows.
ALTER TABLE weather_observations
  ADD COLUMN current_drift double precision, -- m/s
  ADD COLUMN current_set double precision,   -- rad, true: the direction it flows to (Signal K's set)
  ADD COLUMN sea_level double precision;     -- m above mean sea level
