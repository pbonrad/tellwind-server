-- Passage notifications (owner's decisions 2026-12-19 and 2026-12-23; notify/passage-alerts.ts): what was last told
-- about the passage under way, { routeId, reverse, level, kinds }: the highest level and every alert sent on it. NULL:
-- none (not under way, no destination, or not looked at yet).
ALTER TABLE boat_alerts ADD COLUMN passage jsonb;
