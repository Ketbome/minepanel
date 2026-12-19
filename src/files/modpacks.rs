use super::*;
use crate::{
    App,
    servers::{Edition, version},
};
use axum::extract::State;
use serde::Serialize;
use std::collections::{BTreeMap, HashSet};

pub(super) const LIMIT: u64 = 256 * 1024 * 1024;
const INDEX_LIMIT: u64 = 8 * 1024 * 1024;

#[derive(Clone, Serialize, Deserialize, PartialEq)]
pub struct Pack {
    pub id: String,
    pub name: String,
    pub version: String,
    pub minecraft: String,
    pub loader: String,
    pub files: usize,
}
fn valid_id(id: &str) -> bool {
    id.len() == 64
        && id
            .bytes()
            .all(|b| b.is_ascii_hexdigit() && !b.is_ascii_uppercase())
}
impl Pack {
    pub fn valid(&self) -> bool {
        valid_id(&self.id)
            && matches!(self.loader.as_str(), "FABRIC" | "FORGE" | "NEOFORGE")
            && version::valid(&self.minecraft, Edition::Java)
            && self.minecraft != "LATEST"
            && [&self.name, &self.version]
                .iter()
                .all(|s| !s.trim().is_empty() && s.len() <= 256 && !s.chars().any(char::is_control))
    }
    pub fn profile(&self, leaf: &str) -> String {
        format!("pack-{}-{leaf}", self.id)
    }
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Index {
    format_version: u32,
    game: String,
    name: String,
    version_id: String,
    dependencies: BTreeMap<String, String>,
    files: Vec<Entry>,
}
#[derive(Deserialize)]
struct Entry {
    path: String,
    downloads: Vec<String>,
    hashes: Hashes,
    env: Option<Environment>,
    #[serde(rename = "fileSize")]
    size: u64,
}
#[derive(Deserialize)]
struct Environment {
    server: String,
}
#[derive(Deserialize)]
struct Hashes {
    sha512: String,
    sha1: String,
}

fn allowed(url: &str) -> bool {
    [
        "https://cdn.modrinth.com/",
        "https://github.com/",
        "https://raw.githubusercontent.com/",
        "https://gitlab.com/",
    ]
    .iter()
    .any(|p| url.starts_with(p))
        && !url.chars().any(|c| c.is_control() || c == '\\')
}

fn inspect(file: File, id: String) -> ApiResult<Pack> {
    let invalid = || ApiError::InvalidPack;
    let mut zip = zip::ZipArchive::new(file).map_err(|_| invalid())?;
    if zip.len() > 50000 {
        return Err(ApiError::FileLimit);
    }
    let mut total = 0u64;
    let mut index = None;
    for i in 0..zip.len() {
        let entry = zip.by_index(i).map_err(|_| invalid())?;
        total = total.saturating_add(entry.size());
        if total > 2 * 1024 * 1024 * 1024 {
            return Err(ApiError::FileLimit);
        }
        let name = entry.name().map_err(|_| invalid())?;
        if entry.is_symlink()
            || entry.encrypted()
            || validate(name.strip_suffix('/').unwrap_or(&name)).is_err()
        {
            return Err(invalid());
        }
        if name == "modrinth.index.json" {
            if index.is_some() || entry.size() > INDEX_LIMIT {
                return Err(invalid());
            }
            let mut bytes = Vec::new();
            entry
                .take(INDEX_LIMIT + 1)
                .read_to_end(&mut bytes)
                .map_err(|_| invalid())?;
            if bytes.len() as u64 > INDEX_LIMIT {
                return Err(invalid());
            }
            index = Some(serde_json::from_slice::<Index>(&bytes).map_err(|_| invalid())?);
        }
    }
    let mut index = index.ok_or_else(invalid)?;
    let minecraft = index.dependencies.remove("minecraft").ok_or_else(invalid)?;
    if index.game != "minecraft"
        || index.format_version != 1
        || index.files.len() > 20000
        || index.dependencies.len() != 1
    {
        return Err(invalid());
    }
    let (kind, build) = index.dependencies.pop_first().ok_or_else(invalid)?;
    if build.is_empty()
        || build.len() > 80
        || !build
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b".-+_".contains(&b))
    {
        return Err(invalid());
    }
    let loader = match kind.as_str() {
        "fabric-loader" => "FABRIC",
        "forge" => "FORGE",
        "neoforge" => "NEOFORGE",
        _ => return Err(invalid()),
    };
    let mut paths = HashSet::new();
    let mut files = 0;
    for item in index.files {
        let server = item.env.as_ref().map_or("required", |e| e.server.as_str());
        if !matches!(server, "required" | "optional" | "unsupported")
            || validate(&item.path).is_err()
            || !paths.insert(item.path.to_lowercase())
            || item.downloads.is_empty()
            || !item.downloads.iter().all(|u| allowed(u))
            || item.hashes.sha512.len() != 128
            || item.hashes.sha1.len() != 40
            || !item
                .hashes
                .sha512
                .bytes()
                .chain(item.hashes.sha1.bytes())
                .all(|b| b.is_ascii_hexdigit())
        {
            return Err(invalid());
        }
        if server != "unsupported" {
            total = total.saturating_add(item.size);
            if total > 8 * 1024 * 1024 * 1024 {
                return Err(ApiError::FileLimit);
            }
            files += 1;
        }
    }
    let pack = Pack {
        id,
        name: index.name,
        version: index.version_id,
        minecraft,
        loader: loader.into(),
        files,
    };
    if !pack.valid() {
        return Err(invalid());
    }
    Ok(pack)
}

fn digest(mut file: File) -> ApiResult<String> {
    if file.metadata()?.len() > LIMIT {
        return Err(ApiError::FileLimit);
    }
    let mut hash = Sha256::new();
    io::copy(&mut file, &mut hash)?;
    Ok(hex::encode(hash.finalize()))
}

pub(super) fn store(s: &Server, temp: NamedTempFile) -> ApiResult<Json<Value>> {
    let id = digest(temp.reopen()?)?;
    let path = s.dir.join(format!("pack-{id}.mrpack"));
    let pack = inspect(temp.reopen()?, id)?;
    if metadata(&path)?.is_some() {
        return Err(ApiError::FileConflict);
    }
    publish(temp, path)?;
    Ok(Json(json!(pack)))
}

fn read(dir: &Path, id: String, verify: bool) -> ApiResult<Pack> {
    if !valid_id(&id) {
        return Err(ApiError::Invalid);
    }
    let path = dir.join(format!("pack-{id}.mrpack"));
    let info = metadata(&path)?
        .filter(|m| m.is_file())
        .ok_or(ApiError::FileMissing)?;
    if info.len() > LIMIT {
        return Err(ApiError::FileLimit);
    }
    let mut file = File::open(path)?;
    if verify {
        if digest(file.try_clone()?)? != id {
            return Err(ApiError::Integrity);
        }
        file.rewind()?;
    }
    inspect(file, id)
}

pub async fn verify(s: &Server) -> ApiResult<()> {
    if let Some(pack) = s.pack.clone() {
        let dir = s.dir.clone();
        tokio::task::spawn_blocking(move || {
            if !real_dir(&dir) || read(&dir, pack.id.clone(), true)? != pack {
                return Err(ApiError::Integrity);
            }
            Ok(())
        })
        .await
        .map_err(|_| ApiError::Internal)??;
    }
    Ok(())
}

pub async fn list(op: Operation) -> ApiResult<Json<Vec<Pack>>> {
    disk(op, false, |s| {
        extensions::ensure_java(s)?;
        let mut packs = Vec::new();
        for entry in fs::read_dir(&s.dir)? {
            let name = entry?.file_name();
            if let Some(id) = name
                .to_str()
                .and_then(|n| n.strip_prefix("pack-"))
                .and_then(|n| n.strip_suffix(".mrpack"))
                .filter(|id| valid_id(id))
            {
                match read(&s.dir, id.into(), false) {
                    Ok(p) => packs.push(p),
                    Err(_) => packs.push(Pack {
                        id: id.into(),
                        name: "Arquivo inválido".into(),
                        version: String::new(),
                        minecraft: String::new(),
                        loader: String::new(),
                        files: 0,
                    }),
                }
            }
        }
        packs.sort_by(|a, b| a.name.cmp(&b.name));
        Ok(Json(packs))
    })
    .await
}
pub async fn upload(op: Operation, body: Body) -> ApiResult<Json<Value>> {
    extensions::ensure_java(&op.server)?;
    let temp = receive(&op.server, body, LIMIT).await?;
    disk(op, false, move |s| store(s, temp)).await
}

#[derive(Deserialize)]
#[serde(rename_all = "lowercase")]
enum Action {
    Activate,
    Deactivate,
    Archive,
}
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Change {
    action: Action,
    id: String,
}

pub async fn change(
    op: Operation,
    State(app): State<App>,
    Json(change): Json<Change>,
) -> ApiResult<Json<Value>> {
    extensions::ensure_java(&op.server)?;
    let id = change.id;
    if !valid_id(&id) {
        return Err(ApiError::Invalid);
    }
    disk(op, !matches!(change.action, Action::Archive), move |s| {
        let active = s.pack.as_ref().is_some_and(|p| p.id == id);
        match change.action {
            Action::Activate => version::switch_pack(&app, s, Some(read(&s.dir, id, true)?)),
            Action::Deactivate if active => version::switch_pack(&app, s, None),
            Action::Deactivate => Err(ApiError::PendingVersion),
            Action::Archive if active => Err(ApiError::ActivePack),
            Action::Archive => {
                let path = s.dir.join(format!("pack-{id}.mrpack"));
                if !metadata(&path)?.is_some_and(|m| m.is_file()) {
                    return Err(ApiError::FileMissing);
                }
                archive(s, &path)?;
                Ok(Json(json!({"archived":true})))
            }
        }
    })
    .await
}
