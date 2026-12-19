CREATE TABLE metrics (
    server_key TEXT NOT NULL,
    profile TEXT NOT NULL,
    at INTEGER NOT NULL,
    cpu REAL,
    memory REAL,
    tps REAL,
    mspt REAL,
    PRIMARY KEY (server_key, profile, at)
) WITHOUT ROWID;
CREATE INDEX metrics_age ON metrics(at);
