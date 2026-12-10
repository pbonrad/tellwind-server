-- Release 0.14: Web Push (notify/push.ts). Browsers that asked for notifications, per boat: owner and crew
-- (user_id) or visitors of a share link (share_link_id), each with the kinds of events they chose.
CREATE TABLE push_subscriptions (
  id             bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  boat_id        bigint NOT NULL REFERENCES boats (id) ON DELETE CASCADE,
  user_id        bigint REFERENCES users (id) ON DELETE CASCADE,
  share_link_id  bigint REFERENCES share_links (id) ON DELETE CASCADE,
  -- the push service's URL and the browser's keys (PushSubscription.toJSON())
  endpoint       text NOT NULL,
  p256dh         text NOT NULL,
  auth           text NOT NULL,
  -- the address the browser subscribed at (VAPID subject when it is https)
  origin         text NOT NULL,
  -- the NotifyKind values chosen
  events         text[] NOT NULL,
  created_at     timestamptz NOT NULL DEFAULT now(),
  last_ok_at     timestamptz,
  CHECK ((user_id IS NULL) <> (share_link_id IS NULL))
);
CREATE UNIQUE INDEX push_subscriptions_user ON push_subscriptions (boat_id, endpoint) WHERE user_id IS NOT NULL;
CREATE UNIQUE INDEX push_subscriptions_share ON push_subscriptions (share_link_id, endpoint) WHERE share_link_id IS NOT NULL;

-- Server-wide values made at first need, e.g. the VAPID key pair ('vapid').
CREATE TABLE server_settings (
  name   text PRIMARY KEY,
  value  jsonb NOT NULL
);
