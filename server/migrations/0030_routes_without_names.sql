-- Release 0.15 (owner's decision): a route is named by its ends, like a track (start → end, places from reverse
-- geocoding, editable); neither the route's own name in its file nor the file's name is kept.
ALTER TABLE planned_routes DROP COLUMN name, DROP COLUMN name_edited, DROP COLUMN file_name;
