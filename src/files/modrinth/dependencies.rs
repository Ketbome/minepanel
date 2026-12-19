use super::*;
use extensions::{Jar, Kind::Mod};
use std::{
    collections::{HashMap, HashSet, VecDeque},
    sync::Arc,
};

const MAX_PROJECTS: usize = 32;
const MAX_BYTES: u64 = 256 * 1024 * 1024;

#[derive(Default)]
struct Plan {
    selected: HashMap<String, String>,
    queue: VecDeque<Dependency>,
    files: Vec<Artifact>,
    total: u64,
}

impl Plan {
    // Resolve pinned versions first. Visiting a project twice is harmless unless
    // the two paths require distinct versions of the same mod.
    fn satisfied(&self, dep: &Dependency) -> ApiResult<bool> {
        if let Some(id) = &dep.project_id
            && let Some(chosen) = self.selected.get(id)
        {
            if dep.version_id.as_ref().is_some_and(|v| v != chosen) {
                return Err(ApiError::DependencyConflict);
            }
            return Ok(true);
        }
        if let Some(v) = &dep.version_id
            && self.selected.values().any(|selected| selected == v)
        {
            if dep.project_id.is_some() {
                return Err(ApiError::Integrity);
            }
            return Ok(true);
        }
        if dep.project_id.is_none() && dep.version_id.is_none() {
            return Err(ApiError::MissingDependency);
        }
        Ok(false)
    }

    fn add(&mut self, s: &Server, v: Version) -> ApiResult<()> {
        let file = v.artifact(Kind::Mod, s)?;
        self.total += file.size;
        if self.selected.len() >= MAX_PROJECTS || self.total > MAX_BYTES {
            return Err(ApiError::FileLimit);
        }
        if self
            .files
            .iter()
            .any(|f| f.filename.eq_ignore_ascii_case(&file.filename))
        {
            return Err(ApiError::DependencyConflict);
        }
        self.files.push(file.clone());
        self.selected.insert(v.project_id, v.id);
        for dep in v
            .dependencies
            .into_iter()
            .filter(|d| d.dependency_type == "required")
        {
            if self.queue.len() >= 512 {
                return Err(ApiError::FileLimit);
            }
            if dep.version_id.is_some() {
                self.queue.push_front(dep)
            } else {
                self.queue.push_back(dep)
            }
        }
        Ok(())
    }
}

fn digest(file: &mut File) -> ApiResult<String> {
    let mut hash = Sha512::new();
    io::copy(&mut file.take(FILE_LIMIT + 1), &mut hash)?;
    Ok(hex::encode(hash.finalize()))
}

// Compare locally. No private JARs or hashes are sent to Modrinth.
fn existing(s: &Server, files: &[&Artifact]) -> ApiResult<HashMap<String, String>> {
    if files.is_empty() {
        return Ok(HashMap::new());
    }
    let sizes: HashSet<_> = files.iter().map(|f| f.size).collect();
    let hashes: HashSet<_> = files
        .iter()
        .map(|f| f.hashes.sha512.to_ascii_lowercase())
        .collect();
    let mut found = HashMap::new();
    if !real_dir(&s.dir) {
        return Err(ApiError::Protected);
    }
    for (jar, enabled, size) in extensions::entries(s, Mod)? {
        if !sizes.contains(&size) {
            continue;
        }
        let mut file = File::open(jar.path(s, enabled)?)?;
        let hash = digest(&mut file)?;
        if hashes.contains(&hash) {
            file.rewind()?;
            if !enabled || found.insert(hash, jar.name).is_some() {
                return Err(ApiError::DependencyConflict);
            }
            extensions::validate_jar(file, &s.spec.server_type)?;
        }
    }
    Ok(found)
}

fn choose(s: &Server, mut candidates: Vec<Version>) -> ApiResult<Version> {
    let files: Vec<_> = candidates
        .iter()
        .map(|v| v.artifact(Kind::Mod, s))
        .collect::<ApiResult<_>>()?;
    let found = existing(s, &files)?;
    if found.len() > 1 {
        return Err(ApiError::DependencyConflict);
    }
    if let Some(hash) = found.keys().next() {
        let i = files
            .iter()
            .position(|f| f.hashes.sha512.eq_ignore_ascii_case(hash))
            .ok_or(ApiError::Integrity)?;
        return Ok(candidates.swap_remove(i));
    }
    candidates
        .into_iter()
        .min_by_key(|v| match v.version_type.as_str() {
            "release" => 0,
            "beta" => 1,
            _ => 2,
        })
        .ok_or(ApiError::MissingDependency)
}

// A pinned version must not silently coexist with another known release of
// that mod, even if the local JAR has been renamed.
async fn check_pin(client: &Client, s: &Arc<Server>, v: &Version) -> ApiResult<()> {
    let pinned = v.artifact(Kind::Mod, s)?;
    if !s.data_dir().join("mods").is_dir() {
        return Ok(());
    }
    let choices = versions(client, s, Kind::Mod, &v.project_id).await?;
    let alternatives: Vec<_> = choices
        .iter()
        .filter(|other| other.project_id == v.project_id)
        .filter_map(|other| other.artifact(Kind::Mod, s).ok())
        .filter(|file| {
            !file
                .hashes
                .sha512
                .eq_ignore_ascii_case(&pinned.hashes.sha512)
        })
        .cloned()
        .collect();
    let server = s.clone();
    tokio::task::spawn_blocking(move || {
        if existing(&server, &alternatives.iter().collect::<Vec<_>>())?.is_empty() {
            Ok(())
        } else {
            Err(ApiError::DependencyConflict)
        }
    })
    .await
    .map_err(|_| ApiError::Internal)?
}

async fn resolve_plan(client: &Client, s: &Arc<Server>, root: Version) -> ApiResult<Vec<Artifact>> {
    let mut plan = Plan::default();
    check_pin(client, s, &root).await?;
    plan.add(s, root)?;
    while let Some(mut dep) = plan.queue.pop_front() {
        if plan.satisfied(&dep)? {
            continue;
        }
        let v = if let Some(id) = &dep.version_id {
            let v = exact(client, id).await?;
            if dep.project_id.as_ref().is_some_and(|p| p != &v.project_id) {
                return Err(ApiError::Integrity);
            }
            dep.project_id = Some(v.project_id.clone());
            if plan.satisfied(&dep)? {
                continue;
            }
            check_pin(client, s, &v).await?;
            v
        } else {
            let project = dep
                .project_id
                .as_deref()
                .ok_or(ApiError::MissingDependency)?;
            let mut choices = versions(client, s, Kind::Mod, project).await?;
            choices.retain(|v| v.project_id == project && v.artifact(Kind::Mod, s).is_ok());
            let server = s.clone();
            tokio::task::spawn_blocking(move || choose(&server, choices))
                .await
                .map_err(|_| ApiError::Internal)??
        };
        check_project(client, &v.project_id, Kind::Mod).await?;
        plan.add(s, v)?;
    }
    Ok(plan.files)
}

fn target(s: &Server, file: &Artifact) -> ApiResult<PathBuf> {
    let jar = Jar {
        kind: Mod,
        name: file.filename.clone(),
    };
    let path = jar.path(s, true)?;
    if path.try_exists()? || jar.path(s, false)?.try_exists()? {
        return Err(ApiError::DependencyConflict);
    }
    Ok(path)
}

fn commit(
    s: &Server,
    staged: Vec<(Artifact, NamedTempFile)>,
    reuse: Vec<Artifact>,
) -> ApiResult<Json<Value>> {
    let found = existing(s, &reuse.iter().collect::<Vec<_>>())?;
    if found.len() != reuse.len() {
        return Err(ApiError::DependencyConflict);
    }
    for (_, temp) in &staged {
        extensions::validate_jar(temp.reopen()?, &s.spec.server_type)?
    }
    let reused: Vec<_> = reuse
        .iter()
        .filter_map(|file| found.get(&file.hashes.sha512.to_ascii_lowercase()))
        .collect();
    s.ensure_world()?;
    let dir = resolve(&s.data_dir(), "mods")?;
    if !dir.exists() {
        fs::create_dir(&dir)?
    }
    let mut pending = Vec::new();
    for (file, temp) in staged {
        pending.push((target(s, &file)?, temp))
    }
    let mut installed = Vec::new();
    // Root last. Roll back only files this operation published without clobbering.
    for (path, temp) in pending.into_iter().rev() {
        if let Err(e) = publish(temp, path.clone()) {
            for created in &installed {
                if let Err(err) = fs::remove_file(created) {
                    eprintln!("Erro ao desfazer instalação: {err}")
                }
            }
            return Err(e);
        }
        installed.push(path);
    }
    let names: Vec<_> = installed
        .iter()
        .filter_map(|p| p.file_name()?.to_str())
        .collect();
    Ok(Json(json!({"ok":true,"installed":names,"reused":reused})))
}

pub(super) async fn install(
    op: Operation,
    client: &Client,
    root: Version,
) -> ApiResult<Json<Value>> {
    let files = tokio::time::timeout(
        Duration::from_secs(120),
        resolve_plan(client, &op.server, root),
    )
    .await
    .map_err(|_| ApiError::Modrinth)??;
    let server = op.server.clone();
    let (files, found) = tokio::task::spawn_blocking(move || {
        let found = existing(&server, &files.iter().collect::<Vec<_>>())?;
        Ok::<_, ApiError>((files, found))
    })
    .await
    .map_err(|_| ApiError::Internal)??;
    let mut staged = Vec::new();
    let mut reuse = Vec::new();
    for file in files {
        if found.contains_key(&file.hashes.sha512.to_ascii_lowercase()) {
            reuse.push(file)
        } else {
            let temp = download(client, &op.server, &file).await?;
            staged.push((file, temp));
        }
    }
    disk(op, true, move |s| commit(s, staged, reuse)).await
}

#[cfg(test)]
mod tests;
