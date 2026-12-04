-- Display units chosen by the user (speed, wind, distance, depth, temperature, pressure); NULL =
-- the default (knots, nautical miles, metres, °C, hPa). Values are stored in SI units regardless:
-- this only decides how the web app shows them.
ALTER TABLE users ADD COLUMN units jsonb;
