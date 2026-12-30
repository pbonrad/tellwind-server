-- What the ships' lanes a planned route crosses really are, and deep-water routes (seamap/ship-routes.ts, owner's decisions 2026-12-30):
-- `lanes` gets a scheme's `name` and details {route: scheme | shipping | deep | null}. Every route is looked at again.
UPDATE planned_routes SET features_checked_at = NULL;
