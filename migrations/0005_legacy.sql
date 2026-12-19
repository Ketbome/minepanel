ALTER TABLE users ADD COLUMN permissions TEXT NOT NULL DEFAULT '{}' CHECK(json_type(permissions)='object');

-- Imported provider configurations stay encrypted and disconnected until reviewed.
CREATE TABLE integration_records (
    source TEXT NOT NULL,
    source_id INTEGER NOT NULL,
    owner_id INTEGER,
    sealed BLOB NOT NULL,
    PRIMARY KEY (source, source_id)
) WITHOUT ROWID;

-- SQLite needs a table rebuild to extend the original kind constraint.
CREATE TABLE schedules_new (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    server_id TEXT NOT NULL,
    server_key TEXT NOT NULL,
    kind TEXT NOT NULL CHECK(kind IN ('backup','start','stop','restart','command','announce')),
    next_at INTEGER NOT NULL,
    minutes INTEGER NOT NULL CHECK(minutes BETWEEN 0 AND 525600),
    keep INTEGER NOT NULL CHECK(keep BETWEEN 0 AND 100),
    stop_for_backup INTEGER NOT NULL DEFAULT 0,
    enabled INTEGER NOT NULL DEFAULT 1,
    running INTEGER NOT NULL DEFAULT 0,
    last_at INTEGER,
    result TEXT,
    message TEXT,
    name TEXT,
    cron TEXT,
    timezone TEXT NOT NULL DEFAULT 'UTC',
    payload TEXT,
    announcement_index INTEGER NOT NULL DEFAULT 0,
    previously_enabled INTEGER
);
INSERT INTO schedules_new(id,server_id,server_key,kind,next_at,minutes,keep,stop_for_backup,enabled,running,last_at,result,message)
SELECT id,server_id,server_key,kind,next_at,minutes,keep,stop_for_backup,enabled,running,last_at,result,message FROM schedules;
-- Never reuse a deleted task ID that may still identify a backup.
UPDATE sqlite_sequence SET seq = max(seq,coalesce((SELECT seq FROM sqlite_sequence WHERE name='schedules'),0))
WHERE name='schedules_new';
DROP TABLE schedules;
ALTER TABLE schedules_new RENAME TO schedules;
CREATE INDEX schedules_due ON schedules(next_at) WHERE enabled=1 AND running=0;
CREATE INDEX schedules_server ON schedules(server_id,server_key);
