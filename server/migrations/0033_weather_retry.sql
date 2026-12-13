-- Weather history asks again for points that got no weather (weather/history.ts, `RETRY_HOURS`): a batch with such
-- points stays pending until `weather_retry_at`, at most `weather_attempts` 4 times.
ALTER TABLE ingest_batches
  ADD COLUMN weather_attempts smallint NOT NULL DEFAULT 0,
  ADD COLUMN weather_retry_at timestamptz;

-- Open-Meteo answered some days with every weather value empty while its marine API had data; those rows were stored
-- (waves and current, no wind) and counted as weather there. They go, and their batches are looked at once more.
WITH empty AS (
  DELETE FROM weather_observations
   WHERE source = 'open-meteo' AND wind_speed IS NULL AND temperature IS NULL
  RETURNING boat_id, record_ts
)
UPDATE ingest_batches b SET weather_processed_at = NULL
  FROM empty e
 WHERE b.boat_id = e.boat_id AND e.record_ts BETWEEN b.min_ts AND b.max_ts;
