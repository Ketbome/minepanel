use crate::{
    docker,
    error::{ApiError, ApiResult},
    files,
    servers::{Edition, Operation, Server},
};
use axum::Json;
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::{collections::BTreeMap, fs::File, io::Read};

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Request {
    action: Action,
    #[serde(default)]
    name: String,
}

#[derive(Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
enum Action {
    List,
    Kick,
    Ban,
    Pardon,
    Op,
    Deop,
    Allow,
    Remove,
    WhitelistOn,
    WhitelistOff,
}

fn valid_name(name: &str, edition: Edition) -> bool {
    !name.is_empty()
        && name.trim() == name
        && match edition {
            Edition::Java => {
                name.len() <= 16 && name.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'_')
            }
            Edition::Bedrock => {
                name.chars().count() <= 16
                    && name
                        .chars()
                        .all(|c| c.is_alphanumeric() || " _-#".contains(c))
            }
        }
}

fn command(req: &Request, edition: Edition) -> ApiResult<String> {
    let java = edition == Edition::Java;
    let (verb, target) = match req.action {
        Action::List => ("list", false),
        Action::Op => ("op", true),
        Action::Deop => ("deop", true),
        Action::Kick => ("kick", true),
        Action::Ban if java => ("ban", true),
        Action::Pardon if java => ("pardon", true),
        Action::WhitelistOn if java => ("whitelist on", false),
        Action::WhitelistOff if java => ("whitelist off", false),
        Action::Allow => (
            if java {
                "whitelist add"
            } else {
                "allowlist add"
            },
            true,
        ),
        Action::Remove => (
            if java {
                "whitelist remove"
            } else {
                "allowlist remove"
            },
            true,
        ),
        _ => return Err(ApiError::Unsupported),
    };
    if !target {
        return if req.name.is_empty() {
            Ok(verb.into())
        } else {
            Err(ApiError::Invalid)
        };
    }
    if !valid_name(&req.name, edition) {
        return Err(ApiError::Invalid);
    }
    if java {
        Ok(format!("{verb} {}", req.name))
    } else {
        Ok(format!("{verb} \"{}\"", req.name))
    }
}

#[derive(Default, Serialize)]
struct Player {
    name: String,
    operator: bool,
    allowed: bool,
    banned: bool,
}

fn read_list(server: &Server, path: &str) -> ApiResult<Vec<Value>> {
    let root = server.data_dir();
    if files::metadata(&root)?.is_none() {
        return Ok(vec![]);
    }
    let path = files::resolve(&root, path)?;
    if !path.exists() {
        return Ok(vec![]);
    }
    if !path.is_file() {
        return Err(ApiError::Invalid);
    }
    let mut bytes = Vec::new();
    File::open(path)?
        .take(2 * 1024 * 1024 + 1)
        .read_to_end(&mut bytes)?;
    if bytes.len() > 2 * 1024 * 1024 {
        return Err(ApiError::FileLimit);
    }
    serde_json::from_slice(&bytes).map_err(|_| ApiError::Invalid)
}

// Expose only player names and roles, never IPs, identifiers or ban metadata.
fn roster(s: &Server) -> ApiResult<Json<Value>> {
    let mut players = BTreeMap::<String, Player>::new();
    let mut warnings = Vec::new();
    let paths: &[&str] = match s.spec.edition {
        Edition::Java => &[
            "usercache.json",
            "ops.json",
            "whitelist.json",
            "banned-players.json",
        ],
        Edition::Bedrock => &["allowlist.json", "permissions.json"],
    };
    let mut names = BTreeMap::new();
    for &path in paths {
        let entries = match read_list(s, path) {
            Ok(v) => v,
            Err(_) => {
                warnings.push(path);
                continue;
            }
        };
        for entry in entries {
            let xuid = entry["xuid"].as_str();
            let name = entry["name"]
                .as_str()
                .or_else(|| names.get(xuid?).map(String::as_str));
            let Some(name) = name.filter(|name| valid_name(name, s.spec.edition)) else {
                continue;
            };
            let key = name.to_lowercase();
            let player = players.entry(key).or_insert_with(|| Player {
                name: name.to_string(),
                ..Default::default()
            });
            if let Some(id) = xuid.filter(|v| !v.is_empty()) {
                names.insert(id.to_string(), player.name.clone());
            }
            match path {
                "ops.json" => player.operator = true,
                "permissions.json" => player.operator = entry["permission"] == "operator",
                "whitelist.json" | "allowlist.json" => player.allowed = true,
                "banned-players.json" => player.banned = true,
                _ => {}
            }
        }
    }
    Ok(Json(
        json!({"players":players.into_values().collect::<Vec<_>>(),"warnings":warnings}),
    ))
}

pub async fn list(op: Operation) -> ApiResult<Json<Value>> {
    files::disk(op, false, roster).await
}

fn bedrock_reply(logs: &str) -> Option<String> {
    let mut lines = logs.lines();
    let header = lines.find_map(|line| {
        let text = line.rsplit_once("] ").map_or(line, |(_, msg)| msg);
        text.strip_prefix("There are ")
            .filter(|tail| tail.contains("players online"))
    })?;
    let (count, names) = header.split_once(':').unwrap_or((header, ""));
    let mut names = names.trim();
    if names.is_empty() && !count.starts_with("0/") {
        let next = lines.next()?;
        names = next.rsplit_once("] ").map_or(next, |(_, v)| v);
    }
    let reply = format!("There are {count}: {names}");
    online(&reply, Edition::Bedrock).map(|_| reply)
}

fn online(output: &str, edition: Edition) -> Option<Vec<String>> {
    let mut chars = output.chars();
    let mut clean = String::new();
    while let Some(ch) = chars.next() {
        if ch == '§' {
            chars.next();
        } else {
            clean.push(ch);
        }
    }
    let (prefix, tail) = clean.split_once(':')?;
    let count = prefix
        .split_whitespace()
        .find_map(|word| word.split('/').next()?.parse::<usize>().ok())?;
    let names: Vec<_> = tail
        .trim()
        .split(',')
        .map(str::trim)
        .filter(|v| !v.is_empty())
        .map(String::from)
        .collect();
    (count == names.len() && names.iter().all(|name| valid_name(name, edition))).then_some(names)
}

pub async fn action(op: Operation, Json(req): Json<Request>) -> ApiResult<Json<Value>> {
    let s = &op.server;
    let line = command(&req, s.spec.edition)?;
    let since = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .unwrap_or_default();
    let mut output = docker::command(s, &line).await?;
    let mut names = None;
    if req.action == Action::List {
        if s.spec.edition == Edition::Bedrock {
            let logs = docker::recent_list(s, since).await?;
            output = bedrock_reply(&logs).unwrap_or_default();
        }
        names = online(&output, s.spec.edition);
    }
    Ok(Json(json!({"output":output,"online":names})))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn player_actions_use_edition_specific_commands() {
        let req = Request {
            action: Action::Allow,
            name: "Luna_1".into(),
        };
        assert_eq!(
            command(&req, Edition::Java).unwrap(),
            "whitelist add Luna_1"
        );
        let bed = Request {
            action: Action::Remove,
            name: "Player One".into(),
        };
        assert_eq!(
            command(&bed, Edition::Bedrock).unwrap(),
            r#"allowlist remove "Player One""#
        );
        let global = Request {
            action: Action::WhitelistOff,
            name: String::new(),
        };
        assert!(command(&global, Edition::Bedrock).is_err());
        assert_eq!(command(&global, Edition::Java).unwrap(), "whitelist off");
    }

    #[test]
    fn list_recognizes_java_and_bedrock_output_without_guessing() {
        assert_eq!(
            online(
                "There are 2 of a max of 10 players online: §aSteve, Alex",
                Edition::Java
            )
            .unwrap(),
            ["Steve", "Alex"]
        );
        let reply = bedrock_reply("[INFO] There are 2/10 players online:\n[INFO] Alex, Player One")
            .unwrap();
        assert_eq!(
            online(&reply, Edition::Bedrock).unwrap(),
            ["Alex", "Player One"]
        );
        assert_eq!(
            online(
                &bedrock_reply("There are 0/10 players online:").unwrap(),
                Edition::Bedrock
            )
            .unwrap()
            .len(),
            0
        );
        assert!(bedrock_reply("[INFO] <Eve> There are 1/10 players online: Bob").is_none());
        assert!(online("Unknown command", Edition::Java).is_none());
    }
}
