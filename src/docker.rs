mod libraries;
pub mod live;
pub mod monitor;
use crate::{
    error::{ApiError, ApiResult},
    servers::{Edition, Server},
};
pub(crate) use libraries::enabled as native_libraries;
#[cfg(test)]
pub(crate) use libraries::remove_test_volume;
use serde_json::{Value, json};
use std::{collections::HashMap, process::Stdio, time::Duration};
use tokio::{
    io::{AsyncRead, AsyncReadExt, AsyncWriteExt},
    process::Command,
    sync::Semaphore,
    time::timeout,
};

const LABEL: &str = "io.minepanel.rust.server";
#[cfg(test)]
mod tests;
#[cfg(test)]
pub(crate) use tests::start_player_benchmark;
static SLOTS: Semaphore = Semaphore::const_new(8);

#[cfg(windows)]
const ENGINE: &str = "npipe:////./pipe/dockerDesktopLinuxEngine";
#[cfg(not(windows))]
const ENGINE: &str = "unix:///var/run/docker.sock";

async fn read_output(mut pipe: impl AsyncRead + Unpin, keep_tail: bool) -> std::io::Result<String> {
    // Keep draining both pipes to avoid blocking a verbose container or image pull.
    let mut bytes = Vec::new();
    let mut chunk = [0; 8192];
    loop {
        let count = pipe.read(&mut chunk).await?;
        if count == 0 {
            break;
        }
        bytes.extend_from_slice(&chunk[..count]);
        if bytes.len() > 512 * 1024 {
            if !keep_tail {
                return Err(std::io::Error::other("Docker output too large"));
            }
            bytes.drain(..256 * 1024);
        }
    }
    Ok(String::from_utf8_lossy(&bytes).into_owned())
}

fn docker_command(args: &[&str], input: bool) -> Command {
    let mut command = Command::new("docker");
    command
        .args(["--host", ENGINE])
        .args(args)
        .env_remove("DOCKER_CONTEXT")
        .env_remove("DOCKER_HOST")
        .env("COMPOSE_DISABLE_ENV_FILE", "1")
        .stdin(if input { Stdio::piped() } else { Stdio::null() })
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .kill_on_drop(true);
    #[cfg(windows)]
    command.creation_flags(0x08000000);
    command
}
async fn cli(args: &[&str], input: Option<&[u8]>, seconds: u64) -> ApiResult<String> {
    let _permit = SLOTS.try_acquire().map_err(|_| ApiError::Busy)?;
    let mut command = docker_command(args, input.is_some());
    let mut child = command.spawn().map_err(|_| ApiError::Docker)?;
    let stdout = child.stdout.take().ok_or(ApiError::Internal)?;
    let stderr = child.stderr.take().ok_or(ApiError::Internal)?;
    let logs = args.first() == Some(&"logs");
    let result = timeout(Duration::from_secs(seconds), async {
        if let Some(mut pipe) = child.stdin.take() {
            pipe.write_all(input.unwrap_or_default()).await?;
        }
        tokio::try_join!(
            child.wait(),
            read_output(stdout, logs),
            read_output(stderr, true)
        )
    })
    .await
    .map_err(|_| ApiError::Timeout)?;
    let (code, out, err) = result.map_err(|_| ApiError::Operation)?;
    if !code.success() {
        let msg = err.to_ascii_lowercase();
        if msg.contains("port is already allocated")
            || msg.contains("ports are not available")
            || msg.contains("address already in use")
        {
            return Err(ApiError::Port);
        }
        if args.first() == Some(&"ps")
            || msg.contains("failed to connect")
            || msg.contains("cannot connect")
        {
            return Err(ApiError::Docker);
        }
        return Err(ApiError::Operation);
    }
    if logs {
        Ok(format!("{out}{err}"))
    } else {
        Ok(out.trim().to_owned())
    }
}

#[derive(Clone)]
pub struct Container {
    id: String,
    state: String,
    description: String,
    owner: String,
    runtime: String,
}
pub type Inventory = HashMap<String, Container>;

pub async fn inventory() -> ApiResult<Inventory> {
    let out = cli(
        &[
            "ps",
            "--all",
            "--no-trunc",
            "--filter",
            &format!("label={LABEL}"),
            "--format",
            r#"{{.ID}}|{{.Names}}|{{.State}}|{{.Label "io.minepanel.rust.server"}}|{{.Label "io.minepanel.rust.runtime"}}|{{.Status}}"#,
        ],
        None,
        10,
    )
    .await?;
    let mut items = HashMap::new();
    for line in out.lines() {
        let fields = line.splitn(6, '|').collect::<Vec<_>>();
        let [id, name, state, owner, runtime, description] = fields.as_slice() else {
            return Err(ApiError::Operation);
        };
        if id.len() != 64 || !id.bytes().all(|c| c.is_ascii_hexdigit()) {
            return Err(ApiError::Operation);
        }
        items.insert(
            name.to_string(),
            Container {
                id: id.to_string(),
                state: state.to_string(),
                description: description.to_string(),
                owner: owner.to_string(),
                runtime: runtime.to_string(),
            },
        );
    }
    Ok(items)
}

pub fn owned<'a>(items: &'a Inventory, server: &Server) -> ApiResult<Option<&'a Container>> {
    let found = items.get(&server.name());
    if found.is_some_and(|c| c.owner != server.key) {
        return Err(ApiError::Unavailable);
    }
    Ok(found)
}

pub fn status(items: &Inventory, server: &Server) -> ApiResult<Value> {
    let Some(c) = owned(items, server)? else {
        return Ok(json!({"state":"missing","health":null}));
    };
    let health = if c.description.contains("(healthy)") {
        Some("healthy")
    } else if c.description.contains("(unhealthy)") {
        Some("unhealthy")
    } else if c.description.contains("health: starting") {
        Some("starting")
    } else {
        None
    };
    Ok(json!({"state":c.state,"health":health,"versionPending":c.runtime!=runtime(server)}))
}

fn runtime(server: &Server) -> String {
    let mut label = format!(
        "{}:{}",
        server.spec.server_type, server.spec.minecraft_version
    );
    if let Some(pack) = &server.pack {
        label.push_str(&format!(":{}", pack.id));
    } else if let Some(build) = &server.installed_neoforge {
        label.push_str(&format!(":neoforge-{build}"));
    }
    if native_libraries(server) {
        label.push_str(":libraries-v1");
    }
    if !server.bind_ip.is_loopback() {
        label.push_str(&format!(":bind-{}", server.bind_ip));
    }
    label
}

fn compose(server: &Server, level: Option<&str>) -> Value {
    let cfg = &server.spec;
    let port = &cfg.port;
    let mut env =
        json!({"EULA":"TRUE","MAX_PLAYERS":cfg.max_players.to_string(),"ONLINE_MODE":"TRUE"});
    env["VERSION"] = json!(cfg.minecraft_version);
    let (image, ports, memory) = match cfg.edition {
        Edition::Java => {
            env["TYPE"] = json!(cfg.server_type);
            if server.pack.is_none()
                && let Some(build) = &server.installed_neoforge
            {
                env["NEOFORGE_VERSION"] = json!(build);
            }
            env["MEMORY"] = json!(format!("{}M", cfg.memory_mb));
            env["MOTD"] = json!(cfg.server_name);
            env["ENABLE_RCON"] = json!("TRUE");
            (
                crate::servers::version::java_image(cfg),
                vec![format!("{}:{port}:25565/tcp", server.bind_ip)],
                cfg.memory_mb + 1024,
            )
        }
        Edition::Bedrock => {
            let ports = &server.ports;
            let range = format!("{}-{}", ports.start() + 1, ports.end());
            env["SERVER_NAME"] = json!(cfg.server_name);
            env["TRANSPORT"] = json!("nethernet");
            env["SERVER_UDP_PORTS"] = json!(format!("127.0.0.1:{range}:{range}"));
            (
                "itzg/minecraft-bedrock-server:latest",
                vec![
                    format!("127.0.0.1:{port}:19132/tcp"),
                    format!("127.0.0.1:{range}:{range}/udp"),
                ],
                cfg.memory_mb,
            )
        }
    };
    if let Some(level) = level {
        let key = match cfg.edition {
            Edition::Java => "LEVEL",
            Edition::Bedrock => "LEVEL_NAME",
        };
        env[key] = json!(level);
    }
    let source = server
        .pack
        .as_ref()
        .map_or_else(|| "mc-data".to_owned(), |p| p.profile("mc-data"));
    let mut volumes = vec![
        json!({"type":"bind","source":format!("./{source}"),"target":"/data","bind":{"create_host_path":false}}),
    ];
    if let Some(pack) = &server.pack {
        env["TYPE"] = json!("MODRINTH");
        env["MODRINTH_MODPACK"] = json!("/packs/active.mrpack");
        volumes.push(json!({"type":"bind","source":format!("./pack-{}.mrpack",pack.id),"target":"/packs/active.mrpack","read_only":true,"bind":{"create_host_path":false}}));
    }
    let mut manifest = json!({"services":{"mc":{
        "image":image,"container_name":server.name(),"labels":{(LABEL):server.key,"io.minepanel.rust.runtime":runtime(server)},
        "ports":ports,"environment":env,"mem_limit":format!("{memory}m"),
        "volumes":volumes,
        "tty":true,"stdin_open":true,"stop_grace_period":"90s","restart":"no",
        "logging":{"driver":"json-file","options":{"max-size":"10m","max-file":"3"}}
    }}});
    if native_libraries(server) {
        libraries::mount(server, &mut manifest);
    }
    manifest
}

async fn project(s: &Server, manifest: &Value, operation: &[&str]) -> ApiResult<String> {
    let dir = std::path::absolute(&s.dir).map_err(|_| ApiError::Internal)?;
    let name = s.name();
    let mut args = vec![
        "compose",
        "--progress",
        "quiet",
        "--project-directory",
        dir.to_str().ok_or(ApiError::Invalid)?,
        "--project-name",
        &name,
        "-f",
        "-",
    ];
    args.extend_from_slice(operation);
    cli(&args, Some(manifest.to_string().as_bytes()), 600).await
}

pub enum Action {
    Start(bool),
    Stop,
    Restart,
}

pub async fn require_stopped(server: &Server) -> ApiResult<()> {
    if let Some(c) = owned(&inventory().await?, server)?
        && !matches!(c.state.as_str(), "created" | "exited")
    {
        return Err(ApiError::StopRequired);
    }
    Ok(())
}

// Restart only the exact container we stopped, even if the backup itself failed.
pub async fn stop_for_backup(server: &Server, allow_stop: bool) -> ApiResult<Option<String>> {
    let items = inventory().await?;
    let Some(c) = owned(&items, server)? else {
        return Ok(None);
    };
    match c.state.as_str() {
        "exited" | "created" => Ok(None),
        "running" if allow_stop => {
            cli(&["stop", "--time", "90", &c.id], None, 110)
                .await
                .map_err(|_| ApiError::ResumeFailed)?;
            Ok(Some(c.id.clone()))
        }
        _ => Err(ApiError::StopRequired),
    }
}

pub async fn resume_after_backup(server: &Server, id: &str) -> ApiResult<()> {
    let c = container(server).await?;
    if c.id != id {
        return Err(ApiError::Unavailable);
    }
    if c.state == "running" {
        return Ok(());
    }
    if c.state != "exited" {
        return Err(ApiError::Unavailable);
    }
    cli(&["start", id], None, 90).await?;
    Ok(())
}

pub async fn retire(server: &Server) -> ApiResult<()> {
    let items = inventory().await?;
    if let Some(container) = owned(&items, server)? {
        if !matches!(container.state.as_str(), "created" | "exited") {
            return Err(ApiError::Unavailable);
        }
        // No force and no volume removal. A concurrent start causes rm to fail.
        cli(&["container", "rm", &container.id], None, 20).await?;
        // The service is gone. Clean up only the network of its private Compose project.
        let network = format!("{}_default", server.name());
        let label = format!("label=com.docker.compose.project={}", server.name());
        let list = ["network", "ls", "--filter", &label, "--format", "{{.Name}}"];
        if let Ok(names) = cli(&list, None, 10).await
            && names.lines().any(|name| name == network)
        {
            let _ = cli(&["network", "rm", &network], None, 10).await;
        }
    }
    Ok(())
}

pub async fn control(s: &Server, action: Action) -> ApiResult<()> {
    let items = inventory().await?;
    let item = owned(&items, s)?;
    match (action, item) {
        (Action::Start(false), None) => return Err(ApiError::Eula),
        (Action::Start(_), _)
            if item.is_none_or(|c| matches!(c.state.as_str(), "created" | "exited")) =>
        {
            crate::files::modpacks::verify(s).await?;
            s.ensure_world()?;
            if native_libraries(s) {
                libraries::validate_mount(s)?;
            }
            let level = crate::files::worlds::selected(s)?;
            if let Some(c) = item
                && level.is_none()
                && c.runtime == runtime(s)
            {
                cli(&["start", &c.id], None, 90).await?;
            } else {
                // Compose updates the stopped service when its version or selected world changes.
                let mut args = vec!["up", "-d", "--no-build", "--pull", "missing"];
                if item.is_none() {
                    args.push("--no-recreate");
                }
                args.push("mc");
                let manifest = compose(s, level.as_deref());
                if native_libraries(s) {
                    libraries::prepare(s, &manifest).await?;
                }
                project(s, &manifest, &args).await?;
            }
        }
        (Action::Stop, Some(c)) if matches!(c.state.as_str(), "running" | "restarting") => {
            cli(&["stop", "--time", "90", &c.id], None, 110).await?;
        }
        (Action::Restart, Some(c)) if c.state == "running" => {
            crate::files::modpacks::verify(s).await?;
            s.ensure_world()?;
            if native_libraries(s) {
                libraries::validate_mount(s)?;
            }
            cli(&["restart", "--time", "90", &c.id], None, 120).await?;
        }
        _ => return Err(ApiError::Unavailable),
    }
    Ok(())
}

pub async fn container(s: &Server) -> ApiResult<Container> {
    owned(&inventory().await?, s)?
        .cloned()
        .ok_or(ApiError::Unavailable)
}

impl Container {
    fn running_id(&self) -> ApiResult<&str> {
        if self.state != "running" {
            return Err(ApiError::Unavailable);
        }
        Ok(&self.id)
    }

    pub async fn logs(&self) -> ApiResult<String> {
        cli(&["logs", "--tail", "100", &self.id], None, 12).await
    }

    pub async fn resources(&self, server: &Server) -> ApiResult<Value> {
        let id = self.running_id()?;
        if let Some(stats) = live::latest(server, self) {
            return Ok(stats);
        }
        let args = ["stats", "--no-stream", "--format", "{{json .}}", id];
        let out = cli(&args, None, 12).await?;
        let mut stats = live::sample(&out)?;
        server.monitor.attach(id, &mut stats);
        Ok(stats)
    }
}

pub async fn command(s: &Server, raw: &str) -> ApiResult<String> {
    if !valid_command(raw, 512) {
        return Err(ApiError::Invalid);
    }
    execute_command(s, raw).await
}
pub(crate) fn valid_command(raw: &str, limit: usize) -> bool {
    let line = raw.trim().trim_start_matches('/').trim();
    line.len() <= limit
        && !raw.chars().any(char::is_control)
        && line.starts_with(|c: char| c.is_ascii_alphanumeric())
}
pub(crate) async fn scheduled_command(s: &Server, raw: &str) -> ApiResult<String> {
    if !valid_command(raw, 2048) {
        return Err(ApiError::Invalid);
    }
    execute_command(s, raw).await
}
async fn execute_command(s: &Server, raw: &str) -> ApiResult<String> {
    let line = raw.trim().trim_start_matches('/').trim();
    let target = container(s).await?;
    let tool = match s.spec.edition {
        Edition::Java => "rcon-cli",
        Edition::Bedrock => "send-command",
    };
    cli(&["exec", target.running_id()?, tool, line], None, 15).await
}
pub async fn recent_list(s: &Server, since: Duration) -> ApiResult<String> {
    let c = container(s).await?;
    let stamp = format!("{}.{:09}", since.as_secs(), since.subsec_nanos());
    tokio::time::sleep(Duration::from_millis(550)).await;
    cli(
        &["logs", "--since", &stamp, "--tail", "50", &c.id],
        None,
        10,
    )
    .await
}
