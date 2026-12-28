-- Too little water beside a route in a detailed survey gets a second look in finer depth tiles (seascape/along.ts, 2026-12-28): a pier 30 m beside the
-- line is no water that falls dry on it. Routes are worked out again, and keep the depths they have until then.
UPDATE route_depths SET retry_at = now();
