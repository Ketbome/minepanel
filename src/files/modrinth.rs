mod dependencies;
use super::*;
use crate::{App, servers, users::User};
use axum::extract::{Path as Id, State};
use reqwest::{Client, Response as HttpResponse};
use serde::de::DeserializeOwned;
use sha2::Sha512;
use std::time::Duration;

const API: &str = "https://api.modrinth.com/v2";
const PAGE: u32 = 12;
fn valid_id(id: &str) -> bool {
    (1..=32).contains(&id.len()) && id.bytes().all(|b| b.is_ascii_alphanumeric())
}
async fn send(request: reqwest::RequestBuilder, seconds: u64) -> ApiResult<HttpResponse> {
    let response = request
        .timeout(Duration::from_secs(seconds))
        .send()
        .await
        .map_err(|_| ApiError::Modrinth)?;
    match response.status().as_u16() {
        200 => Ok(response),
        429 => Err(ApiError::Limited),
        _ => Err(ApiError::Modrinth),
    }
}
async fn fetch<T: DeserializeOwned>(request: reqwest::RequestBuilder) -> ApiResult<T> {
    let mut response = send(request, 25).await?;
    let mut bytes = Vec::new();
    while let Some(chunk) = response.chunk().await.map_err(|_| ApiError::Modrinth)? {
        if bytes.len() + chunk.len() > 16 * 1024 * 1024 {
            return Err(ApiError::FileLimit);
        }
        bytes.extend_from_slice(&chunk);
    }
    serde_json::from_slice(&bytes).map_err(|_| ApiError::Modrinth)
}

#[derive(Clone, Copy, Deserialize, PartialEq)]
#[serde(rename_all = "lowercase")]
enum Kind {
    Plugin,
    Mod,
    Modpack,
}
impl Kind {
    fn loaders(self, s: &Server) -> ApiResult<&'static [&'static str]> {
        extensions::ensure_java(s)?;
        match (self, s.spec.server_type.as_str()) {
            (Self::Plugin, "PAPER") => Ok(&["paper", "spigot", "bukkit"]),
            (Self::Mod, "FABRIC") => Ok(&["fabric"]),
            (Self::Mod, "FORGE") => Ok(&["forge"]),
            (Self::Mod, "NEOFORGE") => Ok(&["neoforge"]),
            (Self::Modpack, _) => Ok(&["fabric", "forge", "neoforge"]),
            _ => Err(ApiError::Unsupported),
        }
    }
    fn facet(self) -> &'static str {
        match self {
            Self::Modpack => "modpack",
            Self::Plugin => "plugin",
            Self::Mod => "mod",
        }
    }

    // The v2 project response also calls Bukkit and Paper plugins "mod".
    fn supports_project(self, project: &str) -> bool {
        project == self.facet() || (self == Self::Plugin && project == "mod")
    }

    fn limit(self) -> u64 {
        if self == Self::Modpack {
            modpacks::LIMIT
        } else {
            FILE_LIMIT
        }
    }
    fn game(self, s: &Server) -> Option<&str> {
        (self != Self::Modpack && s.spec.minecraft_version != "LATEST")
            .then_some(&s.spec.minecraft_version)
    }
}

#[derive(Clone, Deserialize)]
struct Artifact {
    filename: String,
    url: String,
    primary: bool,
    hashes: Hash,
    size: u64,
}
#[derive(Clone, Deserialize)]
struct Hash {
    sha512: String,
}
#[derive(Deserialize)]
struct Dependency {
    dependency_type: String,
    project_id: Option<String>,
    version_id: Option<String>,
}
#[derive(Deserialize)]
struct Version {
    project_id: String,
    id: String,
    version_number: String,
    version_type: String,
    loaders: Vec<String>,
    game_versions: Vec<String>,
    files: Vec<Artifact>,
    dependencies: Vec<Dependency>,
}
impl Version {
    fn artifact(&self, kind: Kind, s: &Server) -> ApiResult<&Artifact> {
        let loaders = kind.loaders(s)?;
        if !valid_id(&self.id)
            || !valid_id(&self.project_id)
            || !self.loaders.iter().any(|l| loaders.contains(&l.as_str()))
            || kind
                .game(s)
                .is_some_and(|v| !self.game_versions.iter().any(|g| g == v))
        {
            return Err(ApiError::Unsupported);
        }
        let file = self
            .files
            .iter()
            .find(|f| f.primary)
            .or_else(|| self.files.first())
            .ok_or(ApiError::Unsupported)?;
        let suffix = if kind == Kind::Modpack {
            ".mrpack"
        } else {
            ".jar"
        };
        if !valid_name(&file.filename)
            || !file.filename.to_ascii_lowercase().ends_with(suffix)
            || !file.url.starts_with(&format!(
                "https://cdn.modrinth.com/data/{}/versions/{}/",
                self.project_id, self.id
            ))
            || file.hashes.sha512.len() != 128
            || !file.hashes.sha512.bytes().all(|c| c.is_ascii_hexdigit())
        {
            return Err(ApiError::Unsupported);
        }
        if !(1..=kind.limit()).contains(&file.size) {
            return Err(ApiError::FileLimit);
        }
        Ok(file)
    }
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Search {
    kind: Kind,
    project: Option<String>,
    #[serde(default)]
    q: String,
    #[serde(default)]
    offset: u32,
}
#[derive(Deserialize)]
struct Page {
    total_hits: u32,
    hits: Vec<Hit>,
}
#[derive(Deserialize)]
struct Hit {
    project_id: String,
    title: String,
    description: String,
    author: String,
    downloads: u64,
    server_side: String,
}
#[derive(Deserialize)]
struct Project {
    project_type: String,
    server_side: String,
}

async fn versions(
    client: &Client,
    s: &Server,
    kind: Kind,
    project: &str,
) -> ApiResult<Vec<Version>> {
    if !valid_id(project) {
        return Err(ApiError::Invalid);
    }
    let loaders = kind.loaders(s)?;
    let mut request = client
        .get(format!("{API}/project/{project}/version"))
        .query(&[("loaders", json!(loaders).to_string())]);
    if let Some(game) = kind.game(s) {
        request = request.query(&[("game_versions", json!([game]).to_string())]);
    }
    fetch(request).await
}

async fn exact(client: &Client, id: &str) -> ApiResult<Version> {
    if !valid_id(id) {
        return Err(ApiError::Invalid);
    }
    let v: Version = fetch(client.get(format!("{API}/version/{id}"))).await?;
    if v.id != id {
        return Err(ApiError::Integrity);
    }
    Ok(v)
}

async fn check_project(client: &Client, project: &str, kind: Kind) -> ApiResult<()> {
    if !valid_id(project) {
        return Err(ApiError::Invalid);
    }
    let p: Project = fetch(client.get(format!("{API}/project/{project}"))).await?;
    if !kind.supports_project(&p.project_type)
        || !matches!(p.server_side.as_str(), "required" | "optional")
    {
        return Err(ApiError::Unsupported);
    }
    Ok(())
}

pub async fn catalog(
    user: User,
    State(app): State<App>,
    Id(id): Id<String>,
    Query(search): Query<Search>,
) -> ApiResult<Json<Value>> {
    user.require_admin()?;
    let server = servers::get(&user, &app, &id).await?;
    let kind = search.kind;
    let loaders = kind.loaders(&server)?;
    let game = kind.game(&server);
    let client = &app.client;
    if let Some(project) = search.project {
        let versions = versions(client, &server, kind, &project).await?;
        let mut items = Vec::new();
        for v in versions.iter().filter(|v| v.project_id == project) {
            let Ok(file) = v.artifact(kind, &server) else {
                continue;
            };
            let required: Vec<_> = v
                .dependencies
                .iter()
                .filter(|d| d.dependency_type == "required")
                .map(|d| d.project_id.as_deref().filter(|id| valid_id(id)))
                .collect();
            items.push(json!({
                "id":v.id,"number":v.version_number,"type":v.version_type,
                "games":v.game_versions,"loaders":v.loaders,
                "name":file.filename,"size":file.size,"required":required
            }));
            if items.len() == 100 {
                break;
            }
        }
        return Ok(Json(json!({"versions":items})));
    }
    if search.q.len() > 200 || search.offset > 10000 {
        return Err(ApiError::Invalid);
    }
    let mut facets = vec![
        vec![format!("project_type:{}", kind.facet())],
        loaders.iter().map(|l| format!("categories:{l}")).collect(),
        vec!["server_side:required".into(), "server_side:optional".into()],
    ];
    if let Some(game) = game {
        facets.push(vec![format!("versions:{game}")]);
    }
    let page: Page = fetch(client.get(format!("{API}/search")).query(&[
        ("query", search.q.trim().to_string()),
        ("limit", PAGE.to_string()),
        ("offset", search.offset.to_string()),
        ("facets", json!(facets).to_string()),
    ]))
    .await?;
    let hits: Vec<_> = page
        .hits
        .into_iter()
        .filter(|p| valid_id(&p.project_id) && p.server_side != "unsupported")
        .map(|p| {
            json!({
                "id":p.project_id,"title":p.title,"author":p.author,
                "description":p.description,"downloads":p.downloads
            })
        })
        .collect();
    Ok(Json(
        json!({"hits":hits,"total":page.total_hits,"limit":PAGE}),
    ))
}

async fn download(client: &Client, s: &Server, file: &Artifact) -> ApiResult<NamedTempFile> {
    if !real_dir(&s.dir) {
        return Err(ApiError::Protected);
    }
    let mut response = send(client.get(&file.url), 180).await?;
    let temp = NamedTempFile::new_in(&s.dir)?;
    let mut output = tokio::fs::File::from_std(temp.reopen()?);
    let mut hash = Sha512::new();
    let mut length = 0;
    while let Some(bytes) = response.chunk().await.map_err(|_| ApiError::Modrinth)? {
        length += bytes.len() as u64;
        if length > file.size {
            return Err(ApiError::Integrity);
        }
        hash.update(&bytes);
        output.write_all(&bytes).await?;
    }
    output.flush().await?;
    if length != file.size
        || !hex::encode(hash.finalize()).eq_ignore_ascii_case(&file.hashes.sha512)
    {
        return Err(ApiError::Integrity);
    }
    Ok(temp)
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Install {
    kind: Kind,
    version: String,
}
pub async fn install(
    op: Operation,
    State(app): State<App>,
    Json(Install { kind, version }): Json<Install>,
) -> ApiResult<Json<Value>> {
    let s = &op.server;
    kind.loaders(s)?;
    if !valid_id(&version) {
        return Err(ApiError::Invalid);
    }
    let jar = kind != Kind::Modpack;
    if jar {
        if kind.game(s).is_none() {
            return Err(ApiError::PinVersion);
        }
        docker::require_stopped(s).await?;
    }
    let client = &app.client;
    let v = exact(client, &version).await?;
    let file = v.artifact(kind, s)?;
    check_project(client, &v.project_id, kind).await?;
    if kind == Kind::Mod {
        return dependencies::install(op, client, v).await;
    }
    let temp = download(client, s, file).await?;
    let name = file.filename.clone();
    disk(op, jar, move |s| {
        if kind == Kind::Modpack {
            return modpacks::store(s, temp);
        }
        extensions::install_file(s, extensions::Kind::Plugin, name, temp)
    })
    .await
}
