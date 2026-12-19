use crate::files::modpacks::Pack;
pub mod version;
use crate::{
    App, docker,
    error::{ApiError, ApiResult},
    users::User,
};
use axum::{
    Json,
    extract::{FromRequestParts, Path as Id, Query, State},
    http::{StatusCode, request::Parts},
};
use rand_core::{OsRng, RngCore};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::{
    collections::BTreeMap,
    fs, io,
    net::{Ipv4Addr, SocketAddrV4},
    ops::RangeInclusive,
    path::{Path, PathBuf},
    sync::Arc,
};
use tokio::sync::{Mutex, OwnedMutexGuard, RwLock};

type Servers = BTreeMap<String, Arc<Server>>;
pub type Registry = RwLock<Servers>;

#[derive(Clone, Copy, Debug, Deserialize, Serialize, PartialEq)]
#[serde(rename_all = "UPPERCASE")]
pub enum Edition {
    Java,
    Bedrock,
}

#[derive(Clone, Deserialize, Serialize, PartialEq)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct Spec {
    pub id: String,
    pub server_name: String,
    pub edition: Edition,
    pub server_type: String,
    pub minecraft_version: String,
    pub port: String,
    pub memory_mb: u32,
    pub max_players: u16,
}

#[derive(Serialize, Deserialize)]
struct Stored {
    #[serde(
        default,
        rename = "installedNeoForge",
        skip_serializing_if = "Option::is_none"
    )]
    installed_neoforge: Option<String>,
    #[serde(flatten)]
    config: Spec,
    #[serde(
        default,
        rename = "activePack",
        skip_serializing_if = "Option::is_none"
    )]
    pack: Option<Pack>,
    key: String,
}

pub struct Server {
    pub spec: Spec,
    pub pack: Option<Pack>,
    pub feed: std::sync::Mutex<std::sync::Weak<docker::live::Feed>>,
    pub monitor: docker::monitor::Monitor,
    pub key: String,
    pub dir: PathBuf,
    pub ports: RangeInclusive<u16>,
    pub bind_ip: Ipv4Addr,
    pub public_host: Option<String>,
    pub installed_neoforge: Option<String>,
    operation: Arc<Mutex<()>>,
}

fn valid_id(id: &str) -> bool {
    !id.is_empty()
        && id.len() <= 40
        && id
            .bytes()
            .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'-')
        && !id.starts_with('-')
        && !id.ends_with('-')
        && !matches!(
            id,
            "con" | "aux" | "prn" | "nul" | "all-status" | "all-resources"
        )
        && !(id.len() == 4
            && (id.starts_with("com") || id.starts_with("lpt"))
            && id.ends_with(|c: char| c.is_ascii_digit()))
}

impl Spec {
    fn validate(&self) -> ApiResult<RangeInclusive<u16>> {
        let port = self.port.parse::<u16>().map_err(|_| ApiError::Invalid)?;
        let name = &self.server_name;
        if !valid_id(&self.id)
            || port < 1024
            || self.port != port.to_string()
            || !(512..=32768).contains(&self.memory_mb)
            || !(1..=100).contains(&self.max_players)
            || name.trim().is_empty()
            || name.chars().count() > 64
            || name.chars().any(|c| c.is_control() || "$%".contains(c))
        {
            return Err(ApiError::Invalid);
        }
        if !version::valid(&self.minecraft_version, self.edition) {
            return Err(ApiError::Invalid);
        }
        let last = match (self.edition, self.server_type.as_str()) {
            (Edition::Java, "VANILLA" | "PAPER" | "FABRIC" | "FORGE" | "NEOFORGE") => port,
            (Edition::Bedrock, "VANILLA") => port
                .checked_add(self.max_players)
                .ok_or(ApiError::Invalid)?,
            _ => return Err(ApiError::Invalid),
        };
        Ok(port..=last)
    }
}

impl Server {
    pub fn profile_path(&self, leaf: &str) -> PathBuf {
        self.dir.join(
            self.pack
                .as_ref()
                .map_or_else(|| leaf.to_owned(), |p| p.profile(leaf)),
        )
    }
    pub fn data_dir(&self) -> PathBuf {
        self.profile_path("mc-data")
    }

    fn from_stored(mut stored: Stored, dir: PathBuf, ports: RangeInclusive<u16>) -> Self {
        if let Some(p) = &stored.pack {
            stored.config.server_type = p.loader.clone();
            stored.config.minecraft_version = p.minecraft.clone();
        }
        Self {
            pack: stored.pack,
            feed: Default::default(),
            monitor: Default::default(),
            spec: stored.config,
            key: stored.key,
            bind_ip: Ipv4Addr::LOCALHOST,
            public_host: None,
            installed_neoforge: stored.installed_neoforge,
            dir,
            ports,
            operation: Default::default(),
        }
    }

    fn summary(&self) -> Value {
        let mut item = json!(self.spec);
        item["activePack"] = json!(self.pack);
        item["motd"] = json!(self.spec.server_name);
        item["active"] = json!(self.data_dir().is_dir());
        item["localOnly"] = json!(self.bind_ip.is_loopback());
        item["publicHost"] = json!(self.public_host);
        if self.pack.is_none() {
            item["installedNeoForge"] = json!(self.installed_neoforge);
        }
        item
    }

    pub fn name(&self) -> String {
        format!("mpr-{}-{}", self.spec.id, self.key)
    }

    pub fn ensure_world(&self) -> ApiResult<()> {
        let world = self.data_dir();
        if !real_dir(&self.dir) {
            return Err(ApiError::Invalid);
        }
        match fs::create_dir(&world) {
            Ok(()) => Ok(()),
            Err(e) if e.kind() == io::ErrorKind::AlreadyExists && real_dir(&world) => Ok(()),
            _ => Err(ApiError::Internal),
        }
    }
}

pub(crate) fn real_dir(path: &Path) -> bool {
    let (Some(parent), Some(name)) = (path.parent(), path.file_name()) else {
        return false;
    };
    let Ok(base) = parent.canonicalize() else {
        return false;
    };
    fs::symlink_metadata(path).is_ok_and(|m| m.is_dir() && !m.is_symlink())
        && path.canonicalize().is_ok_and(|p| p == base.join(name))
}

pub fn load(root: &Path) -> io::Result<Registry> {
    fs::create_dir_all(root)?;
    let mut entries = BTreeMap::new();
    for child in fs::read_dir(root)? {
        let entry = child?;
        let dir = entry.path();
        let id = entry.file_name().to_string_lossy().into_owned();
        if id.starts_with('.') || !real_dir(&dir) {
            continue;
        }
        let file = dir.join("server.json");
        if !fs::symlink_metadata(&file).is_ok_and(|m| m.is_file()) {
            continue;
        }
        let Ok(stored) = serde_json::from_slice::<Stored>(&fs::read(file)?) else {
            eprintln!("Configuração inválida em {id}/server.json");
            continue;
        };
        let Ok(ports) = stored.config.validate() else {
            eprintln!("Configuração inválida em {id}/server.json");
            continue;
        };
        if stored.config.id != id
            || stored
                .installed_neoforge
                .as_ref()
                .is_some_and(|v| !valid_installed_build(&stored.config, v))
            || stored
                .pack
                .as_ref()
                .is_some_and(|p| stored.config.edition != Edition::Java || !p.valid())
            || stored.key.len() != 32
            || !stored.key.bytes().all(|b| b.is_ascii_hexdigit())
        {
            eprintln!("Servidor inválido: {id}");
            continue;
        }
        entries.insert(id, Arc::new(Server::from_stored(stored, dir, ports)));
    }
    Ok(RwLock::new(entries))
}

// Only the host operator can select an interface, before the HTTP server starts.
pub(crate) fn configure_java(
    registry: &mut Servers,
    bindings: &str,
    host: &str,
) -> Result<(), &'static str> {
    const INVALID: &str =
        "Confira JAVA_BINDINGS. Use id=IPv4:porta para cada servidor Java cadastrado.";
    if bindings.trim().is_empty() {
        return Ok(());
    }
    if !host.is_empty()
        && (host.len() > 253
            || host.split('.').any(|part| {
                part.is_empty()
                    || part.len() > 63
                    || part.starts_with('-')
                    || part.ends_with('-')
                    || !part.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-')
            }))
    {
        return Err("JAVA_PUBLIC_HOST exige o domínio ou IPv4 do jogo, sem protocolo ou porta.");
    }
    for pair in bindings.split(',') {
        let (id, socket) = pair.trim().split_once('=').ok_or(INVALID)?;
        let addr = socket.parse::<SocketAddrV4>().map_err(|_| INVALID)?;
        let s = registry.get_mut(id).and_then(Arc::get_mut).ok_or(INVALID)?;
        let ip = *addr.ip();
        if s.spec.edition != Edition::Java
            || *s.ports.start() != addr.port()
            || !s.bind_ip.is_loopback()
            || ip.is_unspecified()
            || ip.is_multicast()
            || ip.is_broadcast()
            || ip.is_loopback()
        {
            return Err(INVALID);
        }
        s.bind_ip = ip;
        s.public_host = (!host.is_empty()).then(|| host.to_owned());
    }
    Ok(())
}

pub(crate) fn save(root: &Path, spec: Spec, servers: &Servers) -> ApiResult<Server> {
    save_with_loader(root, spec, servers, None)
}

fn valid_installed_build(spec: &Spec, loader: &str) -> bool {
    spec.server_type == "NEOFORGE"
        && spec.edition == Edition::Java
        && loader.len() <= 32
        && loader.split('.').count() == 4
        && loader
            .split('.')
            .all(|s| !s.is_empty() && s.bytes().all(|b| b.is_ascii_digit()))
        && loader.starts_with(&format!("{}.", spec.minecraft_version))
}

pub(crate) fn save_with_loader(
    root: &Path,
    spec: Spec,
    servers: &Servers,
    installed_neoforge: Option<String>,
) -> ApiResult<Server> {
    if installed_neoforge
        .as_deref()
        .is_some_and(|v| !valid_installed_build(&spec, v))
    {
        return Err(ApiError::Invalid);
    }
    let ports = spec.validate()?;
    if servers.contains_key(&spec.id)
        || servers
            .values()
            .any(|s| s.ports.start() <= ports.end() && ports.start() <= s.ports.end())
    {
        return Err(ApiError::ServerConflict);
    }
    let mut key = [0u8; 16];
    OsRng.fill_bytes(&mut key);
    let dir = root.join(&spec.id);
    let stored = Stored {
        installed_neoforge,
        config: spec,
        pack: None,
        key: hex::encode(key),
    };
    let bytes = serde_json::to_vec_pretty(&stored).map_err(|_| ApiError::Internal)?;
    fs::create_dir(&dir).map_err(|e| {
        if e.kind() == io::ErrorKind::AlreadyExists {
            ApiError::ServerConflict
        } else {
            ApiError::Internal
        }
    })?;
    let file = dir.join("server.json");
    if fs::write(&file, bytes).is_err() {
        let _ = fs::remove_file(file);
        let _ = fs::remove_dir(&dir);
        return Err(ApiError::Internal);
    }
    Ok(Server::from_stored(stored, dir, ports))
}

pub async fn create(
    user: User,
    State(app): State<App>,
    Json(spec): Json<Spec>,
) -> ApiResult<(StatusCode, Json<Value>)> {
    user.require("accessAllServers")?;
    // A dropped HTTP request must not leave a saved server outside the registry.
    tokio::task::spawn_blocking(move || {
        let mut servers = app.servers.blocking_write();
        let server = save(&app.root, spec, &servers)?;
        let item = server.summary();
        servers.insert(server.spec.id.clone(), Arc::new(server));
        Ok((StatusCode::CREATED, Json(item)))
    })
    .await
    .map_err(|_| ApiError::Internal)?
}

pub(crate) async fn get(user: &User, app: &App, id: &str) -> ApiResult<Arc<Server>> {
    if !user.can_see(id) {
        return Err(ApiError::ServerNotFound);
    }
    app.servers
        .read()
        .await
        .get(id)
        .cloned()
        .ok_or(ApiError::ServerNotFound)
}

pub async fn list(user: User, State(app): State<App>) -> ApiResult<Json<Vec<Value>>> {
    Ok(Json(
        app.servers
            .read()
            .await
            .values()
            .filter(|s| user.can_see(&s.spec.id))
            .map(|s| s.summary())
            .collect(),
    ))
}

pub async fn detail(
    user: User,
    State(app): State<App>,
    Id(id): Id<String>,
) -> ApiResult<Json<Value>> {
    Ok(Json(get(&user, &app, &id).await?.summary()))
}

#[derive(Deserialize)]
pub struct StatusQuery {
    resources: Option<bool>,
}

pub async fn statuses(
    user: User,
    State(app): State<App>,
    selected: Option<Id<String>>,
    Query(query): Query<StatusQuery>,
) -> ApiResult<Json<Value>> {
    let focus = match selected {
        Some(Id(id)) => Some(get(&user, &app, &id).await?),
        None => None,
    };
    let inventory = docker::inventory().await?;
    let mut result = json!({});
    for s in app
        .servers
        .read()
        .await
        .values()
        .filter(|s| user.can_see(&s.spec.id))
    {
        result[&s.spec.id] = docker::status(&inventory, s)?;
    }
    // One inventory for the whole refresh. Metrics and logs can fail independently.
    if let Some(s) = focus
        && let Some(c) = docker::owned(&inventory, &s)?
    {
        let item = &mut result[&s.spec.id];
        let resources = async {
            if query.resources == Some(false) {
                return None;
            }
            c.resources(&s).await.ok()
        };
        let stats = if user.can("viewLogs") {
            let (stats, logs) = tokio::join!(resources, c.logs());
            item["logs"] = logs.ok().into();
            stats
        } else {
            resources.await
        };
        item["resources"] = stats.into();
    }
    Ok(Json(result))
}

pub async fn status(
    user: User,
    State(app): State<App>,
    Id(id): Id<String>,
) -> ApiResult<Json<Value>> {
    let s = get(&user, &app, &id).await?;
    Ok(Json(docker::status(&docker::inventory().await?, &s)?))
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Start {
    #[serde(default)]
    accept_eula: bool,
}

pub struct Operation {
    pub(crate) server: Arc<Server>,
    _guard: OwnedMutexGuard<()>,
}

impl FromRequestParts<App> for Operation {
    type Rejection = ApiError;

    async fn from_request_parts(parts: &mut Parts, app: &App) -> ApiResult<Self> {
        let user = User::from_request_parts(parts, app).await?;
        let Id(id) = Id::<String>::from_request_parts(parts, app)
            .await
            .map_err(|_| ApiError::Invalid)?;
        if !user.admin() {
            let path = parts
                .extensions
                .get::<axum::extract::MatchedPath>()
                .ok_or(ApiError::Forbidden)?
                .as_str();
            let right = match path {
                "/servers/{id}/command" => "useConsole",
                "/servers/{id}/version" => "changeServerVersion",
                "/servers/{id}/files" | "/servers/{id}/files/content" => {
                    if matches!(
                        parts.method,
                        axum::http::Method::GET | axum::http::Method::HEAD
                    ) {
                        "viewServerFiles"
                    } else {
                        "useServerFiles"
                    }
                }
                _ => return Err(ApiError::Forbidden),
            };
            user.require(right)?;
            if !user.can_see(&id) {
                return Err(ApiError::ServerNotFound);
            }
        }
        Self::acquire(app, &id).await
    }
}

impl Operation {
    pub(crate) async fn acquire(app: &App, id: &str) -> ApiResult<Self> {
        // Lock before releasing the registry so the ID cannot be reused in between.
        let servers = app.servers.read().await;
        let server = servers.get(id).ok_or(ApiError::ServerNotFound)?;
        let guard = server
            .operation
            .clone()
            .try_lock_owned()
            .map_err(|_| ApiError::Busy)?;
        Ok(Self {
            server: server.clone(),
            _guard: guard,
        })
    }
}

async fn control(op: Operation, action: docker::Action) -> ApiResult<Json<Value>> {
    docker::control(&op.server, action).await?;
    Ok(Json(docker::status(
        &docker::inventory().await?,
        &op.server,
    )?))
}

#[derive(Deserialize)]
pub struct Archive {
    confirm: String,
}

pub async fn archive(
    Operation {
        server,
        _guard: guard,
    }: Operation,
    State(app): State<App>,
    Json(data): Json<Archive>,
) -> ApiResult<Json<Value>> {
    let id = data.confirm;
    if id != server.spec.id || !real_dir(&server.dir) || server.dir != app.root.join(&id) {
        return Err(ApiError::Invalid);
    }
    let target = app.root.join(format!(".archive-{id}-{}", server.key));
    if target.try_exists().map_err(|_| ApiError::Internal)? {
        return Err(ApiError::ServerConflict);
    }
    // Finish the archive even if the client disconnects during the database commit.
    tokio::spawn(async move {
        let _guard = guard;
        docker::retire(&server).await?;
        let mut registry = app.servers.write().await;
        archive_files(&app.db, &id, &server.dir, &target).await?;
        registry.remove(&id);
        Ok::<_, ApiError>(())
    })
    .await
    .map_err(|_| ApiError::Internal)??;
    Ok(Json(json!({"archived":true})))
}

// A failed rename rolls back user grants. Keep the registry locked until both writes finish.
pub(crate) async fn archive_files(
    db: &sqlx::SqlitePool,
    id: &str,
    dir: &Path,
    target: &Path,
) -> ApiResult<()> {
    let mut tx = db.begin().await?;
    sqlx::query(
        "UPDATE users SET server_access = (SELECT json_group_array(value)
        FROM json_each(users.server_access) WHERE value <> ?1)
        WHERE EXISTS (SELECT 1 FROM json_each(users.server_access) WHERE value = ?1)",
    )
    .bind(id)
    .execute(&mut *tx)
    .await?;
    sqlx::query("DELETE FROM schedules WHERE server_id=?")
        .bind(id)
        .execute(&mut *tx)
        .await?;
    fs::rename(dir, target).map_err(|_| ApiError::Internal)?;
    if let Err(err) = tx.commit().await {
        if let Err(rollback) = fs::rename(target, dir) {
            eprintln!("Falha ao restaurar {id} após erro de banco: {rollback}");
        }
        return Err(err.into());
    }
    Ok(())
}

pub async fn start(op: Operation, body: Option<Json<Start>>) -> ApiResult<Json<Value>> {
    let accepted = body.is_some_and(|v| v.accept_eula);
    control(op, docker::Action::Start(accepted)).await
}

pub async fn stop(op: Operation) -> ApiResult<Json<Value>> {
    control(op, docker::Action::Stop).await
}

pub async fn restart(op: Operation) -> ApiResult<Json<Value>> {
    control(op, docker::Action::Restart).await
}

pub async fn resources(
    user: User,
    State(app): State<App>,
    Id(id): Id<String>,
) -> ApiResult<Json<Value>> {
    let s = get(&user, &app, &id).await?;
    Ok(Json(docker::container(&s).await?.resources(&s).await?))
}

pub async fn logs(
    user: User,
    State(app): State<App>,
    Id(id): Id<String>,
) -> ApiResult<Json<Value>> {
    user.require("viewLogs")?;
    let s = get(&user, &app, &id).await?;
    Ok(Json(
        json!({"logs":docker::container(&s).await?.logs().await?}),
    ))
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Command {
    command: String,
}

pub async fn command(op: Operation, Json(body): Json<Command>) -> ApiResult<Json<Value>> {
    let output = docker::command(&op.server, &body.command).await?;
    Ok(Json(json!({"output":output})))
}
