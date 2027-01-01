-- "Now bound for …" (owner's decision 2027-01-01; notify/bound.ts): where the boat was said to be bound for on this passage, { place: { place,
-- position } | null }, so that only another place is news. NULL: not under way, or not looked at yet.
ALTER TABLE boat_alerts ADD COLUMN bound jsonb;
