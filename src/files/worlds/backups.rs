use super::*;
use rand_core::{OsRng, RngCore};
use serde::Serialize;
use std::time::{SystemTime, UNIX_EPOCH};

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Backup {
    id: String,
    world: String,
    created_at: u64,
    size: u64,
    task_id: i64,
    sha256: String,
}

// The name and the ZIP are published together by one rename. No second index to recover.
fn parse(name: &str, size: u64) -> Option<Backup> {
    let mut parts = name.strip_suffix(".zip")?.splitn(5, '-');
    let created_at = parts.next()?.parse::<u64>().ok()?;
    let task_id = parts.next()?.parse::<i64>().ok()?;
    let nonce = parts.next()?;
    let sha256 = parts.next()?;
    let world = parts.next()?;
    if !valid_level(world)
        || nonce.len() != 16
        || sha256.len() != 64
        || !nonce
            .bytes()
            .chain(sha256.bytes())
            .all(|b| b.is_ascii_hexdigit())
    {
        return None;
    }
    Some(Backup {
        id: name.into(),
        world: world.into(),
        created_at,
        size,
        task_id,
        sha256: sha256.into(),
    })
}

fn directory(s: &Server) -> ApiResult<PathBuf> {
    let dir = s.profile_path("backups");
    if metadata(&dir)?.is_some_and(|m| !m.is_dir()) {
        return Err(ApiError::Protected);
    }
    Ok(dir)
}

fn catalog(s: &Server) -> ApiResult<Vec<Backup>> {
    let dir = directory(s)?;
    let mut items = Vec::new();
    if dir.is_dir() {
        for item in fs::read_dir(dir)? {
            let item = item?;
            let Ok(name) = item.file_name().into_string() else {
                continue;
            };
            if let Some(meta) = metadata(&item.path())?
                && meta.is_file()
                && let Some(backup) = parse(&name, meta.len())
            {
                items.push(backup);
            }
        }
    }
    items.sort_by_key(|b| std::cmp::Reverse(b.created_at));
    Ok(items)
}

fn digest(file: &mut File) -> ApiResult<String> {
    let mut hash = Sha256::new();
    io::copy(file, &mut hash)?;
    file.rewind()?;
    Ok(hex::encode(hash.finalize()))
}

fn verified(s: &Server, id: &str) -> ApiResult<File> {
    let backup = parse(id, 0).ok_or(ApiError::Invalid)?;
    let path = resolve(&directory(s)?, id)?;
    if !path.is_file() {
        return Err(ApiError::FileMissing);
    }
    let mut file = File::open(path)?;
    if file.metadata()?.len() > package::ZIP_LIMIT || digest(&mut file)? != backup.sha256 {
        return Err(ApiError::CorruptBackup);
    }
    Ok(file)
}

fn create(s: &Server, world: &str, task_id: i64, keep: usize) -> ApiResult<Backup> {
    if !real_dir(&s.dir) || !valid_level(world) {
        return Err(ApiError::InvalidWorld);
    }
    let folder = root(s)?.join(world);
    if !generated(&folder)?
        || metadata(&folder.join("db"))?.is_some_and(|m| m.is_dir())
            != (s.spec.edition == Edition::Bedrock)
    {
        return Err(ApiError::InvalidWorld);
    }
    let dir = directory(s)?;
    if !dir.exists() {
        fs::create_dir(&dir)?;
    }
    let temp = NamedTempFile::new_in(&dir)?;
    let mut zip = package::write_zip(s, world, temp.reopen()?)?;
    zip.sync_all()?;
    let hash = digest(&mut zip)?;
    let size = zip.metadata()?.len();
    drop(zip);
    let millis = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_err(|_| ApiError::Internal)?
        .as_millis();
    let id = format!(
        "{millis}-{task_id}-{:016x}-{hash}-{world}.zip",
        OsRng.next_u64()
    );
    let backup = parse(&id, size).ok_or(ApiError::InvalidWorld)?;
    temp.persist_noclobber(dir.join(&id)).map_err(|e| e.error)?;
    // Retention is limited to past runs of this task for this world, never manual copies.
    if task_id > 0 && keep > 0 {
        for old in catalog(s)?
            .into_iter()
            .filter(|b| b.task_id == task_id && b.world == world && b.id != id)
            .skip(keep - 1)
        {
            fs::remove_file(dir.join(old.id))?;
        }
    }
    Ok(backup)
}

pub(crate) fn before_update(s: &Server) -> ApiResult<bool> {
    let base = root(s)?;
    let world = current(s)?;
    if !generated(&base.join(&world))? {
        return Ok(false);
    }
    create(s, &world, 0, 0)?;
    Ok(true)
}

pub(crate) async fn scheduled(
    op: &Operation,
    task_id: i64,
    keep: usize,
    allow_stop: bool,
) -> ApiResult<()> {
    let s = &op.server;
    if !real_dir(&s.dir) {
        return Err(ApiError::Protected);
    }
    let base = root(s)?;
    let world = current(s)?;
    if !generated(&base.join(&world))? {
        return Err(ApiError::InvalidWorld);
    }
    let stopped = docker::stop_for_backup(s, allow_stop).await?;
    let server = s.clone();
    let result = tokio::task::spawn_blocking(move || create(&server, &world, task_id, keep)).await;
    if let Some(id) = stopped {
        docker::resume_after_backup(s, &id)
            .await
            .map_err(|_| ApiError::ResumeFailed)?;
    }
    result.map_err(|_| ApiError::Internal)??;
    Ok(())
}

pub async fn list(op: Operation) -> ApiResult<Json<Vec<Backup>>> {
    disk(op, false, |s| Ok(Json(catalog(s)?))).await
}

#[derive(Deserialize)]
#[serde(tag = "action", rename_all = "camelCase", deny_unknown_fields)]
pub enum BackupChange {
    Create {
        world: String,
    },
    Restore {
        id: String,
        name: String,
        select: bool,
    },
    Archive {
        id: String,
        confirm: String,
    },
}

fn restore(s: &Server, id: &str, name: String, select: bool) -> ApiResult<()> {
    if !valid_level(&name) {
        return Err(ApiError::InvalidWorld);
    }
    package::unpack(s, &name, verified(s, id)?)?;
    if select {
        let _ = change_level(s, Change::Select { name })?;
    }
    Ok(())
}

pub async fn change(op: Operation, Json(action): Json<BackupChange>) -> ApiResult<Json<Value>> {
    let stopped = !matches!(action, BackupChange::Archive { .. });
    disk(op, stopped, move |s| {
        match action {
            BackupChange::Create { world } => return Ok(Json(json!(create(s, &world, 0, 0)?))),
            BackupChange::Restore { id, name, select } => restore(s, &id, name, select)?,
            BackupChange::Archive { id, confirm } if id == confirm && parse(&id, 0).is_some() => {
                let path = resolve(&directory(s)?, &id)?;
                if !path.is_file() {
                    return Err(ApiError::FileMissing);
                }
                archive(s, &path)?;
            }
            _ => return Err(ApiError::Invalid),
        }
        Ok(Json(json!({"ok":true})))
    })
    .await
}

#[derive(Deserialize)]
pub struct Download {
    id: String,
}

pub async fn download(op: Operation, Query(query): Query<Download>) -> ApiResult<Response> {
    disk(op, false, move |s| {
        attachment(verified(s, &query.id)?, "application/zip")
    })
    .await
}

#[cfg(test)]
mod tests;
