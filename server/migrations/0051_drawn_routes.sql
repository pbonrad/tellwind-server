-- Routes drawn on the map (creator "Tellwind"), beside those from files, tracks and the boat's Signal K.
ALTER TABLE planned_routes DROP CONSTRAINT planned_routes_source_check;
ALTER TABLE planned_routes ADD CONSTRAINT planned_routes_source_check CHECK (source IN ('file', 'track', 'signalk', 'drawn'));
