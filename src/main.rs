mod auth;
mod catalog;
mod db;
mod docker;
mod error;
mod files;
mod legacy;
mod players;
mod schedules;
mod servers;
mod users;

use auth::Limit;
use axum::{
    Router,
    extract::{DefaultBodyLimit, Request},
    http::{HeaderValue, StatusCode, header},
    middleware::{self, Next},
    response::{Html, IntoResponse, Response},
    routing::{get, patch, post},
};
use catalog::read_catalog;
use files::worlds::backups;
use sqlx::SqlitePool;
use std::{
    env,
    error::Error,
    fs,
    net::Ipv4Addr,
    path::{Path, PathBuf},
    sync::Arc,
};
use tokio::net::TcpListener;

type App = Arc<AppState>;
struct AppState {
    public_origin: Option<Arc<str>>,
    setup: auth::bootstrap::Setup,
    totp_key: [u8; 32],
    db: SqlitePool,
    client: reqwest::Client,
    stopping: tokio::sync::watch::Sender<bool>,
    servers: servers::Registry,
    root: PathBuf,
    key: Vec<u8>,
    password_limit: Limit,
    refresh_limit: Limit,
}

fn public_origin(value: &str) -> Result<Arc<str>, &'static str> {
    let error = "PANEL_PUBLIC_URL exige uma origem HTTPS sem caminho, usuário ou parâmetros.";
    let url = reqwest::Url::parse(value).map_err(|_| error)?;
    let origin = url.origin().ascii_serialization();
    if url.scheme() != "https"
        || url.domain().is_none()
        || value.strip_suffix('/').unwrap_or(value) != origin
    {
        return Err(error);
    }
    Ok(origin.into())
}

async fn check_origin(port: u16, origin: Arc<str>, req: Request, next: Next) -> Response {
    let public = origin.starts_with("https://");
    let headers = req.headers();
    let host = headers
        .get(header::HOST)
        .and_then(|h| h.to_str().ok())
        .unwrap_or("");
    let home = req.method() == axum::http::Method::GET && req.uri().path() == "/";
    if public && req.method() == axum::http::Method::GET && req.uri().path() == "/health" {
        return next.run(req).await;
    }
    if public
        && (headers
            .get("x-forwarded-proto")
            .is_none_or(|v| v != "https")
            || (!matches!(
                *req.method(),
                axum::http::Method::GET | axum::http::Method::HEAD
            ) && !headers.contains_key(header::ORIGIN)))
    {
        return StatusCode::FORBIDDEN.into_response();
    }
    if origin
        .split_once("://")
        .is_none_or(|(_, authority)| host != authority)
    {
        if !public
            && home
            && (host == format!("localhost:{port}") || host == format!("127.0.0.1:{port}"))
        {
            return axum::response::Redirect::temporary(&format!("{origin}/")).into_response();
        }
        return StatusCode::FORBIDDEN.into_response();
    }
    if !home
        && (headers
            .get(header::ORIGIN)
            .is_some_and(|value| value.as_bytes() != origin.as_bytes())
            || headers
                .get("sec-fetch-site")
                .is_some_and(|v| v != "same-origin" && v != "none"))
    {
        return StatusCode::FORBIDDEN.into_response();
    }
    let mut res = next.run(req).await;
    if public {
        res.headers_mut().insert(
            header::STRICT_TRANSPORT_SECURITY,
            HeaderValue::from_static("max-age=31536000"),
        );
    }
    res.headers_mut()
        .insert(header::CACHE_CONTROL, HeaderValue::from_static("no-store"));
    for (name, value) in [
        ("x-content-type-options", "nosniff"),
        ("x-frame-options", "DENY"),
        ("cross-origin-resource-policy", "same-origin"),
    ] {
        res.headers_mut()
            .insert(name, HeaderValue::from_static(value));
    }
    res
}

fn javascript(source: &'static str) -> impl IntoResponse {
    (
        [(header::CONTENT_TYPE, "text/javascript; charset=utf-8")],
        source,
    )
}

#[cfg(test)]
async fn app_state(root: PathBuf, db: SqlitePool) -> Result<App, Box<dyn Error>> {
    build_state(root, db, None).await
}

async fn build_state(
    root: PathBuf,
    db: SqlitePool,
    public_origin: Option<Arc<str>>,
) -> Result<App, Box<dyn Error>> {
    if public_origin.is_some()
        && !sqlx::query_scalar::<_, bool>(
            "SELECT EXISTS(SELECT 1 FROM users WHERE active=1 AND role='ADMIN')",
        )
        .fetch_one(&db)
        .await?
    {
        return Err("Produção sem administrador ativo. Verifique a migração offline.".into());
    }
    let data = db.connect_options().get_filename().to_path_buf();
    legacy::integrations::verify(&db, data.parent().ok_or("Caminho inválido")?).await?;
    Ok(Arc::new(AppState {
        public_origin,
        setup: auth::bootstrap::Setup::new(data.with_file_name("setup-code.txt"), &db)
            .await
            .map_err(|_| "Falha ao preparar o código de instalação. Confira a pasta de dados.")?,
        totp_key: auth::bootstrap::local_key(&data.with_file_name("totp.key"), &db).await?,
        client: reqwest::Client::builder()
            .user_agent(concat!(
                "MinePanel-Rust/",
                env!("CARGO_PKG_VERSION"),
                " (local Minecraft server manager)"
            ))
            .https_only(true)
            .redirect(reqwest::redirect::Policy::none())
            .connect_timeout(std::time::Duration::from_secs(10))
            .build()?,
        stopping: tokio::sync::watch::channel(false).0,
        key: db::signing_key(&db).await?,
        db,
        servers: servers::load(&root)?,
        root,
        password_limit: Limit::new(10),
        refresh_limit: Limit::new(20),
    }))
}

#[cfg(test)]
fn router(state: App) -> Router {
    router_at(state, 8092)
}

async fn dashboard() -> impl IntoResponse {
    (
        [
            (
                "content-security-policy",
                "default-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; object-src 'none'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'",
            ),
            ("referrer-policy", "no-referrer"),
            ("cross-origin-opener-policy", "same-origin"),
            (
                "permissions-policy",
                "camera=(), microphone=(), geolocation=(), payment=(), usb=()",
            ),
        ],
        Html(include_str!("../web/index.html")),
    )
}

fn router_at(state: App, port: u16) -> Router {
    let origin = state
        .public_origin
        .clone()
        .unwrap_or_else(|| format!("http://minepanel-{port}.localhost:{port}").into());
    Router::new()
        .route("/", get(dashboard))
        .route(
            "/security.js",
            get(async || javascript(include_str!("../web/security.js"))),
        )
        .route(
            "/app.js",
            get(async || javascript(include_str!("../web/app.js"))),
        )
        .route(
            "/files.js",
            get(async || javascript(include_str!("../web/files.js"))),
        )
        .route(
            "/maintenance.js",
            get(async || javascript(include_str!("../web/maintenance.js"))),
        )
        .route(
            "/game.js",
            get(async || javascript(include_str!("../web/game.js"))),
        )
        .route(
            "/discover.js",
            get(async || javascript(include_str!("../web/discover.js"))),
        )
        .route(
            "/monitor.js",
            get(async || javascript(include_str!("../web/monitor.js"))),
        )
        .route("/servers/{id}/metrics", get(docker::live::stream))
        .route(
            "/servers/{id}/metrics/history",
            get(docker::monitor::history),
        )
        .route(
            "/servers/{id}/modrinth",
            get(files::modrinth::catalog).post(files::modrinth::install),
        )
        .route(
            "/servers/{id}/modpacks",
            get(files::modpacks::list)
                .put(files::modpacks::upload)
                .post(files::modpacks::change),
        )
        .route("/health", get(async || "Server is running"))
        .route("/auth/setup-status", get(auth::status))
        .route("/auth/setup-admin", post(auth::setup))
        .route("/auth/login", post(auth::login))
        .route("/auth/me", get(auth::me))
        .route(
            "/auth/security",
            get(auth::totp::status).post(auth::totp::change),
        )
        .route("/auth/security/enroll", post(auth::totp::enroll))
        .route("/auth/refresh", post(auth::refresh))
        .route("/auth/logout", post(auth::logout))
        .route("/users", get(users::list).post(users::create))
        .route("/users/{id}/access", patch(users::update_access))
        .route("/servers", get(servers::list).post(servers::create))
        .route("/servers/all-status", get(servers::statuses))
        .route("/servers/all-status/{id}", get(servers::statuses))
        .route("/servers/{id}", get(servers::detail))
        .route("/servers/{id}/files", get(files::list).post(files::change))
        .route(
            "/servers/{id}/files/content",
            get(files::download).put(files::upload),
        )
        .route(
            "/servers/{id}/worlds",
            get(files::worlds::list).post(files::worlds::change),
        )
        .route(
            "/servers/{id}/worlds/zip",
            get(files::worlds::export).put(files::worlds::import),
        )
        .route(
            "/servers/{id}/backups",
            get(backups::list).post(backups::change),
        )
        .route("/servers/{id}/backups/zip", get(backups::download))
        .route(
            "/servers/{id}/schedules",
            get(schedules::list).post(schedules::change),
        )
        .route("/servers/{id}/version", post(servers::version::change))
        .route(
            "/servers/{id}/extensions",
            get(files::extensions::list)
                .put(files::extensions::install)
                .post(files::extensions::change),
        )
        .route(
            "/servers/{id}/players",
            get(players::list).post(players::action),
        )
        .route("/servers/{id}/start", post(servers::start))
        .route("/servers/{id}/stop", post(servers::stop))
        .route("/servers/{id}/restart", post(servers::restart))
        .route("/servers/{id}/archive", post(servers::archive))
        .route("/servers/{id}/status", get(servers::status))
        .route("/servers/{id}/logs", get(servers::logs))
        .route("/servers/{id}/resources", get(servers::resources))
        .route("/servers/{id}/command", post(servers::command))
        .layer(DefaultBodyLimit::max(16384))
        .layer(middleware::from_fn(move |req, next| {
            check_origin(port, origin.clone(), req, next)
        }))
        .with_state(state)
}

#[tokio::main(flavor = "current_thread")]
async fn main() -> Result<(), Box<dyn Error>> {
    let args: Vec<_> = env::args_os().skip(1).collect();
    match args.as_slice() {
        [command, root] if command == "inspect" => {
            let servers = read_catalog(Path::new(root))?;
            println!("{}", serde_json::to_string_pretty(&servers)?);
            return Ok(());
        }
        [command, source] if command == "audit" => return legacy::audit(Path::new(source)).await,
        [command, source, dest] if command == "migrate" => {
            return legacy::migrate(Path::new(source), Path::new(dest)).await;
        }
        [] => {}
        _ => {
            return Err(
                "Uso: minepanel-rust [inspect <diretório> | audit <cópia> | migrate <cópia> <destino novo>]".into(),
            );
        }
    }

    let data = env::var_os("PANEL_DATA_DIR")
        .map(std::path::PathBuf::from)
        .unwrap_or_else(|| "data".into());
    let public = env::var_os("PANEL_PUBLIC_URL")
        .map(|raw| public_origin(&raw.to_string_lossy()))
        .transpose()?;
    let address = if public.is_some() {
        if !data.is_absolute()
            || !data.join("minepanel-rust.sqlite3").is_file()
            || !data.join("servers").is_dir()
        {
            return Err(
                "Não encontrei os dados migrados. Confira PANEL_DATA_DIR antes de publicar.".into(),
            );
        }
        Ipv4Addr::UNSPECIFIED
    } else {
        Ipv4Addr::LOCALHOST
    };
    fs::create_dir_all(&data)?;
    // Only one scheduler may recover interrupted tasks in a given data directory.
    let lock = fs::OpenOptions::new()
        .write(true)
        .create(true)
        .truncate(false)
        .open(data.join(".panel.lock"))?;
    lock.try_lock()
        .map_err(|_| "Esta pasta de dados já está em uso por outro painel.")?;
    let pool = db::open(&data.join("minepanel-rust.sqlite3")).await?;
    let state = build_state(data.join("servers"), pool, public).await?;
    if state.public_origin.is_some() {
        let bindings = env::var("JAVA_BINDINGS").unwrap_or_default();
        let host = env::var("JAVA_PUBLIC_HOST").unwrap_or_default();
        servers::configure_java(&mut *state.servers.write().await, &bindings, host.trim())?;
    }
    let port = env::var("PORT")
        .unwrap_or_else(|_| "8092".into())
        .parse::<u16>()?;
    let listener = TcpListener::bind((address, port)).await?;
    schedules::recover(&state.db).await?;
    let port = listener.local_addr()?.port();
    let app = router_at(state.clone(), port);
    if let Some(origin) = &state.public_origin {
        eprintln!("Painel disponível via proxy em {origin}/");
    } else {
        eprintln!(
            "Abra http://{}/ no navegador. Ctrl+C para sair.",
            listener.local_addr()?
        );
    }
    let (stop, shutdown) = tokio::sync::oneshot::channel();
    let stopping = state.stopping.clone();
    let server = axum::serve(listener, app).with_graceful_shutdown(async move {
        #[cfg(unix)]
        {
            use tokio::signal::unix::{SignalKind, signal};
            let mut term = signal(SignalKind::terminate()).expect("SIGTERM");
            tokio::select! {_=term.recv()=>(),_=tokio::signal::ctrl_c()=>()}
        }
        #[cfg(not(unix))]
        let _ = tokio::signal::ctrl_c().await;
        eprintln!("Encerrando o painel após as operações em andamento…");
        stopping.send_replace(true);
        let _ = stop.send(());
    });
    let (result, (), ()) = tokio::join!(
        async { server.await },
        schedules::run(state.clone(), shutdown),
        docker::monitor::run(state),
    );
    result?;
    Ok(())
}

#[cfg(test)]
mod tests;
