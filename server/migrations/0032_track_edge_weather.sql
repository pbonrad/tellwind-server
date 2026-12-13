-- Weather history for the ends of tracks: an observation picked at the berth used to stand in for the first
-- hour under way, and nothing made sure of a track's last stretch, so imported tracks (and catch-up uploads)
-- lacked weather at the start and end (weather/history.ts, `pickHistoryPoints`). Their batches are looked at
-- once more; only the missing ends are fetched.
UPDATE ingest_batches SET weather_processed_at = NULL WHERE import_id IS NOT NULL OR record_count > 1;
