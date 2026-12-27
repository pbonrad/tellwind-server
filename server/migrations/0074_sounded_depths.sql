-- Which depths of a route come from official soundings (seascape/along.ts, unsureAt, 2026-12-27): a short shallow stretch at a harbour that only a
-- survey shows is no alarm. Routes are worked out again, and keep the depths and the alarm they have until then.
ALTER TABLE route_depths ADD COLUMN sounded boolean[] NOT NULL DEFAULT '{}';
UPDATE route_depths SET retry_at = now();
