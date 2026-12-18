-- Release 0.23: a notification when the boat crosses a border (owner's wish 2026-12-18; notify/watch.ts). The country
-- the boat was last in (ISO 3166-1 alpha-2, international waters leave it as it was; NULL: not known yet) and when the
-- last crossing was notified (a boat on a border river may flip between two countries: quiet for a while after one).
ALTER TABLE boat_alerts ADD COLUMN country text;
ALTER TABLE boat_alerts ADD COLUMN border_notified_at timestamptz;
