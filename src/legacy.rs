//! One-shot import from a stopped, read-only NestJS snapshot. No Docker commands.
pub(crate) mod integrations;
use crate::{
    db,
    files::worlds,
    servers::{self, Edition, Spec},
};
use serde_json::Value;
use sqlx::ConnectOptions;
use sqlx::{Connection, Row, SqliteConnection, sqlite::SqliteConnectOptions};
use std::{
    collections::{BTreeMap, BTreeSet},
    error::Error,
    fs,
    path::Path,
    sync::Arc,
};

type Result<T> = std::result::Result<T, Box<dyn Error>>;

fn copy_tree(from: &Path, to: &Path, audit: bool) -> Result<()> {
    if !servers::real_dir(from) {
        return Err(format!("Diretório inválido ou link em {}", from.display()).into());
    }
    if !audit {
        fs::create_dir(to)?;
    }
    for entry in fs::read_dir(from)? {
        let entry = entry?;
        let dest = to.join(entry.file_name());
        let kind = entry.file_type()?;
        if kind.is_dir() {
            copy_tree(&entry.path(), &dest, audit)?;
        } else if kind.is_file() {
            let size = entry.metadata()?.len();
            if !audit && fs::copy(entry.path(), dest)? != size {
                return Err("Arquivo alterado durante a cópia".into());
            }
        } else {
            return Err(format!("Link ou arquivo especial em {}", entry.path().display()).into());
        }
    }
    Ok(())
}

fn scalar(v: &Value) -> Result<String> {
    match v {
        Value::String(s) => Ok(s.clone()),
        Value::Number(n) => Ok(n.to_string()),
        _ => Err("Campo obrigatório ausente no server.json".into()),
    }
}

fn spec(v: &Value) -> Result<Spec> {
    if v["onlineMode"] == false
        || v["onlineMode"] == "false"
        || v["forceWorldCopy"] == true
        || v["envVars"].as_str().is_some_and(|s| !s.trim().is_empty())
        || v["extraPorts"].as_array().is_some_and(|p| !p.is_empty())
    {
        return Err(
            "Revise modo offline, mundo forçado, variáveis e portas adicionais antes de migrar"
                .into(),
        );
    }
    let raw = scalar(&v["maxMemory"])?.to_ascii_uppercase();
    let (n, unit) = if let Some(n) = raw.strip_suffix('G') {
        (n, 1024)
    } else {
        (raw.strip_suffix('M').unwrap_or(&raw), 1)
    };
    let memory_mb = n
        .parse::<u32>()?
        .checked_mul(unit)
        .ok_or("Memória inválida")?;
    Ok(Spec {
        id: scalar(&v["id"])?,
        server_name: scalar(&v["serverName"])?,
        edition: serde_json::from_value(v["edition"].clone())?,
        server_type: scalar(&v["serverType"])?.to_ascii_uppercase(),
        minecraft_version: scalar(&v["minecraftVersion"])?.to_ascii_uppercase(),
        port: scalar(&v["port"])?,
        max_players: scalar(&v["maxPlayers"])?.parse()?,
        memory_mb,
    })
}

// Import the already installed files only. Never forward provider keys or fetch a newer pack.
fn installed_loader(config: &mut Value, id: &str, pins: &str) -> Result<Option<String>> {
    if config["serverType"] != "AUTO_CURSEFORGE" {
        return Ok(None);
    }
    let mut entries = pins
        .split(',')
        .filter_map(|p| p.trim().split_once('='))
        .filter(|(name, _)| *name == id);
    let Some((mc, loader)) = entries.next().and_then(|(_, v)| v.split_once('/')) else {
        return Err(format!(
            "{id}: confira Minecraft e NeoForge no log antes de definir LEGACY_NEOFORGE."
        )
        .into());
    };
    if entries.next().is_some() || !mc.starts_with("26.") || mc.split('.').count() != 2 {
        return Err("Confira LEGACY_NEOFORGE. Esperado id=26.x/26.x.y.z.".into());
    }
    config["serverType"] = Value::from("NEOFORGE");
    config["minecraftVersion"] = Value::from(mc);
    Ok(Some(loader.to_owned()))
}

fn verify_installed_pack(path: &Path, mc: &str, build: &str) -> Result<()> {
    use std::io::Read;
    let mut log = String::new();
    fs::File::open(path.join("logs/latest.log"))?
        .take(16 * 1024 * 1024)
        .read_to_string(&mut log)?;
    let marker = format!("NeoForge mod loading, version {build}, for MC {mc}");
    if !log
        .lines()
        .any(|line| line.contains("NEOFORGE-MOD") && line.trim_end().ends_with(&marker))
        || !log
            .lines()
            .any(|line| line.contains("DedicatedServer") && line.contains("Done ("))
    {
        return Err("Confirme as versões e a inicialização completa em logs/latest.log.".into());
    }
    if !fs::read_dir(path.join("mods"))?.any(|item| {
        item.is_ok_and(|e| {
            e.path().extension().is_some_and(|ext| ext == "jar")
                && e.metadata().is_ok_and(|m| m.is_file() && m.len() > 0)
        })
    }) {
        return Err("O pacote instalado não contém JARs em mods.".into());
    }
    Ok(())
}

fn import_servers(
    source: &Path,
    root: &Path,
    audit: bool,
    pins: &str,
) -> Result<BTreeMap<String, Arc<servers::Server>>> {
    fs::create_dir(root)?;
    let mut all = BTreeMap::new();
    for entry in fs::read_dir(source)? {
        let entry = entry?;
        let dir = entry.path();
        let kind = entry.file_type()?;
        if kind.is_symlink() {
            return Err("Link na pasta de servidores".into());
        }
        if !kind.is_dir() {
            continue;
        }
        let id = entry
            .file_name()
            .into_string()
            .map_err(|_| "Nome de pasta inválido")?;
        let file = dir.join("server.json");
        if !file.try_exists()? && id.starts_with('.') {
            continue;
        }
        if !servers::real_dir(&dir) || !fs::symlink_metadata(&file).is_ok_and(|m| m.is_file()) {
            return Err(format!("{id}: necessário server.json válido").into());
        }
        let mut config: Value = serde_json::from_slice(&fs::read(file)?)?;
        let loader = installed_loader(&mut config, &id, pins)?;
        let spec = spec(&config).map_err(|e| format!("{id}: {e}"))?;
        if spec.id != id {
            return Err(format!("{id}: ID diferente da pasta").into());
        }
        let s = servers::save_with_loader(root, spec, &all, loader)
            .map_err(|e| format!("{id}: configuração incompatível ({e:?})"))?;
        let data = dir.join("mc-data");
        if data.try_exists()? {
            copy_tree(&data, &s.data_dir(), audit)?;
            let level = config["worldLevelName"]
                .as_str()
                .filter(|s| !s.is_empty())
                .unwrap_or("world");
            if !worlds::valid_level(level) {
                return Err(format!("{id}: nome do mundo inválido").into());
            }
            let mut path = if audit { data.clone() } else { s.data_dir() };
            if let Some(build) = &s.installed_neoforge {
                verify_installed_pack(&path, &s.spec.minecraft_version, build)
                    .map_err(|e| format!("{id}: confira a instalação CurseForge. {e}"))?;
                eprintln!(
                    "{id}: pacote instalado com NeoForge {build}. Teste uma cópia antes da troca."
                );
            }
            if s.spec.edition == Edition::Bedrock {
                path.push("worlds")
            }
            if !path
                .join(level)
                .join("level.dat")
                .metadata()
                .is_ok_and(|m| m.is_file() && m.len() > 0)
            {
                return Err(format!("{id}: confira worldLevelName e level.dat na cópia").into());
            }
            fs::write(s.dir.join("world.txt"), level)?;
        } else if s.installed_neoforge.is_some()
            || config["serverExists"] == true
            || dir.join("docker-compose.yml").try_exists()?
        {
            return Err(format!("{id}: mc-data ausente. Confira os volumes originais").into());
        }
        if config["enableBackup"] == true {
            eprintln!("{id}: reconfigure o backup automático antes de iniciar.")
        }
        all.insert(id, Arc::new(s));
    }
    Ok(all)
}

async fn table(old: &mut SqliteConnection, name: &str) -> Result<bool> {
    Ok(sqlx::query_scalar(
        "SELECT EXISTS(SELECT 1 FROM sqlite_schema WHERE type='table' AND name=?)",
    )
    .bind(name)
    .fetch_one(old)
    .await?)
}

async fn convert(origin: &Path, out: &Path, audit: bool) -> Result<()> {
    let file = origin.join("data/minepanel.db");
    if !servers::real_dir(&origin.join("data"))
        || !servers::real_dir(&origin.join("servers"))
        || !fs::symlink_metadata(&file)?.is_file()
    {
        return Err("Cópia inválida. Esperava data/minepanel.db e servers/".into());
    }
    if origin.join("data/velocity").try_exists()? || origin.join("data/proxy").try_exists()? {
        return Err(
            "Proxy Minecraft detectado. Revise rotas e autenticação antes da troca.".into(),
        );
    }
    let mut old = SqliteConnectOptions::new()
        .filename(file)
        .read_only(true)
        .connect()
        .await?;
    let integrity: String = sqlx::query_scalar("PRAGMA quick_check")
        .fetch_one(&mut old)
        .await?;
    if integrity != "ok" {
        return Err("Falha na verificação do SQLite de origem".into());
    }
    if table(&mut old, "instance_settings").await?
        && sqlx::query_scalar::<_, bool>(
            "SELECT EXISTS(SELECT 1 FROM instance_settings
         WHERE oidc_disable_password_login=1 OR COALESCE(oidc_issuer,'')<>'')",
        )
        .fetch_one(&mut old)
        .await?
    {
        return Err("OIDC configurado. Não substitua o login externo pelo login local.".into());
    }
    let rows = sqlx::query(
        "SELECT id,username,email,password,role,isActive,permissions,serverAccess,
         oidc_subject,unixepoch(created_at) AS created FROM users",
    )
    .fetch_all(&mut old)
    .await?;
    let db = db::open(&out.join("minepanel-rust.sqlite3")).await?;
    let mut tx = db.begin().await?;
    let mut admin = false;
    let mut grants = BTreeSet::new();
    for row in &rows {
        let id: i64 = row.try_get("id")?;
        let name: String = row.try_get("username")?;
        let role: String = row.try_get("role")?;
        let active: bool = row.try_get("isActive")?;
        let Some(password) = row.try_get::<Option<String>, _>("password")? else {
            return Err(format!("Conta {id} sem senha local").into());
        };
        if row.try_get::<Option<String>, _>("oidc_subject")?.is_some() {
            return Err(format!("Conta {id} exige migração do login externo").into());
        }
        let hash = password
            .parse::<bcrypt::HashParts>()
            .map_err(|_| format!("Conta {id} com hash inválido"))?;
        if !(4..=16).contains(&hash.get_cost())
            || name.trim() != name
            || name.contains('@')
            || name.is_empty()
        {
            return Err(format!("Conta {id} incompatível com login local").into());
        }
        let access: BTreeSet<String> = serde_json::from_str(
            row.try_get::<Option<&str>, _>("serverAccess")?
                .unwrap_or("[]"),
        )?;
        grants.extend(access.iter().cloned());
        let mut permissions: BTreeMap<String, bool> = serde_json::from_str(
            row.try_get::<Option<&str>, _>("permissions")?
                .unwrap_or("{}"),
        )?;
        let all = permissions.remove("accessAllServers").unwrap_or_default();
        if permissions
            .keys()
            .any(|key| !crate::users::PERMISSIONS.contains(&key.as_str()))
        {
            return Err(format!("Conta {id} com permissão desconhecida. Revise a origem.").into());
        }
        admin |= active && role == "ADMIN";
        sqlx::query("INSERT INTO users(id,username,email,password_hash,role,active,all_servers,server_access,permissions,created_at)
          VALUES(?,?,lower(?),?,?,?,?,?,?,?)")
            .bind(id).bind(name).bind(row.try_get::<Option<String>,_>("email")?).bind(password).bind(role)
            .bind(active).bind(all).bind(serde_json::to_string(&access)?).bind(serde_json::to_string(&permissions)?)
            .bind(row.try_get::<i64,_>("created")?).execute(&mut *tx).await?;
    }
    if !admin {
        return Err("Não existe administrador local ativo na origem".into());
    }
    let pins = std::env::var("LEGACY_NEOFORGE").unwrap_or_default();
    let servers = import_servers(&origin.join("servers"), &out.join("servers"), audit, &pins)?;
    if grants.iter().any(|id| !servers.contains_key(id)) {
        return Err("Existem permissões para servidores ausentes. Verifique a cópia.".into());
    }
    if table(&mut old, "scheduled_tasks").await? {
        let zone = std::env::var("LEGACY_TZ").unwrap_or_else(|_| "UTC".into());
        let tasks =
            sqlx::query("SELECT *,unixepoch(next_run_at) AS scheduled_epoch,unixepoch(last_run_at) AS last_epoch FROM scheduled_tasks")
                .fetch_all(&mut old)
                .await?;
        for task in tasks {
            let id: i64 = task.try_get("id")?;
            let server: String = task.try_get("server_id")?;
            let key = &servers.get(&server).ok_or("Tarefa sem servidor")?.key;
            let kind: &str = task.try_get("type")?;
            let at: i64 = task.try_get("scheduled_epoch")?;
            let last: Option<i64> = task.try_get("last_epoch")?;
            if last.is_none() && task.try_get::<Option<String>, _>("last_run_at")?.is_some() {
                return Err(format!("Data de execução inválida na tarefa {id}").into());
            }
            let (minutes, cron) = match task.try_get::<&str, _>("schedule_kind")? {
                "interval" => {
                    let minutes: i64 = task.try_get("interval_minutes")?;
                    if !(1..=525600).contains(&minutes) {
                        return Err(format!("Intervalo inválido na tarefa {id}").into());
                    }
                    (minutes, None)
                }
                "cron" => {
                    let expr: &str = task.try_get("cron_expression")?;
                    crate::schedules::cron_next(expr, &zone, at)
                        .ok_or_else(|| format!("Cron ou fuso inválido na tarefa {id}"))?;
                    (0, Some(expr))
                }
                _ => return Err(format!("Agenda desconhecida na tarefa {id}").into()),
            };
            let payload: Option<String> = task.try_get("command")?;
            let index: i64 = task.try_get("announcement_index")?;
            if index < 0 || !crate::schedules::valid_payload(kind, payload.as_deref()) {
                return Err(format!("Tipo ou conteúdo inválido na tarefa {id}").into());
            }
            sqlx::query("INSERT INTO schedules(id,server_id,server_key,kind,next_at,minutes,keep,stop_for_backup,enabled,
                name,cron,timezone,payload,announcement_index,previously_enabled,last_at,message)
                VALUES(?,?,?,?,?,?,0,0,0,?,?,?,?,?,?,?,?)")
                .bind(id).bind(server).bind(key).bind(kind).bind(at).bind(minutes)
                .bind(task.try_get::<String,_>("name")?).bind(cron).bind(&zone).bind(payload).bind(index)
                .bind(task.try_get::<bool,_>("enabled")?).bind(last)
                .bind(task.try_get::<Option<String>,_>("last_result")?).execute(&mut *tx).await?;
        }
    }
    integrations::import(&mut old, &mut tx, out).await?;
    tx.commit().await?;
    integrations::verify(&db, out).await?;
    let tasks: i64 = sqlx::query_scalar("SELECT count(*) FROM schedules")
        .fetch_one(&db)
        .await?;
    let delegated: i64 = sqlx::query_scalar(
        "SELECT count(*) FROM users WHERE role='USER' AND
          (all_servers OR json_array_length(server_access)>0 OR EXISTS (SELECT 1 FROM json_each(permissions) WHERE value=1))")
        .fetch_one(&db).await?;
    eprintln!("{tasks} tarefas pausadas. {delegated} contas com permissões delegadas.");
    db.close().await;
    old.close().await?;
    eprintln!(
        "{} contas e {} servidores convertidos. Tarefas importadas ficam pausadas.",
        rows.len(),
        servers.len()
    );
    Ok(())
}

pub async fn audit(source: &Path) -> Result<()> {
    let tmp = tempfile::tempdir()?;
    convert(&source.canonicalize()?, tmp.path(), true).await?;
    eprintln!("Simulação concluída. Conversão temporária descartada.");
    Ok(())
}

#[cfg(test)]
#[test]
fn curseforge_requires_explicit_matching_installed_neoforge() {
    let tmp = tempfile::tempdir().unwrap();
    let root = tmp.path();
    let source = root.join("servers");
    let server = source.join("test");
    let data = server.join("mc-data");
    for d in ["mods", "logs", "world"] {
        fs::create_dir_all(data.join(d)).unwrap();
    }
    fs::write(data.join("world/level.dat"), b"world").unwrap();
    fs::write(data.join("mods/example.jar"), b"test").unwrap();
    fs::write(data.join("logs/latest.log"),"[ne.ne.ne.co.NeoForgeMod/NEOFORGE-MOD]: NeoForge mod loading, version 26.2.0.95, for MC 26.2\n[minecraft/DedicatedServer]: Done (1s)!").unwrap();
    fs::write(server.join("server.json"),serde_json::json!({"id":"test","serverName":"test","serverType":"AUTO_CURSEFORGE","edition":"JAVA","maxPlayers":"10","maxMemory":"4G","port":"25565","cfApiKey":"do-not-copy"}).to_string()).unwrap();
    for (i, pin) in ["", "test=26.2/26.2.0.94", "test=26.2/bad"]
        .into_iter()
        .enumerate()
    {
        assert!(import_servers(&source, &root.join(i.to_string()), true, pin).is_err());
    }
    let dest = root.join("converted");
    import_servers(&source, &dest, false, "test=26.2/26.2.0.95").unwrap();
    let saved = servers::load(&dest).unwrap().into_inner();
    assert_eq!(
        saved["test"].installed_neoforge.as_deref(),
        Some("26.2.0.95")
    );
    assert_eq!(saved["test"].spec.minecraft_version, "26.2");
    assert!(
        !fs::read_to_string(dest.join("test/server.json"))
            .unwrap()
            .contains("do-not-copy")
    );
    assert_eq!(
        fs::read(dest.join("test/mc-data/mods/example.jar")).unwrap(),
        b"test"
    );
}

pub async fn migrate(source: &Path, dest: &Path) -> Result<()> {
    let origin = source.canonicalize()?;
    let dest = std::path::absolute(dest)?;
    let parent = dest.parent().ok_or("Destino inválido")?.canonicalize()?;
    if parent.starts_with(&origin) || fs::symlink_metadata(&dest).is_ok() {
        return Err("Use uma pasta nova fora da cópia de origem".into());
    }
    let staging = tempfile::Builder::new()
        .prefix(".migration-")
        .tempdir_in(parent)?;
    convert(&origin, staging.path(), false).await?;
    fs::rename(staging.path(), dest)?;
    Ok(())
}
