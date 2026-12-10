-- Release 0.14: notifications.
--
-- What was last notified per boat (notify/watch.ts): events are changes against this, so a restart or a
-- short upload gap never repeats one. No row = not looked at yet (the first look only records the state).
CREATE TABLE boat_alerts (
  boat_id      bigint PRIMARY KEY REFERENCES boats (id) ON DELETE CASCADE,
  -- false once "offline" was sent; "online" is sent only after that
  online       boolean NOT NULL,
  -- under way as notified ("departed" sent), false after "arrived"; NULL = no position yet
  moving       boolean,
  -- batteries notified as low (`electrical.batteries.<id>`), until they are charged again
  battery_low  text[] NOT NULL DEFAULT '{}',
  -- the weather warning episode notified last (release 0.14, weather/warnings.ts)
  weather      jsonb,
  updated_at   timestamptz NOT NULL DEFAULT now()
);

-- The owner's choice of events for the server channels (NOTIFY_URLS); NULL = the defaults.
ALTER TABLE boats ADD COLUMN notify_events jsonb;
-- Weather warning thresholds ({gustKn, thunder}); NULL = the defaults.
ALTER TABLE boats ADD COLUMN weather_alert jsonb;
