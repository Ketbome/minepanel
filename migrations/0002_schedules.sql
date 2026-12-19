CREATE TABLE schedules (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    server_id TEXT NOT NULL,
    server_key TEXT NOT NULL,
    kind TEXT NOT NULL CHECK (kind IN ('backup','start','stop','restart')),
    next_at INTEGER NOT NULL,
    minutes INTEGER NOT NULL CHECK (minutes BETWEEN 0 AND 525600),
    keep INTEGER NOT NULL CHECK (keep BETWEEN 0 AND 100),
    stop_for_backup INTEGER NOT NULL DEFAULT 0,
    enabled INTEGER NOT NULL DEFAULT 1,
    running INTEGER NOT NULL DEFAULT 0,
    last_at INTEGER,
    result TEXT,
    message TEXT
);
CREATE INDEX schedules_due ON schedules(next_at) WHERE enabled=1 AND running=0;
CREATE INDEX schedules_server ON schedules(server_id, server_key);
