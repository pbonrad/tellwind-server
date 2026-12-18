-- The waves' peak period with every recorded observation (release 0.20): a track's weather rates short chop by it, as
-- a route's does (weather/rating.ts). Older rows stay NULL; the rule skips samples without one.
ALTER TABLE weather_observations ADD COLUMN wave_peak_period double precision;
