// Append new versions. Keep the SQL in the compiled server so staging a
// release never depends on the checkout or a separate SQL copy step.
export const migrations = [
  // 1. SQLite NOCASE folds ASCII, exactly the alphabet allowed in usernames.
  `CREATE TABLE accounts (
    id TEXT PRIMARY KEY,
    username TEXT NOT NULL UNIQUE COLLATE NOCASE
      CHECK(length(username) BETWEEN 3 AND 20 AND username NOT GLOB '*[^A-Za-z0-9_-]*'),
    display_name TEXT NOT NULL,
    password_hash TEXT NOT NULL,
    role TEXT NOT NULL DEFAULT 'player' CHECK(role IN ('admin','player')),
    status TEXT NOT NULL DEFAULT 'active' CHECK(status IN ('active','suspended','disabled')),
    created_at INTEGER NOT NULL,
    last_login_at INTEGER
  ) STRICT;`,

  // 2. A code can be redeemed once or revoked. Keep the history without
  // retaining the code. Timestamps throughout the database are Unix ms.
  `CREATE TABLE invitations (
    id INTEGER PRIMARY KEY,
    code_hash BLOB NOT NULL UNIQUE CHECK(length(code_hash) = 32),
    created_by TEXT NOT NULL REFERENCES accounts(id),
    created_at INTEGER NOT NULL,
    expires_at INTEGER NOT NULL CHECK(expires_at > created_at),
    used_by TEXT UNIQUE REFERENCES accounts(id),
    used_at INTEGER,
    revoked_at INTEGER,
    CHECK((used_by IS NULL) = (used_at IS NULL)),
    CHECK(used_at IS NULL OR (revoked_at IS NULL AND used_at < expires_at))
  ) STRICT;`,

  // 3. Session IDs identify devices for revocation. Only the independently
  // generated cookie secret authenticates requests. Keep only its digest.
  `CREATE TABLE sessions (
    id TEXT PRIMARY KEY,
    account_id TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
    token_hash BLOB NOT NULL UNIQUE CHECK(length(token_hash) = 32),
    created_at INTEGER NOT NULL,
    last_seen_at INTEGER NOT NULL,
    expires_at INTEGER NOT NULL,
    remembered INTEGER NOT NULL CHECK(remembered IN (0,1))
  ) STRICT;
  CREATE INDEX sessions_by_account ON sessions(account_id);
  CREATE INDEX sessions_by_expiry ON sessions(expires_at);

  CREATE TABLE recovery_codes (
    account_id TEXT PRIMARY KEY REFERENCES accounts(id) ON DELETE CASCADE,
    code_hash BLOB NOT NULL UNIQUE CHECK(length(code_hash) = 32),
    created_by TEXT NOT NULL REFERENCES accounts(id),
    expires_at INTEGER NOT NULL
  ) STRICT;

  CREATE TRIGGER invalidate_credentials AFTER UPDATE OF password_hash, status ON accounts
  WHEN new.password_hash <> old.password_hash OR new.status <> 'active'
  BEGIN
    DELETE FROM sessions WHERE account_id = new.id;
    DELETE FROM recovery_codes WHERE account_id = new.id;
  END;`,

  // 4. Only a completed war is inserted. The UUID is independent of the
  // room, rematches and replay archive. Casual sides have no account link.
  `CREATE TABLE wars (
    id TEXT PRIMARY KEY,
    mode TEXT NOT NULL CHECK(mode IN ('casual','ranked')),
    balance_version INTEGER NOT NULL,
    settings TEXT NOT NULL,
    started_at INTEGER NOT NULL,
    finished_at INTEGER NOT NULL CHECK(finished_at >= started_at),
    rounds INTEGER NOT NULL CHECK(rounds >= 1),
    turns INTEGER NOT NULL CHECK(turns >= 0),
    front INTEGER NOT NULL,
    winner TEXT CHECK(winner IN ('gold','red')),
    reason TEXT NOT NULL CHECK(reason IN ('regicide','capture','sea','draw','stalemate','concession','disconnect')),
    CHECK(CASE reason
      WHEN 'stalemate' THEN winner IS (CASE WHEN front > 0 THEN 'gold' WHEN front < 0 THEN 'red' END)
      WHEN 'draw' THEN winner IS NULL
      ELSE winner IS NOT NULL END)
  ) STRICT;

  CREATE TABLE war_players (
    war_id TEXT NOT NULL REFERENCES wars(id),
    side TEXT NOT NULL CHECK(side IN ('gold','red')),
    account_id TEXT REFERENCES accounts(id),
    rating_before INTEGER,
    rating_after INTEGER,
    statistics TEXT NOT NULL,
    PRIMARY KEY(war_id, side),
    UNIQUE(war_id, account_id),
    CHECK((account_id IS NULL) = (rating_before IS NULL)
      AND (account_id IS NULL) = (rating_after IS NULL))
  ) STRICT;
  CREATE INDEX ranked_history ON war_players(account_id) WHERE account_id IS NOT NULL;

  CREATE TABLE ratings (
    account_id TEXT PRIMARY KEY REFERENCES accounts(id),
    rating INTEGER NOT NULL,
    peak INTEGER NOT NULL CHECK(peak >= rating),
    wins INTEGER NOT NULL CHECK(wins >= 0),
    losses INTEGER NOT NULL CHECK(losses >= 0),
    draws INTEGER NOT NULL CHECK(draws >= 0)
  ) STRICT;`,
];
