-- High and low water at a track's harbours (release 0.20, owner's decision 2026-12-18: fetched once, then stored):
-- the hourly sea level Open-Meteo gave around a track's departure or arrival, raw, so a change to how the turns are
-- found (weather/tide.ts) applies to old tracks without asking again. The place to 3 decimals (about 100 m), the
-- moment to the minute. An answer without a tide (all NULL: land, no data) is kept too; a failed request is not.
CREATE TABLE harbour_sea_levels (
  boat_id    bigint NOT NULL REFERENCES boats (id) ON DELETE CASCADE,
  latitude   numeric(7, 3) NOT NULL,
  longitude  numeric(8, 3) NOT NULL,
  at         timestamptz NOT NULL,
  times      timestamptz[] NOT NULL,
  levels     double precision[] NOT NULL,
  fetched_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (boat_id, latitude, longitude, at),
  CHECK (cardinality(times) = cardinality(levels))
);
