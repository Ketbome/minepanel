use serde::{Deserialize, Serialize};
use std::{fs, io, path::Path};

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Config {
    id: String,
    server_name: Option<String>,
    motd: Option<String>,
    port: Option<String>,
    server_type: Option<String>,
    active_pack: Option<crate::files::modpacks::Pack>,
}

// Keep the HTTP response independent of private server settings.
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Server {
    pub id: String,
    server_name: String,
    motd: String,
    port: String,
    server_type: String,
    active: bool,
}

fn value_or(value: Option<String>, fallback: &str) -> String {
    value
        .filter(|s| !s.is_empty())
        .unwrap_or_else(|| fallback.to_owned())
}

fn read_server(dir: &Path) -> io::Result<Option<Server>> {
    let path = dir.join("server.json");
    match fs::symlink_metadata(&path) {
        Err(err) if err.kind() == io::ErrorKind::NotFound => return Ok(None),
        Ok(meta) if !meta.is_file() => return Ok(None),
        result => result?,
    };
    let config: Config = serde_json::from_slice(&fs::read(path)?).map_err(|err| {
        io::Error::new(
            io::ErrorKind::InvalidData,
            format!(
                "server.json inválido na linha {}, coluna {}",
                err.line(),
                err.column()
            ),
        )
    })?;
    if dir.file_name() != Some(config.id.as_ref()) {
        return Err(io::Error::new(
            io::ErrorKind::InvalidData,
            "id diferente da pasta",
        ));
    }
    let mut data = dir.join("mc-data");
    let mut kind = config.server_type;
    if let Some(pack) = config.active_pack.filter(|p| p.valid()) {
        data = dir.join(pack.profile("mc-data"));
        kind = Some(pack.loader);
    }
    Ok(Some(Server {
        server_name: value_or(config.server_name, &config.id),
        id: config.id,
        motd: value_or(config.motd, "A Minecraft server"),
        port: value_or(config.port, "25565"),
        server_type: value_or(kind, "VANILLA"),
        active: data.try_exists()?,
    }))
}

pub fn read_catalog(root: &Path) -> io::Result<Vec<Server>> {
    let mut servers = Vec::new();
    for entry in fs::read_dir(root)? {
        let entry = entry?;
        if !entry.file_type()?.is_dir() || entry.file_name().to_string_lossy().starts_with('.') {
            continue;
        }
        match read_server(&entry.path()) {
            Ok(Some(server)) => servers.push(server),
            Ok(None) => {}
            Err(err) => eprintln!("Ignorando {:?}: {err}", entry.file_name()),
        }
    }
    servers.sort_unstable_by(|a, b| a.id.cmp(&b.id));
    Ok(servers)
}
