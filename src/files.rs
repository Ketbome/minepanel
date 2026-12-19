pub mod extensions;
pub mod modpacks;
pub mod modrinth;
pub mod worlds;

use crate::{
    docker,
    error::{ApiError, ApiResult},
    servers::{Operation, Server, real_dir},
};
use axum::{
    Json,
    body::Body,
    extract::Query,
    http::header,
    response::{IntoResponse, Response},
};
use http_body_util::BodyExt;
use serde::Deserialize;
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use std::{
    fs::{self, File, Metadata},
    io::{self, Read, Seek},
    path::{Path, PathBuf},
};
use tempfile::NamedTempFile;
use tokio::io::AsyncWriteExt;
use tokio_util::io::ReaderStream;

const FILE_LIMIT: u64 = 64 * 1024 * 1024;
const EDIT_LIMIT: u64 = 1024 * 1024;

// Keep the operation guard in the worker, including when a client disconnects.
pub(crate) async fn disk<T: Send + 'static>(
    op: Operation,
    stopped: bool,
    work: impl FnOnce(&Server) -> ApiResult<T> + Send + 'static,
) -> ApiResult<T> {
    if stopped {
        docker::require_stopped(&op.server).await?;
    }
    tokio::task::spawn_blocking(move || {
        let op = op;
        if !real_dir(&op.server.dir) {
            return Err(ApiError::Protected);
        }
        work(&op.server)
    })
    .await
    .map_err(|_| ApiError::Internal)?
}

fn valid_name(name: &str) -> bool {
    let base = name
        .split('.')
        .next()
        .unwrap_or("")
        .trim_end()
        .to_ascii_uppercase();
    !name.is_empty()
        && name.len() <= 255
        && !name.ends_with([' ', '.'])
        && !name.contains(['/', '\\', ':', '*', '?', '"', '<', '>', '|', '~'])
        && !name.chars().any(char::is_control)
        && !matches!(
            base.as_str(),
            "CON" | "AUX" | "PRN" | "NUL" | "CONIN$" | "CONOUT$"
        )
        && !((base.starts_with("COM") || base.starts_with("LPT"))
            && base.chars().count() == 4
            && base.ends_with(|c: char| c.is_ascii_digit() || "¹²³".contains(c)))
}

fn validate(path: &str) -> ApiResult<()> {
    if path.len() > 1024 || path.split('/').count() > 40 || !path.split('/').all(valid_name) {
        return Err(ApiError::Invalid);
    }
    Ok(())
}

#[cfg(windows)]
fn hard_link(path: &Path) -> io::Result<bool> {
    use std::os::windows::{fs::OpenOptionsExt, io::AsRawHandle};
    use windows_sys::Win32::Storage::FileSystem::{
        BY_HANDLE_FILE_INFORMATION, GetFileInformationByHandle,
    };
    let file = File::options().access_mode(0).open(path)?;
    let mut info = BY_HANDLE_FILE_INFORMATION::default();
    // SAFETY: the handle stays open for this call and info is a writable output buffer.
    if unsafe { GetFileInformationByHandle(file.as_raw_handle(), &mut info) } == 0 {
        return Err(io::Error::last_os_error());
    }
    Ok(info.nNumberOfLinks != 1)
}

pub(crate) fn metadata(path: &Path) -> ApiResult<Option<Metadata>> {
    let meta = match fs::symlink_metadata(path) {
        Ok(meta) => meta,
        Err(e) if e.kind() == io::ErrorKind::NotFound => return Ok(None),
        Err(e) => return Err(e.into()),
    };
    #[cfg(windows)]
    {
        use std::os::windows::fs::MetadataExt;
        if meta.file_attributes() & 0x400 != 0 || (meta.is_file() && hard_link(path)?) {
            return Err(ApiError::Protected);
        }
    }
    #[cfg(unix)]
    if meta.is_file() && std::os::unix::fs::MetadataExt::nlink(&meta) > 1 {
        return Err(ApiError::Protected);
    }
    if !meta.is_dir() && !meta.is_file() {
        return Err(ApiError::Protected);
    }
    Ok(Some(meta))
}

// Only the last component may be absent. Never follow a link, even inside the mount.
pub(crate) fn resolve(root: &Path, relative: &str) -> ApiResult<PathBuf> {
    validate(relative)?;
    let mut path = root.to_path_buf();
    for part in relative.split('/') {
        if !metadata(&path)?.is_some_and(|m| m.is_dir()) {
            return Err(ApiError::FileMissing);
        }
        path.push(part);
    }
    metadata(&path)?;
    Ok(path)
}

fn protected(server: &Server, path: &str, active: &str) -> ApiResult<bool> {
    let first = path.split('/').next().unwrap_or_default();
    Ok(first.eq_ignore_ascii_case("eula.txt")
        || (docker::native_libraries(server) && first.eq_ignore_ascii_case("libraries"))
        || worlds::protected(server, first, active)?)
}

fn writable(server: &Server, path: &str) -> ApiResult<PathBuf> {
    let target = resolve(&server.data_dir(), path)?;
    if protected(server, path, &worlds::current(server)?)? {
        return Err(ApiError::Protected);
    }
    Ok(target)
}

fn archive(server: &Server, path: &Path) -> ApiResult<()> {
    let trash = tempfile::Builder::new()
        .prefix(".trash-")
        .tempdir_in(&server.dir)?;
    fs::rename(
        path,
        trash
            .path()
            .join(path.file_name().ok_or(ApiError::Invalid)?),
    )?;
    let _ = trash.keep();
    Ok(())
}

#[derive(Deserialize)]
pub struct Location {
    #[serde(default)]
    path: String,
    revision: Option<String>,
}

pub async fn list(op: Operation, Query(loc): Query<Location>) -> ApiResult<Json<Value>> {
    disk(op, false, move |s| {
        let root = s.data_dir();
        let dir = if loc.path.is_empty() {
            if metadata(&root)?.is_none() {
                return Ok(Json(json!({"protected":false,"entries":[]})));
            }
            root
        } else {
            resolve(&root, &loc.path)?
        };
        if !dir.is_dir() {
            return Err(ApiError::FileMissing);
        }
        let active = worlds::current(s)?;
        let locked = !loc.path.is_empty() && protected(s,&loc.path,&active)?;
        let mut entries = Vec::new();
        for entry in fs::read_dir(dir)? {
            let entry = entry?;
            let Ok(name) = entry.file_name().into_string() else {
                continue;
            };
            if !valid_name(&name) {
                continue;
            }
            let meta = match metadata(&entry.path()) {
                Ok(Some(m)) => m,
                Ok(None) | Err(ApiError::Protected) => continue,
                Err(e) => return Err(e),
            };
            if entries.len() >= 10000 {
                return Err(ApiError::FileLimit);
            }
            let read_only=locked || (loc.path.is_empty() && protected(s,&name,&active)?);
            entries.push(json!({"name":name,"directory":meta.is_dir(),"size":meta.len(),"protected":read_only}));
        }
        Ok(Json(json!({"protected":locked,"entries":entries})))
    })
    .await
}

#[derive(Deserialize)]
#[serde(tag = "action", rename_all = "camelCase", deny_unknown_fields)]
pub enum Change {
    Mkdir { path: String },
    Rename { path: String, name: String },
    Trash { path: String, confirm: String },
}

pub async fn change(op: Operation, Json(action): Json<Change>) -> ApiResult<Json<Value>> {
    disk(op, true, move |s| {
        s.ensure_world()?;
        match action {
            Change::Mkdir { path } => fs::create_dir(writable(s, &path)?)?,
            Change::Rename { path, name } => {
                if !valid_name(&name) {
                    return Err(ApiError::Invalid);
                }
                let from = writable(s, &path)?;
                let target = path
                    .rsplit_once('/')
                    .map_or(name.clone(), |(p, _)| format!("{p}/{name}"));
                let to = writable(s, &target)?;
                if to.try_exists()? {
                    return Err(ApiError::FileConflict);
                }
                fs::rename(from, to)?;
            }
            Change::Trash { path, confirm } if confirm == path => archive(s, &writable(s, &path)?)?,
            _ => return Err(ApiError::Invalid),
        }
        Ok(Json(json!({"ok":true})))
    })
    .await
}

fn read_text(file: File) -> ApiResult<String> {
    let mut text = String::new();
    file.take(EDIT_LIMIT + 1)
        .read_to_string(&mut text)
        .map_err(|_| ApiError::Invalid)?;
    if text.len() as u64 > EDIT_LIMIT {
        return Err(ApiError::FileLimit);
    }
    if text.contains('\0') {
        return Err(ApiError::Invalid);
    }
    Ok(text)
}

fn revision(text: &str) -> String {
    hex::encode(Sha256::digest(text.as_bytes()))
}

fn attachment(file: File, mime: &'static str) -> ApiResult<Response> {
    let size = file.metadata()?.len().to_string();
    let stream = ReaderStream::new(tokio::fs::File::from_std(file));
    Ok((
        [
            (header::CONTENT_TYPE, mime),
            (header::CONTENT_DISPOSITION, "attachment"),
            (header::X_CONTENT_TYPE_OPTIONS, "nosniff"),
            (header::CONTENT_LENGTH, &size),
        ],
        Body::from_stream(stream),
    )
        .into_response())
}

pub async fn download(op: Operation, Query(loc): Query<Location>) -> ApiResult<Response> {
    disk(op, false, move |s| {
        let path = resolve(&s.data_dir(), &loc.path)?;
        if !path.is_file() {
            return Err(ApiError::FileMissing);
        }
        let file = File::open(path)?;
        if loc.revision.is_some() {
            let text = read_text(file)?;
            return Ok(Json(json!({"text":text,"revision":revision(&text)})).into_response());
        }
        attachment(file, "application/octet-stream")
    })
    .await
}

// Stream to a private staging file, on the same filesystem as the final destination.
async fn receive(server: &Server, mut body: Body, limit: u64) -> ApiResult<NamedTempFile> {
    if !real_dir(&server.dir) {
        return Err(ApiError::Protected);
    }
    let temp = NamedTempFile::new_in(&server.dir)?;
    let mut out = tokio::fs::File::from_std(temp.reopen()?);
    let mut total = 0;
    while let Some(frame) = body.frame().await {
        if let Ok(bytes) = frame.map_err(|_| ApiError::Invalid)?.into_data() {
            total += bytes.len() as u64;
            if total > limit {
                return Err(ApiError::FileLimit);
            }
            out.write_all(&bytes).await?;
        }
    }
    out.flush().await?;
    Ok(temp)
}

pub async fn upload(
    op: Operation,
    Query(loc): Query<Location>,
    body: Body,
) -> ApiResult<Json<Value>> {
    validate(&loc.path)?;
    let limit = if loc.revision.is_some() {
        EDIT_LIMIT
    } else {
        FILE_LIMIT
    };
    let temp = receive(&op.server, body, limit).await?;
    disk(op, true, move |s| {
        s.ensure_world()?;
        let path = writable(s, &loc.path)?;
        if let Some(expected) = loc.revision {
            if !path.is_file() || revision(&read_text(File::open(&path)?)?) != expected {
                return Err(ApiError::FileConflict);
            }
            temp.as_file()
                .set_permissions(fs::metadata(&path)?.permissions())?;
            temp.persist(path).map_err(|e| e.error)?;
        } else {
            publish(temp, path)?;
        }
        Ok(Json(json!({"ok":true})))
    })
    .await
}

fn publish(temp: NamedTempFile, path: PathBuf) -> ApiResult<()> {
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        temp.as_file()
            .set_permissions(fs::Permissions::from_mode(0o644))?;
    }
    temp.persist_noclobber(path).map_err(|e| e.error)?;
    Ok(())
}
