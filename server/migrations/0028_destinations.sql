-- Release 0.15: where the boat is bound for, always an end of one of its planned routes. Kept as history
-- (a later release must know, also for past tracks, when the boat was bound for where); one open row per boat.
CREATE TABLE boat_destinations (
  id         bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  boat_id    bigint NOT NULL REFERENCES boats (id) ON DELETE CASCADE,
  -- an open destination always has its route: deleting the route ends it first (planned/routes.ts deleteRoute)
  route_id   bigint REFERENCES planned_routes (id) ON DELETE SET NULL,
  -- sailed from the route's end to its start
  reverse    boolean NOT NULL,
  -- the end's position and name, taken over for good when the destination ends (while open the route's count)
  position   geography (Point, 4326) NOT NULL,
  place      jsonb,
  set_at     timestamptz NOT NULL DEFAULT now(),
  -- the boat's newest fix when it was set: what came after decides about the arrival (data may arrive late)
  fix_ts     timestamptz NOT NULL,
  ended_at   timestamptz,
  outcome    text CHECK (outcome IN ('arrived', 'replaced', 'removed')),
  CHECK ((ended_at IS NULL) = (outcome IS NULL))
);
CREATE UNIQUE INDEX boat_destinations_open ON boat_destinations (boat_id) WHERE ended_at IS NULL;
CREATE INDEX boat_destinations_boat ON boat_destinations (boat_id, set_at);
CREATE INDEX boat_destinations_route ON boat_destinations (route_id);
