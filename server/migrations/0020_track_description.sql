-- A description of a track, written by the owner or crew (empty = none). Survives track rebuilds:
-- a track that disappears hands its text to the track now covering its time (tracks/rebuild.ts),
-- merges join the texts, both parts of a split keep it (tracks/edit.ts).
ALTER TABLE tracks ADD COLUMN description text NOT NULL DEFAULT '';
