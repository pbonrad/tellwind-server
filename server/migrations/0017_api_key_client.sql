-- The client that last uploaded with a key: its User-Agent (e.g. `signalk-tellwind/0.2.3`, a
-- tracker app's name and version), at most 200 printable characters; shown in Settings.
ALTER TABLE api_keys ADD COLUMN client text CHECK (char_length(client) <= 200);
