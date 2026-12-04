-- Crew: users who see a boat besides its owner (boats.user_id). Crew may do everything except the
-- owner's things (boat name, API key, imports, crew and invites).

CREATE TABLE boat_crew (
  boat_id    bigint NOT NULL REFERENCES boats (id) ON DELETE CASCADE,
  user_id    bigint NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  added_at   timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (boat_id, user_id)
);
CREATE INDEX boat_crew_user_idx ON boat_crew (user_id);

-- Invite links. Only the SHA-256 of the token is stored (an invite opens an account, so unlike a
-- share link it is shown once). Used once: accepting deletes it; withdrawn = deleted too.
CREATE TABLE invites (
  id          bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  boat_id     bigint NOT NULL REFERENCES boats (id) ON DELETE CASCADE,
  token_hash  bytea NOT NULL UNIQUE,
  -- for whom, so the owner can tell open invites apart ("Anna")
  note        text,
  created_by  bigint REFERENCES users (id) ON DELETE SET NULL,
  created_at  timestamptz NOT NULL DEFAULT now(),
  expires_at  timestamptz NOT NULL
);
CREATE INDEX invites_boat_idx ON invites (boat_id);

-- Deactivated accounts can't log in; their sessions are ended when deactivated.
ALTER TABLE users ADD COLUMN disabled_at timestamptz;
