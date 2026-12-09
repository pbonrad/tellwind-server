-- Release 0.13.1: two one-off fills for weather that is already stored.
--
-- 1. Water current and sea level (and, for OpenWeatherMap rows, waves and water temperature) for older
--    observations: `marine_checked_at` NULL = still to ask Open-Meteo's marine archive (weather/marine.ts).
--    Rows that already have them, and rows before the archive (currents from 2022), count as checked.
ALTER TABLE weather_observations ADD COLUMN marine_checked_at timestamptz;
UPDATE weather_observations SET marine_checked_at = now()
 WHERE current_drift IS NOT NULL OR sea_level IS NOT NULL OR record_ts < '2022-01-01T00:00:00Z';
CREATE INDEX weather_observations_marine_pending ON weather_observations (record_ts DESC) WHERE marine_checked_at IS NULL;

-- 2. Live uploads used to be marked done by the history step at once (their fixes were still fresh), so a
--    missed live reading stayed a gap. Every batch is looked at once more; where weather exists within the
--    hour nothing is fetched.
UPDATE ingest_batches SET weather_processed_at = NULL;
