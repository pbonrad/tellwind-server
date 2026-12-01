-- Current weather (OpenWeatherMap) at the boat's position, sampled while fresh data arrives.

CREATE TABLE weather_observations (
  id              bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  boat_id         bigint NOT NULL REFERENCES boats (id) ON DELETE CASCADE,
  -- The snapshot the weather was fetched for (boat clock); its position is `position`.
  record_ts       timestamptz NOT NULL,
  -- OpenWeatherMap's data calculation time (`dt`), and when we fetched it.
  observed_at     timestamptz NOT NULL,
  fetched_at      timestamptz NOT NULL DEFAULT now(),
  position        geography (Point, 4326) NOT NULL,
  -- Extracted values in Signal K units (like the boat data): K, Pa, ratio 0–1, m/s, rad, m.
  temperature     double precision,  -- K
  feels_like      double precision,  -- K
  pressure        double precision,  -- Pa (sea level)
  humidity        double precision,  -- ratio
  wind_speed      double precision,  -- m/s
  wind_direction  double precision,  -- rad, direction the wind comes from (true)
  wind_gust       double precision,  -- m/s
  clouds          double precision,  -- ratio
  visibility      double precision,  -- m
  rain_1h         double precision,  -- mm in the last hour
  snow_1h         double precision,  -- mm in the last hour
  condition_id    integer,           -- OpenWeatherMap weather condition code
  condition       text,              -- e.g. "Rain"
  description     text,              -- e.g. "light rain"
  icon            text,              -- e.g. "10d"
  -- The response exactly as received.
  data            jsonb NOT NULL,
  UNIQUE (boat_id, record_ts)
);
