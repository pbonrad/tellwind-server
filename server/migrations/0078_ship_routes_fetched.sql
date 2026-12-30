-- Ships' routes the server fetches itself, as their licence keeps them out of the image (seamap/helcom.ts, owner's decision 2026-12-30:
-- the Baltic, from HELCOM). One row for each source, the same for every boat, no boat data. data: ShipRoutes (seamap/ship-routes.ts).
CREATE TABLE ship_routes (
  source      text PRIMARY KEY,
  fetched_at  timestamptz NOT NULL,
  data        jsonb NOT NULL
);
