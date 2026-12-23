-- Release 0.26: routes kept the same in Tellwind and in the boat's Signal K, and the course followed on board.
ALTER TABLE planned_routes
  -- the route's id on board (Resources API), the same on both sides
  ADD COLUMN signalk_id uuid NOT NULL DEFAULT gen_random_uuid(),
  -- the Signal K plugin that stores it; NULL = Tellwind's own, provided on board by signalk-tellwind
  ADD COLUMN signalk_provider text;
CREATE UNIQUE INDEX planned_routes_signalk_id ON planned_routes (boat_id, signalk_id);
ALTER TABLE planned_routes DROP CONSTRAINT planned_routes_source_check;
ALTER TABLE planned_routes ADD CONSTRAINT planned_routes_source_check CHECK (source IN ('file', 'track', 'signalk'));

-- Routes deleted in Tellwind: they must not come back from the boat, and another provider's is deleted there too
-- (owner's decision), which the plugin confirms.
CREATE TABLE route_deletions (
  boat_id          bigint NOT NULL REFERENCES boats (id) ON DELETE CASCADE,
  signalk_id       uuid NOT NULL,
  signalk_provider text,
  deleted_at       timestamptz NOT NULL DEFAULT now(),
  confirmed_at     timestamptz,
  PRIMARY KEY (boat_id, signalk_id)
);

-- One row per boat: what Signal K follows now (the last report only, no history), and the command to start or stop
-- a course. A command is only valid for a short time (planned/course.ts), whatever happens to the row.
CREATE TABLE boat_course (
  boat_id      bigint PRIMARY KEY REFERENCES boats (id) ON DELETE CASCADE,
  -- the plugin's last request for the plan or report: whether the boat can be reached
  seen_at      timestamptz NOT NULL,
  report       jsonb,
  reported_at  timestamptz,
  command      jsonb,
  command_at   timestamptz,
  result       text,
  result_at    timestamptz
);
