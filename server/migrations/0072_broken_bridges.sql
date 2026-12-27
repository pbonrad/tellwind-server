-- A bridge out of order is one that opens, not a fixed one (registers/netherlands.ts, 2026-12-27): the registers are read again at
-- once instead of within a week; routes and tracks past a bridge that changed are then looked at again (storeObjects).
UPDATE waterway_sources SET objects_at = 'epoch';
