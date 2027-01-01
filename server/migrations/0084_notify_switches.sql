-- Two switches instead of eleven boxes (owner's decision 2027-01-01; notify/events.ts `SWITCH_OF`): passages and boat. A switch is on where at least one
-- of its kinds was. Visitors of a share link have no choice: theirs stay empty, the subscription itself is the switch.
ALTER TABLE push_subscriptions ADD COLUMN switches text[] NOT NULL DEFAULT '{}';
UPDATE push_subscriptions SET switches = array_remove(ARRAY[
    CASE WHEN events && ARRAY['departed', 'passageOutlook', 'passageWorse', 'boundFor', 'noDestination', 'borderCrossed', 'arrived'] THEN 'passages' END,
    CASE WHEN events && ARRAY['offline', 'online', 'batteryLow', 'weather'] THEN 'boat' END
  ], NULL) WHERE user_id IS NOT NULL;
-- nothing was ticked: that is off
DELETE FROM push_subscriptions WHERE user_id IS NOT NULL AND switches = '{}';
ALTER TABLE push_subscriptions DROP COLUMN events;

-- the server channels; NULL: both on. Kinds never set were on, but for the four added later
ALTER TABLE boats ADD COLUMN notify_switches jsonb;
UPDATE boats SET notify_switches = jsonb_build_object(
    'passages', coalesce((notify_events->>'departed')::boolean, true) OR coalesce((notify_events->>'arrived')::boolean, true)
      OR coalesce((notify_events->>'noDestination')::boolean, true) OR coalesce((notify_events->>'passageOutlook')::boolean, false)
      OR coalesce((notify_events->>'passageWorse')::boolean, false) OR coalesce((notify_events->>'boundFor')::boolean, false)
      OR coalesce((notify_events->>'borderCrossed')::boolean, false),
    'boat', coalesce((notify_events->>'offline')::boolean, true) OR coalesce((notify_events->>'online')::boolean, true)
      OR coalesce((notify_events->>'batteryLow')::boolean, true) OR coalesce((notify_events->>'weather')::boolean, true)
  ) WHERE notify_events IS NOT NULL;
ALTER TABLE boats DROP COLUMN notify_events;
