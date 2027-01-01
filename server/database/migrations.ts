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
];
