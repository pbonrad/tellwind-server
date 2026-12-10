-- Release 0.15: planned routes, imported from other tools (Navionics, any GPX …) or saved from a track.
-- They have no times: a line with two ends that can be sailed in both directions.
CREATE TABLE planned_routes (
  id                  bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  boat_id             bigint NOT NULL REFERENCES boats (id) ON DELETE CASCADE,
  -- the route's own name in the file, or typed by a user (name_edited: a newer file no longer changes it)
  name                text,
  name_edited         boolean NOT NULL DEFAULT false,
  geom                geography (LineString, 4326) NOT NULL,
  point_count         integer NOT NULL,
  distance_m          double precision NOT NULL,
  start_position      geography (Point, 4326) NOT NULL,
  end_position        geography (Point, 4326) NOT NULL,
  -- places as for tracks (tracks/geocode.ts): *_key = rounded coordinates looked up, *_edited = typed by a user
  start_place         jsonb,
  start_place_key     text,
  start_place_edited  boolean NOT NULL DEFAULT false,
  end_place           jsonb,
  end_place_key       text,
  end_place_edited    boolean NOT NULL DEFAULT false,
  -- the app that made it (GPX `creator`, e.g. "Navionics Boating App")
  creator             text,
  source              text NOT NULL CHECK (source IN ('file', 'track')),
  file_name           text,
  -- creator + the route's own <time>: Navionics keeps it when a route is edited, so a newer file updates the route
  external_key        text,
  -- hash of the line: the same route is stored once
  geom_hash           text NOT NULL,
  created_at          timestamptz NOT NULL DEFAULT now(),
  updated_at          timestamptz NOT NULL DEFAULT now(),
  UNIQUE (boat_id, geom_hash),
  UNIQUE (boat_id, external_key)
);
