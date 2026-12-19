use super::*;
use crate::files::{extensions, worlds::backups};
use tempfile::NamedTempFile;

pub(crate) fn valid(version: &str, edition: Edition) -> bool {
    if version == "LATEST" {
        return true;
    }
    if version.len() > 15 {
        return false;
    }
    let parts: Vec<_> = version.split('.').collect();
    if !parts
        .iter()
        .all(|part| (1..=3).contains(&part.len()) && part.bytes().all(|b| b.is_ascii_digit()))
    {
        return false;
    }
    match edition {
        Edition::Java => (2..=3).contains(&parts.len()),
        // This panel publishes only the newer Bedrock NetherNet ports.
        Edition::Bedrock => (3..=4).contains(&parts.len()) && release(version) >= (1, 26, 50),
    }
}

fn release(version: &str) -> (u16, u16, u16) {
    let mut values = version.split('.').map(|p| p.parse().unwrap_or_default());
    (
        values.next().unwrap_or_default(),
        values.next().unwrap_or_default(),
        values.next().unwrap_or_default(),
    )
}

pub(crate) fn java_image(cfg: &Spec) -> &'static str {
    match release(&cfg.minecraft_version) {
        (1, 0..=16, _) => "itzg/minecraft-server:java8",
        (1, 17, _) => "itzg/minecraft-server:java16",
        (1, 18..=19, _) => "itzg/minecraft-server:java17",
        (1, 20, 0..=4) if cfg.server_type != "PAPER" => "itzg/minecraft-server:java17",
        (1, 20..=21, _) => "itzg/minecraft-server:java21",
        _ => "itzg/minecraft-server:latest",
    }
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Update {
    server_type: String,
    minecraft_version: String,
    backup: bool,
    confirm: String,
}

pub async fn change(
    op: Operation,
    State(app): State<App>,
    Json(update): Json<Update>,
) -> ApiResult<Json<Value>> {
    if update.confirm != op.server.spec.id {
        return Err(ApiError::Invalid);
    }
    let mut spec = op.server.spec.clone();
    spec.server_type = update.server_type;
    spec.minecraft_version = update.minecraft_version;
    spec.validate()?;
    crate::files::disk(op, true, move |old| {
        if old.pack.is_some() {
            return Err(ApiError::ActivePack);
        }
        commit(&app, old, None, Some((spec, update.backup)))
    })
    .await
}

pub(crate) fn switch_pack(app: &App, old: &Server, pack: Option<Pack>) -> ApiResult<Json<Value>> {
    commit(app, old, pack, None)
}
fn commit(
    app: &App,
    old: &Server,
    pack: Option<Pack>,
    change: Option<(Spec, bool)>,
) -> ApiResult<Json<Value>> {
    let path = old.dir.join("server.json");
    if !crate::files::metadata(&path)?.is_some_and(|m| m.is_file()) {
        return Err(ApiError::PendingVersion);
    }
    let mut stored: Stored =
        serde_json::from_slice(&fs::read(&path)?).map_err(|_| ApiError::PendingVersion)?;
    if stored.key != old.key
        || stored.installed_neoforge != old.installed_neoforge
        || stored.pack != old.pack
        || (old.pack.is_none() && stored.config != old.spec)
        || stored.config.validate()? != old.ports
        || stored.config.id != old.spec.id
        || stored.config.edition != old.spec.edition
    {
        return Err(ApiError::PendingVersion);
    }
    let mut backed_up = false;
    if let Some((spec, backup)) = change {
        if old.installed_neoforge.is_some() {
            return Err(ApiError::ActivePack);
        }
        if old.spec.server_type != spec.server_type {
            extensions::check_loader(old, &spec.server_type)?;
        }
        backed_up = backup && backups::before_update(old)?;
        stored.config = spec;
    }
    stored.pack = pack;
    let mut temp = NamedTempFile::new_in(&old.dir)?;
    serde_json::to_writer_pretty(&mut temp, &stored).map_err(|_| ApiError::Internal)?;
    temp.as_file().sync_all()?;
    let mut registry = app.servers.blocking_write();
    temp.persist(path).map_err(|e| e.error)?;
    // Retain the server identity, schedules, port reservation and operation lock.
    let mut next = Server::from_stored(stored, old.dir.clone(), old.ports.clone());
    next.operation = old.operation.clone();
    next.bind_ip = old.bind_ip;
    next.public_host = old.public_host.clone();
    let result = json!({"server":next.summary(),"backupCreated":backed_up});
    registry.insert(next.spec.id.clone(), Arc::new(next));
    Ok(Json(result))
}
