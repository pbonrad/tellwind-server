-- Borders at sea (owner's decisions 2026-12-23): from Marine Regions' waters, no longer the nearest coast, and with
-- international waters in between where a line leaves a country as well as where it enters the next (geo/countries.ts;
-- `details`: `from` or `to` null). Look again at every route and track (the tiles are kept, so this fetches next to
-- nothing).
UPDATE planned_routes SET features_checked_at = NULL;
UPDATE tracks SET features_key = NULL;
