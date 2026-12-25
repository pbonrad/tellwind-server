-- Release 0.34: official registers of bridges and locks (registers/), the Dutch one first (Rijkswaterstaat): fetched by
-- the server and renewed by itself. The same for every boat, no boat data.
CREATE TABLE waterway_sources (
  source        text PRIMARY KEY,
  objects_at    timestamptz,
  notices_at    timestamptz
);

CREATE TABLE waterway_objects (
  source    text NOT NULL,
  ref       text NOT NULL,
  kind      text NOT NULL CHECK (kind IN ('bridge', 'lock')),
  name      text,
  position  geography (Point, 4326) NOT NULL,
  -- registers/register.ts, RegisterDetails
  details   jsonb NOT NULL,
  PRIMARY KEY (source, ref)
);
CREATE INDEX waterway_objects_position ON waterway_objects USING gist (position);

-- Out of service or closed, now or soon: one row for each bridge, lock or chamber a notice names.
CREATE TABLE waterway_closures (
  source   text NOT NULL,
  ref      text NOT NULL,
  -- a lock's chamber; '' the whole object
  part     text NOT NULL DEFAULT '',
  effect   text NOT NULL CHECK (effect IN ('noService', 'closed')),
  from_ts  timestamptz NOT NULL,
  until_ts timestamptz
);
CREATE INDEX waterway_closures_ref ON waterway_closures (source, ref);
