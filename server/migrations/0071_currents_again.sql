-- The currents stored with tracks came from Open-Meteo's ocean model, which often runs the wrong way inshore: asked for again where the
-- tidal constants reach (currents/ready-made.ts, REGIONS: Wadden Sea and Zeeland delta). Elsewhere there is nothing better for the past.
UPDATE weather_observations SET marine_checked_at = NULL
 WHERE marine_checked_at IS NOT NULL
   AND current_drift IS NOT NULL
   AND ((ST_X(position::geometry) BETWEEN 4.55 AND 7.35 AND ST_Y(position::geometry) BETWEEN 52.88 AND 53.72)
     OR (ST_X(position::geometry) BETWEEN 3 AND 4.42 AND ST_Y(position::geometry) BETWEEN 51.2 AND 52.05));
