CREATE TABLE users (
    id INTEGER PRIMARY KEY,
    username TEXT NOT NULL UNIQUE,
    email TEXT UNIQUE COLLATE NOCASE,
    password_hash TEXT NOT NULL,
    role TEXT NOT NULL DEFAULT 'USER' CHECK (role IN ('ADMIN', 'USER')),
    active INTEGER NOT NULL DEFAULT 1 CHECK (active IN (0, 1)),
    all_servers INTEGER NOT NULL DEFAULT 0 CHECK (all_servers IN (0, 1)),
    server_access TEXT NOT NULL DEFAULT '[]' CHECK (json_type(server_access) = 'array'),
    created_at INTEGER NOT NULL DEFAULT (unixepoch())
);

CREATE TABLE sessions (
    refresh_hash TEXT PRIMARY KEY NOT NULL,
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    expires_at INTEGER NOT NULL
);
CREATE INDEX sessions_by_user ON sessions(user_id);
CREATE INDEX sessions_by_expiry ON sessions(expires_at);

CREATE TABLE signing_key (
    id INTEGER PRIMARY KEY CHECK (id = 1),
    key_bytes BLOB NOT NULL CHECK (length(key_bytes) = 32)
);
