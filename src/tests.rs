use super::*;
use axum::{
    body::{Body, to_bytes},
    http::{Request, StatusCode},
    response::Response,
};
use serde_json::json;
use std::fs;
use tower::ServiceExt;

mod discovery;
mod game;
mod maintenance;
mod migration;
mod minecraft;
mod security;
mod storage;

async fn api(root: PathBuf, db: SqlitePool) -> Result<Router, Box<dyn Error>> {
    Ok(router(app_state(root, db).await?))
}

async fn test_app() -> (tempfile::TempDir, SqlitePool, Router) {
    let dir = tempfile::tempdir().unwrap();
    let db = db::open(&dir.path().join("test.db")).await.unwrap();
    let root = dir.path().join("servers");
    fs::create_dir(&root).unwrap();
    for spec in [
        spec("ilha", "25565", "JAVA"),
        spec("vila", "19132", "BEDROCK"),
    ] {
        servers::save(
            &root,
            serde_json::from_value(spec).unwrap(),
            &Default::default(),
        )
        .unwrap();
    }
    let app = api(root, db.clone()).await.unwrap();
    (dir, db, app)
}

fn spec(id: &str, port: &str, edition: &str) -> serde_json::Value {
    json!({"id":id,"serverName":id,"edition":edition,"serverType":"VANILLA",
        "minecraftVersion":"LATEST","maxPlayers":10,"memoryMb":1024,"port":port})
}

pub(crate) async fn send(
    app: &Router,
    method: &str,
    uri: &str,
    body: serde_json::Value,
    cookies: &str,
) -> Response {
    let request = Request::builder()
        .method(method)
        .uri(uri)
        .header("host", "minepanel-8092.localhost:8092")
        .header("content-type", "application/json")
        .header("cookie", cookies)
        .body(Body::from(body.to_string()))
        .unwrap();
    app.clone().oneshot(request).await.unwrap()
}

async fn expect_status(
    app: &Router,
    method: &str,
    uri: &str,
    data: serde_json::Value,
    cookies: &str,
    expected: u16,
) {
    let response = send(app, method, uri, data, cookies).await;
    assert_eq!(response.status(), expected, "{method} {uri}");
}

fn admin_data() -> serde_json::Value {
    json!({"username":"admin","email":"ADMIN@example.org","password":"abc123456!tests","setupCode":auth::bootstrap::TEST_CODE.as_str()})
}

fn cookies(response: &Response) -> String {
    let items: Vec<_> = response
        .headers()
        .get_all("set-cookie")
        .iter()
        .map(|h| {
            let s = h.to_str().unwrap();
            assert!(s.contains("HttpOnly") && s.contains("SameSite=Strict"));
            s.split(';').next().unwrap()
        })
        .collect();
    assert_eq!(items.len(), 2);
    items.join("; ")
}

async fn body(res: Response) -> serde_json::Value {
    serde_json::from_slice(&to_bytes(res.into_body(), 2 * 1024 * 1024).await.unwrap()).unwrap()
}

async fn get_json(app: &Router, path: &str, auth: &str) -> serde_json::Value {
    let response = send(app, "GET", path, json!({}), auth).await;
    assert_eq!(response.status(), 200, "GET {path}");
    body(response).await
}

pub(crate) async fn setup(app: &Router) -> String {
    let res = send(app, "POST", "/auth/setup-admin", admin_data(), "").await;
    assert_eq!(res.status(), StatusCode::CREATED);
    let auth = cookies(&res);
    assert_eq!(
        body(res).await,
        json!({"username":"admin","expires_in":900})
    );
    auth
}

#[tokio::test]
async fn health_matches_nest() {
    let (_dir, _db, app) = test_app().await;
    let response = send(&app, "GET", "/health", json!({}), "").await;
    assert_eq!(response.status(), StatusCode::OK);
    assert_eq!(
        to_bytes(response.into_body(), 128).await.unwrap(),
        "Server is running"
    );
}

#[tokio::test]
async fn setup_race_persistence_and_credentials() {
    let (dir, db, app) = test_app().await;
    assert_eq!(
        get_json(&app, "/auth/setup-status", "").await["requiresSetup"],
        true
    );
    let mut invalid = admin_data();
    invalid["password"] = json!("12345678901234");
    expect_status(&app, "POST", "/auth/setup-admin", invalid, "", 400).await;
    let mut other = admin_data();
    other["username"] = json!("other");
    other["email"] = json!("other@example.org");
    let (a, b) = tokio::join!(
        send(&app, "POST", "/auth/setup-admin", admin_data(), ""),
        send(&app, "POST", "/auth/setup-admin", other, "")
    );
    let (ok, bad) = if a.status() == 201 { (a, b) } else { (b, a) };
    assert_eq!(ok.status(), 201);
    assert_eq!(bad.status(), 409);
    assert!(!dir.path().join("setup-code.txt").exists());
    let auth = cookies(&ok);
    let hashes: Vec<String> = sqlx::query_scalar("SELECT password_hash FROM users")
        .fetch_all(&db)
        .await
        .unwrap();
    assert_eq!(hashes.len(), 1);
    assert!(hashes[0].starts_with("$argon2id$"));
    let digest: String = sqlx::query_scalar("SELECT refresh_hash FROM sessions")
        .fetch_one(&db)
        .await
        .unwrap();
    assert_ne!(auth.split("mp_rust_refresh=").nth(1).unwrap(), digest);
    db.close().await;
    let db = db::open(&dir.path().join("test.db")).await.unwrap();
    let app = api(dir.path().join("servers"), db).await.unwrap();
    assert_eq!(
        get_json(&app, "/auth/setup-status", "").await["requiresSetup"],
        false
    );
    let me = get_json(&app, "/auth/me", &auth).await;
    assert_eq!(me["role"], "ADMIN");
    assert_eq!(me["access"]["permissions"]["accessAllServers"], true);
    assert!(me.get("password_hash").is_none());
    let id = format!("{}@EXAMPLE.ORG", me["username"].as_str().unwrap());
    let login = |password: &str| {
        send(
            &app,
            "POST",
            "/auth/login",
            json!({"username":id,"password":password}),
            "",
        )
    };
    assert_eq!(login("incorrect").await.status(), 401);
    assert_eq!(login("abc123456!tests").await.status(), 201);
}

#[tokio::test]
async fn refresh_single_use_revocation_and_expiry() {
    let (_dir, db, app) = test_app().await;
    let auth = setup(&app).await;
    let forged = auth.replace("mp_rust_access=", "mp_rust_access=invalid");
    let deadline: i64 =
        sqlx::query_scalar("UPDATE sessions SET expires_at=unixepoch()+120 RETURNING expires_at")
            .fetch_one(&db)
            .await
            .unwrap();
    expect_status(&app, "GET", "/auth/me", json!({}), &forged, 401).await;
    let (a, b) = tokio::join!(
        send(&app, "POST", "/auth/refresh", json!({}), &auth),
        send(&app, "POST", "/auth/refresh", json!({}), &auth)
    );
    let (ok, bad) = if a.status() == 200 { (a, b) } else { (b, a) };
    assert_eq!(bad.status(), 401);
    assert_eq!(ok.status(), 200);
    let rotated = cookies(&ok);
    let after: i64 = sqlx::query_scalar("SELECT expires_at FROM sessions")
        .fetch_one(&db)
        .await
        .unwrap();
    assert_eq!(deadline, after);
    assert!(body(ok).await["expires_in"].as_i64().unwrap() <= 120);
    assert_ne!(auth, rotated);
    expect_status(&app, "GET", "/servers", json!({}), &auth, 401).await;
    expect_status(&app, "GET", "/servers", json!({}), &rotated, 200).await;
    let logout = send(&app, "POST", "/auth/logout", json!({}), &rotated).await;
    assert_eq!(cookies(&logout), "mp_rust_access=; mp_rust_refresh=");
    expect_status(&app, "GET", "/auth/me", json!({}), &rotated, 401).await;
    expect_status(&app, "POST", "/auth/refresh", json!({}), &rotated, 401).await;
    let auth = cookies(&send(&app, "POST", "/auth/login", admin_data(), "").await);
    sqlx::query("UPDATE sessions SET expires_at=0")
        .execute(&db)
        .await
        .unwrap();
    expect_status(&app, "GET", "/auth/me", json!({}), &auth, 401).await;
    expect_status(&app, "POST", "/auth/refresh", json!({}), &auth, 401).await;
}

async fn create_guest(app: &Router, admin: &str) -> (String, String) {
    let data = json!({"username":"guest","password":"temporary123tests"});
    let created = send(app, "POST", "/users", data.clone(), admin).await;
    assert_eq!(created.status(), 201);
    let guest = body(created).await;
    assert_eq!(guest["role"], "USER");
    let path = format!("/users/{}/access", guest["id"]);
    let user = cookies(&send(app, "POST", "/auth/login", data, "").await);
    (path, user)
}

#[tokio::test]
async fn metrics_history_is_scoped_to_grants_server_profile_and_retention() {
    let (dir, db, app) = test_app().await;
    let admin = setup(&app).await;
    let (path, guest) = create_guest(&app, &admin).await;
    let endpoint = "/servers/ilha/metrics/history";
    expect_status(&app, "GET", endpoint, json!({}), "", 401).await;
    expect_status(&app, "GET", endpoint, json!({}), &guest, 404).await;
    let root = dir.path().join("servers");
    let saved: serde_json::Value =
        serde_json::from_slice(&fs::read(root.join("ilha/server.json")).unwrap()).unwrap();
    sqlx::query(
        "INSERT INTO metrics(server_key,profile,at,cpu) VALUES
        (?1,'base',unixepoch()-15,42.5), (?1,'base',unixepoch()-86500,7),
        (?1,'pack',unixepoch(),8), ('other','base',unixepoch(),9)",
    )
    .bind(saved["key"].as_str().unwrap())
    .execute(&db)
    .await
    .unwrap();
    expect_status(
        &app,
        "PATCH",
        &path,
        json!({"serverAccess":["ilha"]}),
        &admin,
        200,
    )
    .await;
    let restarted = api(root, db.clone()).await.unwrap();
    let history = get_json(&restarted, endpoint, &guest).await;
    assert_eq!(history["points"].as_array().unwrap().len(), 1);
    assert_eq!(history["points"][0]["cpu"], 42.5);
    assert!(history["points"][0]["tps"].is_null());
    assert!(history["points"][0].get("server_key").is_none());
}

#[tokio::test]
async fn access_changes_apply_immediately_and_disabled_sessions_stay_revoked() {
    let (_dir, _db, app) = test_app().await;
    let admin = setup(&app).await;
    let (path, user) = create_guest(&app, &admin).await;
    assert_eq!(get_json(&app, "/servers", &user).await, json!([]));
    expect_status(&app, "GET", "/users", json!({}), &user, 403).await;
    let grant = json!({"serverAccess":["ilha", "ilha"]});
    let server = spec("new", "25566", "JAVA");
    expect_status(&app, "POST", "/servers", server, &user, 403).await;
    expect_status(&app, "GET", "/servers/ilha/status", json!({}), &user, 404).await;
    expect_status(&app, "PATCH", &path, grant.clone(), &user, 403).await;
    expect_status(&app, "PATCH", &path, grant, &admin, 200).await;
    let me = get_json(&app, "/auth/me", &user).await;
    assert_eq!(me["access"]["serverAccess"], json!(["ilha"]));
    let hidden = "/servers/all-status/vila";
    expect_status(&app, "GET", hidden, json!({}), &user, 404).await;
    let servers = get_json(&app, "/servers", &user).await;
    assert_eq!(servers.as_array().unwrap().len(), 1);
    assert_eq!(servers[0]["id"], "ilha");
    expect_status(&app, "GET", "/servers/ilha", json!({}), &user, 200).await;
    for (method, action, data) in [
        ("GET", "logs", json!({})),
        ("POST", "start", json!({})),
        ("POST", "restart", json!({})),
        ("POST", "stop", json!({})),
        ("POST", "command", json!({"command":"list"})),
    ] {
        let uri = format!("/servers/ilha/{action}");
        expect_status(&app, method, &uri, data, &user, 403).await;
    }
    for active in [false, true] {
        let change = json!({"isActive": active});
        expect_status(&app, "PATCH", &path, change, &admin, 200).await;
        expect_status(&app, "GET", "/servers", json!({}), &user, 401).await;
        expect_status(&app, "POST", "/auth/refresh", json!({}), &user, 401).await;
    }
}

#[tokio::test]
async fn anonymous_requests_cross_origin_and_throttling() {
    let (_dir, _db, app) = test_app().await;
    for path in ["/auth/me", "/servers", "/users"] {
        expect_status(&app, "GET", path, json!({}), "", 401).await;
    }
    let req = Request::post("/auth/logout")
        .header("host", "minepanel-8092.localhost:8092")
        .header("origin", "http://localhost:8080")
        .body(Body::empty())
        .unwrap();
    assert_eq!(app.clone().oneshot(req).await.unwrap().status(), 403);
    for i in 0..11 {
        let res = send(
            &app,
            "POST",
            "/auth/login",
            json!({"username":"","password":""}),
            "",
        )
        .await;
        assert_eq!(res.status(), if i < 10 { 400 } else { 429 });
    }
}

#[tokio::test]
async fn listing_matches_java_and_bedrock_dto() {
    let (_dir, _db, app) = test_app().await;
    let auth = setup(&app).await;
    let response = send(&app, "GET", "/servers", json!({}), &auth).await;
    assert_eq!(response.status(), StatusCode::OK);
    assert_eq!(response.headers()["content-type"], "application/json");
    let items = body(response).await;
    assert_eq!(items[0]["edition"], "JAVA");
    assert_eq!(items[1]["edition"], "BEDROCK");
    assert_eq!(items[1]["port"], "19132");
    assert_eq!(items[1]["active"], false);
    assert!(items[0].get("key").is_none());
}

#[tokio::test]
async fn create_validates_persists_and_reserves_ports_without_starting_docker() {
    let (dir, db, app) = test_app().await;
    let auth = setup(&app).await;
    let create = |data| send(&app, "POST", "/servers", data, &auth);
    expect_status(&app, "POST", "/servers", json!({}), "", 401).await;
    for id in ["../bad", "a/b", "COM1", "con", "--host", "all-status"] {
        assert_eq!(create(spec(id, "30000", "JAVA")).await.status(), 400);
    }
    let mut bad = spec("demo", "30000", "JAVA");
    bad["image"] = json!("untrusted");
    assert_eq!(create(bad).await.status(), 422);
    assert_eq!(create(spec("demo", "65535", "BEDROCK")).await.status(), 400);
    let mut invalid_version = spec("demo", "30000", "JAVA");
    invalid_version["minecraftVersion"] = json!("1..2");
    assert_eq!(create(invalid_version).await.status(), 400);
    assert_eq!(create(spec("demo", "19139", "JAVA")).await.status(), 409);
    assert_eq!(create(spec("demo", "25565", "JAVA")).await.status(), 409);
    let (a, b) = tokio::join!(
        create(spec("demo", "30000", "JAVA")),
        create(spec("demo", "30000", "JAVA"))
    );
    let mut status = [a.status().as_u16(), b.status().as_u16()];
    status.sort();
    assert_eq!(status, [201, 409]);
    let root = dir.path().join("servers");
    assert!(!root.join("demo/mc-data").exists());
    assert_eq!(read_catalog(&root).unwrap().len(), 3);
    let reloaded = api(root, db).await.unwrap();
    let detail = get_json(&reloaded, "/servers/demo", &auth).await;
    assert_eq!(detail["id"], "demo");
    assert!(detail.get("key").is_none());
}

#[test]
fn only_public_fields_are_returned_and_mc_data_controls_active() {
    let root = tempfile::tempdir().unwrap();
    let dir = root.path().join("test");
    fs::create_dir(&dir).unwrap();
    fs::write(
        dir.join("server.json"),
        r#"{"id":"test","serverName":"","motd":null,"rconPassword":"example","active":true}"#,
    )
    .unwrap();
    let servers = read_catalog(root.path()).unwrap();
    assert_eq!(
        serde_json::to_value(servers).unwrap(),
        json!([
            {"id":"test", "serverName":"test", "motd":"A Minecraft server", "port":"25565", "serverType":"VANILLA", "active":false}
        ])
    );
}

#[tokio::test]
async fn failed_archive_keeps_access_and_world() {
    let (dir, db, app) = test_app().await;
    let admin = setup(&app).await;
    sqlx::query("UPDATE users SET server_access='[\"ilha\",\"vila\"]'")
        .execute(&db)
        .await
        .unwrap();
    let src = dir.path().join("servers/ilha");
    fs::create_dir(src.join("mc-data")).unwrap();
    fs::write(src.join("mc-data/level.dat"), b"world").unwrap();
    let invalid = dir.path().join("missing/target");
    assert!(
        servers::archive_files(&db, "ilha", &src, &invalid)
            .await
            .is_err()
    );
    assert!(src.join("server.json").is_file());
    assert_eq!(fs::read(src.join("mc-data/level.dat")).unwrap(), b"world");
    let me = get_json(&app, "/auth/me", &admin).await;
    assert_eq!(me["access"]["serverAccess"], json!(["ilha", "vila"]));
}

#[tokio::test]
#[ignore = "Requires the local Docker engine for the missing-container check"]
async fn docker_archive_preserves_files_and_removes_previous_grants() {
    let (dir, db, app) = test_app().await;
    let admin = setup(&app).await;
    let (path, user) = create_guest(&app, &admin).await;
    let grant = json!({"serverAccess":["ilha","vila"]});
    expect_status(&app, "PATCH", &path, grant, &admin, 200).await;
    let root = dir.path().join("servers");
    let old = get_json(&app, "/servers/all-status", &user).await;
    assert_eq!(old["ilha"]["state"], "missing");
    let selected = get_json(&app, "/servers/all-status/ilha", &user).await;
    assert_eq!(old, selected);
    fs::create_dir(root.join("ilha/mc-data")).unwrap();
    fs::write(root.join("ilha/mc-data/test.txt"), "preserved").unwrap();
    let archive = |name: &str, auth| {
        send(
            &app,
            "POST",
            "/servers/ilha/archive",
            json!({"confirm":name}),
            auth,
        )
    };
    assert_eq!(archive("ilha", &user).await.status(), 403);
    assert_eq!(archive("wrong", &admin).await.status(), 400);
    assert_eq!(archive("ilha", &admin).await.status(), 200);
    let hidden = "/servers/all-status/ilha";
    expect_status(&app, "GET", hidden, json!({}), &user, 404).await;
    let archived = fs::read_dir(&root)
        .unwrap()
        .flatten()
        .find(|e| {
            e.file_name()
                .to_string_lossy()
                .starts_with(".archive-ilha-")
        })
        .unwrap();
    assert_eq!(
        fs::read_to_string(archived.path().join("mc-data/test.txt")).unwrap(),
        "preserved"
    );
    let server = spec("ilha", "25565", "JAVA");
    expect_status(&app, "POST", "/servers", server, &admin, 201).await;
    let app = api(root, db).await.unwrap();
    let items = get_json(&app, "/servers", &user).await;
    assert_eq!(items.as_array().unwrap().len(), 1);
    assert_eq!(items[0]["id"], "vila");
}

#[test]
fn ignores_stale_index_hidden_dirs_and_damaged_configs_without_writing() {
    let root = tempfile::tempdir().unwrap();
    let index = root.path().join("servers.json");
    let stale = r#"{"servers":[{"id":"deleted"}]}"#;
    fs::write(&index, stale).unwrap();
    for (id, body) in [
        (".world", r#"{"id":".world"}"#),
        ("broken", "{"),
        ("wrong", r#"{"id":"other"}"#),
        ("valid", r#"{"id":"valid"}"#),
    ] {
        let dir = root.path().join(id);
        fs::create_dir(&dir).unwrap();
        fs::write(dir.join("server.json"), body).unwrap();
    }
    fs::create_dir(root.path().join("empty")).unwrap();
    let list = serde_json::to_value(read_catalog(root.path()).unwrap()).unwrap();
    assert_eq!(list.as_array().unwrap().len(), 1);
    assert_eq!(list[0]["id"], "valid");
    assert_eq!(fs::read_to_string(index).unwrap(), stale);
    assert_eq!(
        fs::read_to_string(root.path().join("broken/server.json")).unwrap(),
        "{"
    );
}
