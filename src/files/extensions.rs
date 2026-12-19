use super::*;
use crate::servers::Edition;
use serde::Serialize;

#[derive(Clone, Copy, Deserialize, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum Kind {
    Plugin,
    Mod,
}

impl Kind {
    fn folder(self) -> &'static str {
        match self {
            Self::Plugin => "plugins",
            Self::Mod => "mods",
        }
    }

    fn supports(self, loader: &str) -> bool {
        matches!(
            (self, loader),
            (Self::Plugin, "PAPER") | (Self::Mod, "FABRIC" | "FORGE" | "NEOFORGE")
        )
    }
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Jar {
    pub(super) kind: Kind,
    pub(super) name: String,
}

impl Jar {
    pub(super) fn path(&self, s: &Server, enabled: bool) -> ApiResult<PathBuf> {
        if !valid_name(&self.name)
            || self.name.starts_with('.')
            || self.name.len() > 240
            || !self.name.to_ascii_lowercase().ends_with(".jar")
        {
            return Err(ApiError::Invalid);
        }
        let file = if enabled {
            self.name.clone()
        } else {
            format!("{}.disabled", self.name)
        };
        resolve(&s.data_dir(), &format!("{}/{file}", self.kind.folder()))
    }
}

pub(super) fn ensure_java(s: &Server) -> ApiResult<()> {
    if s.spec.edition != Edition::Java {
        return Err(ApiError::Unsupported);
    }
    Ok(())
}

// Check the loader descriptor, without extracting files or executing Java.
pub(super) fn validate_jar(file: File, loader: &str) -> ApiResult<()> {
    let descriptors: &[&str] = match loader {
        "PAPER" => &["plugin.yml", "paper-plugin.yml"],
        "FABRIC" => &["fabric.mod.json"],
        "FORGE" => &["META-INF/mods.toml", "mcmod.info"],
        "NEOFORGE" => &["META-INF/neoforge.mods.toml", "META-INF/mods.toml"],
        _ => return Err(ApiError::Unsupported),
    };
    if file.metadata()?.len() > FILE_LIMIT {
        return Err(ApiError::FileLimit);
    }
    let mut zip = zip::ZipArchive::new(file).map_err(|_| ApiError::InvalidExtension)?;
    for descriptor in descriptors {
        if let Ok(entry) = zip.by_name(descriptor)
            && entry.is_file()
            && !entry.is_symlink()
            && !entry.encrypted()
            && (1..=1048576).contains(&entry.size())
        {
            return Ok(());
        }
    }
    Err(ApiError::InvalidExtension)
}

pub(super) fn entries(s: &Server, kind: Kind) -> ApiResult<Vec<(Jar, bool, u64)>> {
    let base = s.data_dir();
    let mut items = Vec::new();
    if metadata(&base)?.is_none() {
        return Ok(items);
    }
    let dir = resolve(&base, kind.folder())?;
    if !dir.is_dir() {
        return Ok(items);
    }
    for entry in fs::read_dir(dir)? {
        let entry = entry?;
        let Ok(raw) = entry.file_name().into_string() else {
            continue;
        };
        let name = raw.strip_suffix(".disabled").unwrap_or(&raw);
        if !name.to_ascii_lowercase().ends_with(".jar") || !valid_name(name) {
            continue;
        }
        if let Some(m) = metadata(&entry.path())?
            && m.is_file()
        {
            if items.len() >= 10000 {
                return Err(ApiError::FileLimit);
            }
            items.push((
                Jar {
                    kind,
                    name: name.into(),
                },
                name == raw,
                m.len(),
            ));
        }
    }
    items.sort_by(|a, b| a.0.name.cmp(&b.0.name));
    Ok(items)
}

pub(crate) fn check_loader(s: &Server, loader: &str) -> ApiResult<()> {
    if Kind::Mod.supports(loader) {
        for (jar, enabled, _) in entries(s, Kind::Mod)? {
            if enabled {
                validate_jar(File::open(jar.path(s, true)?)?, loader)?;
            }
        }
    }
    Ok(())
}

pub async fn list(op: Operation) -> ApiResult<Json<Vec<Value>>> {
    disk(op, false, |s| {
        ensure_java(s)?;
        let mut out = Vec::new();
        for kind in [Kind::Plugin, Kind::Mod] {
            for (jar, enabled, size) in entries(s, kind)? {
                out.push(json!({"name":jar.name,"kind":kind,"enabled":enabled,"size":size}));
            }
        }
        Ok(Json(out))
    })
    .await
}

pub async fn install(op: Operation, Query(jar): Query<Jar>, body: Body) -> ApiResult<Json<Value>> {
    ensure_java(&op.server)?;
    if !jar.kind.supports(&op.server.spec.server_type) {
        return Err(ApiError::Unsupported);
    }
    let temp = receive(&op.server, body, FILE_LIMIT).await?;
    disk(op, true, move |s| install_file(s, jar.kind, jar.name, temp)).await
}

pub(super) fn install_file(
    s: &Server,
    kind: Kind,
    name: String,
    temp: NamedTempFile,
) -> ApiResult<Json<Value>> {
    let jar = Jar { kind, name };
    validate_jar(temp.reopen()?, &s.spec.server_type)?;
    s.ensure_world()?;
    let dir = resolve(&s.data_dir(), jar.kind.folder())?;
    if !dir.exists() {
        fs::create_dir(dir)?;
    }
    let target = jar.path(s, true)?;
    if jar.path(s, false)?.try_exists()? {
        return Err(ApiError::FileConflict);
    }
    publish(temp, target)?;
    Ok(Json(json!({"ok":true})))
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Change {
    action: Action,
    kind: Kind,
    name: String,
    enabled: bool,
    confirm: Option<String>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
enum Action {
    Toggle,
    Archive,
}

pub async fn change(op: Operation, Json(change): Json<Change>) -> ApiResult<Json<Value>> {
    ensure_java(&op.server)?;
    disk(op, true, move |s| {
        let jar = Jar {
            kind: change.kind,
            name: change.name,
        };
        let path = jar.path(s, change.enabled)?;
        if !path.is_file() {
            return Err(ApiError::FileMissing);
        }
        match change.action {
            Action::Toggle => {
                if !change.enabled {
                    if !jar.kind.supports(&s.spec.server_type) {
                        return Err(ApiError::Unsupported);
                    }
                    validate_jar(File::open(&path)?, &s.spec.server_type)?;
                }
                let target = jar.path(s, !change.enabled)?;
                if target.try_exists()? {
                    return Err(ApiError::FileConflict);
                }
                fs::rename(path, target)?;
            }
            Action::Archive => {
                if change.confirm.as_ref() != Some(&jar.name) {
                    return Err(ApiError::Invalid);
                }
                archive(s, &path)?;
            }
        }
        Ok(Json(json!({"ok":true})))
    })
    .await
}
