use rand_core::{OsRng, RngCore};
use sqlx::{
    SqlitePool,
    sqlite::{SqliteConnectOptions, SqliteJournalMode, SqlitePoolOptions},
};
use std::{error::Error, path::Path, time::Duration};

pub async fn open(file: &Path) -> Result<SqlitePool, Box<dyn Error>> {
    let options = SqliteConnectOptions::new()
        .filename(file)
        .create_if_missing(true)
        .foreign_keys(true)
        .journal_mode(SqliteJournalMode::Wal)
        .busy_timeout(Duration::from_secs(5));
    let pool = SqlitePoolOptions::new()
        .max_connections(4)
        // SQLite runs in-process. SQLx already checks the worker on return to the pool.
        .test_before_acquire(false)
        .connect_with(options)
        .await?;
    sqlx::migrate::Migrator::new(Path::new("migrations"))
        .await?
        .run(&pool)
        .await?;
    Ok(pool)
}

pub async fn signing_key(db: &SqlitePool) -> Result<Vec<u8>, sqlx::Error> {
    let mut key = [0u8; 32];
    OsRng.fill_bytes(&mut key);
    sqlx::query("INSERT INTO signing_key(id, key_bytes) VALUES(1, ?) ON CONFLICT(id) DO NOTHING")
        .bind(key.as_slice())
        .execute(db)
        .await?;
    sqlx::query_scalar("SELECT key_bytes FROM signing_key WHERE id = 1")
        .fetch_one(db)
        .await
}
