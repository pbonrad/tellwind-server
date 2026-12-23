-- Release 0.29: tracks the boat's Signal K recorded (its Track API), looked for on request and imported by choice.

-- One row per boat: the last search. `gaps` = the times without records when it was asked: [{from, to}], from null = since
-- the beginning; the plugin finds it in its plan (planned/signalk.ts) until done_at is set.
CREATE TABLE track_requests (
  boat_id       bigint PRIMARY KEY REFERENCES boats (id) ON DELETE CASCADE,
  id            uuid NOT NULL DEFAULT gen_random_uuid(),
  gaps          jsonb NOT NULL,
  requested_at  timestamptz NOT NULL DEFAULT now(),
  done_at       timestamptz,
  problem       text,
  received      integer NOT NULL DEFAULT 0
);

-- What the boat answered, apart from `records`: only an import makes records of it. Goes with its search, after 7 days.
CREATE TABLE track_request_points (
  boat_id  bigint NOT NULL REFERENCES track_requests (boat_id) ON DELETE CASCADE,
  ts       timestamptz NOT NULL,
  lon      double precision NOT NULL,
  lat      double precision NOT NULL,
  PRIMARY KEY (boat_id, ts)
);

-- The plugin answers such searches (0.6.0 or newer).
ALTER TABLE boat_course ADD COLUMN can_send_tracks boolean NOT NULL DEFAULT false;
