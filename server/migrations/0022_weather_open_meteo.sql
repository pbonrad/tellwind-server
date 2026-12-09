-- Weather from Open-Meteo (release 0.13): waves and sea temperature from its marine model, history for
-- data that arrives late (catch-up after time offline, imports). Older rows came from OpenWeatherMap.
ALTER TABLE weather_observations
  -- openweathermap | open-meteo | simulated (development test data)
  ADD COLUMN source text NOT NULL DEFAULT 'openweathermap',
  -- live: fetched while the data was fresh; history: from an archive for data that arrived late
  ADD COLUMN kind text NOT NULL DEFAULT 'live' CHECK (kind IN ('live', 'history')),
  -- Sea state (Signal K units: m, rad (direction the waves come from), s); NULL where the model has none.
  ADD COLUMN wave_height double precision,
  ADD COLUMN wave_direction double precision,
  ADD COLUMN wave_period double precision,
  ADD COLUMN swell_height double precision,
  ADD COLUMN swell_direction double precision,
  ADD COLUMN swell_period double precision,
  ADD COLUMN sea_temperature double precision; -- K

UPDATE weather_observations SET source = 'simulated' WHERE (data->>'simulated')::boolean;

-- Batches whose records still need weather from the history (worker, weather/history.ts). Every batch
-- stored so far is pending once: existing data gets weather where it has none.
ALTER TABLE ingest_batches ADD COLUMN weather_processed_at timestamptz;
CREATE INDEX ingest_batches_weather_pending_idx ON ingest_batches (boat_id) WHERE weather_processed_at IS NULL;
