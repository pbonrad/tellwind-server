-- A finished track's Sail index beside its level (owner's decision 2026-12-20: in every track list, as on a route):
-- the share of the way neither upwind (against the course made good) nor with too little wind, and the metres
-- behind it; NULL without a level or any wind. Worked out by the worker with the level (tracks/levels.ts).
-- `sail_rated` false: stored before the Sail index (and before the rating measured the wind against the course made
-- good), so the worker works the row out again; the lists keep its level meanwhile.
ALTER TABLE track_levels
  ADD COLUMN sail_index   real CHECK (sail_index BETWEEN 0 AND 1),
  ADD COLUMN upwind_m     real,
  ADD COLUMN light_wind_m real,
  ADD COLUMN sail_rated   boolean NOT NULL DEFAULT false;
