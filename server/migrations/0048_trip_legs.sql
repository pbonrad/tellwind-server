-- Planned trips (owner's decisions 2026-12-23): the planned routes a trip is made of, in the order to be sailed, each in
-- one direction. Order only, no days. Which legs were sailed is worked out from the trip's tracks when asked
-- (trips/legs.ts), never stored. A deleted route takes its legs along.
CREATE TABLE trip_legs (
  boat_id   bigint NOT NULL REFERENCES boats (id) ON DELETE CASCADE,
  trip_id   bigint NOT NULL REFERENCES trips (id) ON DELETE CASCADE,
  -- only the order counts: a deleted route leaves a hole
  position  integer NOT NULL,
  route_id  bigint NOT NULL REFERENCES planned_routes (id) ON DELETE CASCADE,
  -- sailed from the route's end to its start
  reverse   boolean NOT NULL,
  PRIMARY KEY (trip_id, position)
);
CREATE INDEX trip_legs_boat_idx ON trip_legs (boat_id);
CREATE INDEX trip_legs_route_idx ON trip_legs (route_id);

-- Whether visitors of a trip's link see its planned legs: off unless the owner or crew chooses it, also for existing links.
ALTER TABLE share_links ADD COLUMN show_plan boolean NOT NULL DEFAULT false;
