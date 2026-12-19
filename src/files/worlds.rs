use super::*;
use crate::servers::Edition;
use std::io::Write;

pub mod backups;
mod package;

#[cfg(test)]
mod tests;

pub(crate) fn valid_level(name: &str) -> bool {
    let lower = name.to_ascii_lowercase();
    valid_name(name)
        && name.trim() == name
        && name.len() <= 64
        && name
            .chars()
            .all(|c| c.is_alphanumeric() || " _-".contains(c))
        && !lower.ends_with("_nether")
        && !lower.ends_with("_the_end")
        && !matches!(
            lower.as_str(),
            "plugins"
                | "mods"
                | "libraries"
                | "logs"
                | "cache"
                | "config"
                | "versions"
                | "crash-reports"
                | "backups"
                | "datapacks"
                | "resourcepacks"
        )
}

fn root(s: &Server) -> ApiResult<PathBuf> {
    let mut path = s.data_dir();
    metadata(&path)?;
    if s.spec.edition == Edition::Bedrock {
        path.push("worlds");
        metadata(&path)?;
    }
    Ok(path)
}

pub(crate) fn selected(s: &Server) -> ApiResult<Option<String>> {
    let path = s.profile_path("world.txt");
    match metadata(&path)? {
        None => return Ok(None),
        Some(m) if m.is_file() && m.len() <= 64 => (),
        _ => return Err(ApiError::InvalidWorld),
    }
    let name = fs::read_to_string(path)?;
    if !valid_level(&name) {
        return Err(ApiError::InvalidWorld);
    }
    metadata(&root(s)?.join(&name))?;
    Ok(Some(name))
}

pub(super) fn current(s: &Server) -> ApiResult<String> {
    if let Some(name) = selected(s)? {
        return Ok(name);
    }
    let props = s.data_dir().join("server.properties");
    if metadata(&props)?.is_some_and(|m| m.is_file() && m.len() <= EDIT_LIMIT) {
        let bytes = fs::read(props)?;
        if let Some(name) = String::from_utf8_lossy(&bytes)
            .lines()
            .rev()
            .find_map(|line| line.trim().strip_prefix("level-name="))
            && valid_level(name)
        {
            return Ok(name.to_owned());
        }
    }
    Ok(match s.spec.edition {
        Edition::Java => "world",
        Edition::Bedrock => "Bedrock level",
    }
    .into())
}

fn generated(dir: &Path) -> ApiResult<bool> {
    if !metadata(dir)?.is_some_and(|m| m.is_dir()) {
        return Ok(false);
    }
    Ok(metadata(&dir.join("level.dat"))?.is_some_and(|m| m.is_file() && m.len() > 0))
}

pub(super) fn protected(s: &Server, first: &str, active: &str) -> ApiResult<bool> {
    if s.spec.edition == Edition::Bedrock {
        return Ok(first.eq_ignore_ascii_case("worlds"));
    }
    let name = first.to_lowercase();
    Ok(name == active.to_lowercase()
        || name.ends_with("_nether")
        || name.ends_with("_the_end")
        || generated(&root(s)?.join(first))?)
}

fn inventory(s: &Server) -> ApiResult<Json<Value>> {
    let base = root(s)?;
    let active = current(s)?;
    let mut worlds = Vec::new();
    if base.is_dir() {
        for entry in fs::read_dir(base)? {
            let entry = entry?;
            let Ok(name) = entry.file_name().into_string() else {
                continue;
            };
            if valid_level(&name) && entry.file_type()?.is_dir() && generated(&entry.path())? {
                worlds.push(name);
            }
        }
    }
    worlds.sort();
    Ok(Json(json!({"active":active,"worlds":worlds})))
}

pub async fn list(op: Operation) -> ApiResult<Json<Value>> {
    disk(op, false, inventory).await
}

#[derive(Deserialize)]
#[serde(tag = "action", rename_all = "camelCase", deny_unknown_fields)]
pub enum Change {
    Create { name: String },
    Select { name: String },
    Archive { name: String, confirm: String },
}

fn change_level(s: &Server, change: Change) -> ApiResult<Json<Value>> {
    let name = match &change {
        Change::Create { name } | Change::Select { name } | Change::Archive { name, .. } => name,
    };
    if !valid_level(name) {
        return Err(ApiError::InvalidWorld);
    }
    let dir = root(s)?.join(name);
    match &change {
        Change::Archive { confirm, .. } => {
            if confirm != name
                || current(s)?.to_lowercase() == name.to_lowercase()
                || !generated(&dir)?
            {
                return Err(ApiError::Protected);
            }
            package::archive_world(s, name)?;
            return inventory(s);
        }
        Change::Create { .. } => package::ensure_free(s, name)?,
        Change::Select { .. } if !generated(&dir)? => return Err(ApiError::InvalidWorld),
        _ => {}
    }
    let mut file = NamedTempFile::new_in(&s.dir)?;
    file.write_all(name.as_bytes())?;
    file.persist(s.profile_path("world.txt"))
        .map_err(|e| e.error)?;
    inventory(s)
}

pub async fn change(op: Operation, Json(action): Json<Change>) -> ApiResult<Json<Value>> {
    disk(op, true, move |s| change_level(s, action)).await
}

#[derive(Deserialize)]
pub struct World {
    name: String,
}

pub async fn import(
    op: Operation,
    Query(world): Query<World>,
    body: Body,
) -> ApiResult<Json<Value>> {
    if !valid_level(&world.name) {
        return Err(ApiError::InvalidWorld);
    }
    let temp = receive(&op.server, body, package::ZIP_LIMIT).await?;
    disk(op, true, move |s| {
        package::unpack(s, &world.name, temp.into_file())?;
        inventory(s)
    })
    .await
}

pub async fn export(op: Operation, Query(world): Query<World>) -> ApiResult<Response> {
    disk(op, true, move |s| {
        if !valid_level(&world.name) {
            return Err(ApiError::InvalidWorld);
        }
        let zip = package::pack(s, &world.name)?;
        attachment(zip, "application/zip")
    })
    .await
}
