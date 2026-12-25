-- Release 0.34: planned routes are looked at again: a fixed span beside one that opens is no longer "too low"
-- (seamap/features.ts, merge), and land by a lock's gate or under a bridge over a canal is none (seamap/land.ts).
UPDATE planned_routes SET features_checked_at = NULL;
