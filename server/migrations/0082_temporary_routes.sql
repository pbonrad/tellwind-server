-- A route made by changing the destination under way (planned/sail-to.ts): it starts at sea, so it goes once it is no destination
-- any more and the boat's instruments don't follow it, unless somebody keeps it. Not in the list of routes until then.
ALTER TABLE planned_routes ADD COLUMN temporary boolean NOT NULL DEFAULT false;
