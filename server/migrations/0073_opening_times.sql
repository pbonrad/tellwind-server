-- Opening times of bridges and locks from official registers (0.37, registers/hours.ts). Many share one schedule, so it has a table of its
-- own; a bridge or lock names its schedule in waterway_objects.details ("hours"). `hours` is `Hours` in registers/hours.ts, in the local time of `zone`.
CREATE TABLE waterway_schedules (
  source text  NOT NULL,
  ref    text  NOT NULL,
  zone   text  NOT NULL,
  hours  jsonb NOT NULL,
  PRIMARY KEY (source, ref)
);
ALTER TABLE waterway_sources ADD COLUMN schedules_at timestamptz;
-- the registers are read again at once, for the schedules' names and the VHF channels
UPDATE waterway_sources SET objects_at = 'epoch';
