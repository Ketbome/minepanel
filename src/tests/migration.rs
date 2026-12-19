use super::*;
use sqlx::{ConnectOptions, Connection, sqlite::SqliteConnectOptions};

const SITE: &str = "https://painel.example.org";

async fn fixture() -> tempfile::TempDir {
    let temp = tempfile::tempdir().unwrap();
    let src = temp.path().join("snapshot");
    let server = src.join("servers/ilha");
    fs::create_dir_all(server.join("mc-data/Ilha")).unwrap();
    fs::create_dir(src.join("data")).unwrap();
    fs::write(server.join("mc-data/Ilha/level.dat"), b"test-world").unwrap();
    fs::write(server.join("server.json"),json!({
        "id":"ilha","serverName":"Ilha","serverType":"PAPER","edition":"JAVA","maxPlayers":"20",
        "minecraftVersion":"1.21.4","maxMemory":"2G","worldLevelName":"Ilha","port":"25565","onlineMode":true
    }).to_string()).unwrap();
    let mut db = SqliteConnectOptions::new()
        .filename(src.join("data/minepanel.db"))
        .create_if_missing(true)
        .connect()
        .await
        .unwrap();
    sqlx::raw_sql("CREATE TABLE users(id INTEGER,username TEXT,email TEXT,password TEXT,role TEXT,isActive INTEGER,permissions TEXT,serverAccess TEXT,oidc_subject TEXT,created_at TEXT DEFAULT CURRENT_TIMESTAMP);
    CREATE TABLE scheduled_tasks(id INTEGER,server_id TEXT,type TEXT,schedule_kind TEXT,interval_minutes INTEGER,next_run_at TEXT,name TEXT,command TEXT,announcement_index INTEGER,cron_expression TEXT,enabled INTEGER,last_run_at TEXT,last_result TEXT);
    INSERT INTO scheduled_tasks VALUES(1,'ilha','restart','interval',60,CURRENT_TIMESTAMP,'Reinício',NULL,0,NULL,1,NULL,NULL),
      (2,'ilha','announce','cron',NULL,CURRENT_TIMESTAMP,'Aviso','Oi
Até logo',1,'*/15 * * * *',1,CURRENT_TIMESTAMP,'sent'),
      (3,'ilha','command','interval',5,CURRENT_TIMESTAMP,'Salvar','save-all',0,NULL,0,NULL,NULL);
    CREATE TABLE settings(id INTEGER,user_id INTEGER,discord_webhook TEXT,preferences TEXT);
    INSERT INTO settings VALUES(12,8,'test-secret','.');").execute(&mut db).await.unwrap();
    let hash = bcrypt::hash("old-user-password", 4).unwrap();
    sqlx::query("INSERT INTO users(id,username,email,password,role,isActive,serverAccess) VALUES(7,'owner','owner@example.org',?,'ADMIN',1,NULL),(8,'guest',NULL,?,'USER',1,'[\"ilha\"]'),(9,'inactive',NULL,?,'USER',0,NULL)")
        .bind(&hash).bind(&hash).bind(&hash).execute(&mut db).await.unwrap();
    sqlx::query(
        r#"UPDATE users SET permissions='{"viewServerFiles":true,"viewLogs":true}' WHERE id=8"#,
    )
    .execute(&mut db)
    .await
    .unwrap();
    db.close().await.unwrap();
    temp
}

fn login(user: &str) -> Request<Body> {
    Request::post("/auth/login")
        .header("host", "painel.example.org")
        .header("x-forwarded-proto", "https")
        .header("origin", SITE)
        .header("content-type", "application/json")
        .body(Body::from(
            json!({"username":user,"password":"old-user-password"}).to_string(),
        ))
        .unwrap()
}

#[tokio::test]
async fn migration_preserves_accounts_world_and_enforces_https() {
    let dir = fixture().await;
    let src = dir.path().join("snapshot");
    let dest = dir.path().join("panel");
    let original = fs::read(src.join("data/minepanel.db")).unwrap();
    legacy::audit(&src).await.unwrap();
    assert!(!dest.exists());
    legacy::migrate(&src, &dest).await.unwrap();
    assert!(legacy::migrate(&src, &dest).await.is_err());
    assert_eq!(fs::read(src.join("data/minepanel.db")).unwrap(), original);
    assert_eq!(
        fs::read(dest.join("servers/ilha/mc-data/Ilha/level.dat")).unwrap(),
        b"test-world"
    );
    assert_eq!(
        fs::read(dest.join("servers/ilha/world.txt")).unwrap(),
        b"Ilha"
    );
    let pool = db::open(&dest.join("minepanel-rust.sqlite3"))
        .await
        .unwrap();
    let paused: bool =
        sqlx::query_scalar("SELECT enabled=0 AND minutes=60 FROM schedules WHERE id=1")
            .fetch_one(&pool)
            .await
            .unwrap();
    assert!(paused);
    let state = build_state(
        dest.join("servers"),
        pool.clone(),
        Some(public_origin(SITE).unwrap()),
    )
    .await
    .unwrap();
    assert_eq!(state.servers.read().await["ilha"].spec.memory_mb, 2048);
    let app = router_at(state, 3000);
    for (name, value) in [
        ("origin", "https://other.example.org"),
        ("host", "localhost:3000"),
        ("x-forwarded-proto", "http"),
        ("origin", ""),
        ("sec-fetch-site", "cross-site"),
    ] {
        let mut req = login("owner");
        if value.is_empty() {
            req.headers_mut().remove(name);
        } else {
            req.headers_mut().insert(name, value.parse().unwrap());
        }
        assert_eq!(app.clone().oneshot(req).await.unwrap().status(), 403);
    }
    assert_eq!(
        app.clone()
            .oneshot(login("inactive"))
            .await
            .unwrap()
            .status(),
        401
    );
    for (user, id, admin) in [("owner", 7, true), ("guest", 8, false)] {
        let res = app.clone().oneshot(login(user)).await.unwrap();
        assert_eq!(res.status(), 201);
        for value in res.headers().get_all("set-cookie") {
            let c = value.to_str().unwrap();
            assert!(c.starts_with("__Host-") && c.contains("; Secure") && !c.contains("Domain="));
        }
        assert!(res.headers().contains_key("strict-transport-security"));
        let req = Request::get("/auth/me")
            .header("host", "painel.example.org")
            .header("x-forwarded-proto", "https")
            .header("cookie", cookies(&res))
            .body(Body::empty())
            .unwrap();
        let me = body(app.clone().oneshot(req).await.unwrap()).await;
        assert_eq!(me["userId"], id);
        assert_eq!(me["access"]["permissions"]["manageUsers"], admin);
        if !admin {
            assert_eq!(me["access"]["serverAccess"], json!(["ilha"]));
            assert_eq!(me["access"]["permissions"]["viewLogs"], true);
            assert_eq!(me["access"]["permissions"]["useConsole"], false);
        }
    }
    pool.close().await;
}

#[tokio::test]
async fn migrated_permissions_and_schedules_are_enforced() {
    let dir = fixture().await;
    let dest = dir.path().join("panel");
    legacy::migrate(&dir.path().join("snapshot"), &dest)
        .await
        .unwrap();
    let db = db::open(&dest.join("minepanel-rust.sqlite3"))
        .await
        .unwrap();
    let app = api(dest.join("servers"), db.clone()).await.unwrap();
    let session = |name: &str| {
        send(
            &app,
            "POST",
            "/auth/login",
            json!({"username":name,"password":"old-user-password"}),
            "",
        )
    };
    let guest = cookies(&session("guest").await);
    let owner = cookies(&session("owner").await);
    let url = "/servers/ilha/schedules";
    expect_status(&app, "GET", "/servers/ilha/files", json!({}), &guest, 200).await;
    expect_status(&app, "POST", "/servers/ilha/files", json!({}), &guest, 403).await;
    expect_status(&app, "GET", url, json!({}), &guest, 403).await;
    let jobs = body(send(&app, "GET", url, json!({}), &owner).await).await;
    let jobs = jobs.as_array().unwrap();
    assert_eq!(jobs.len(), 3);
    assert!(jobs.iter().all(|j| j["enabled"] == false));
    assert_eq!(jobs[1]["cron"], "*/15 * * * *");
    assert_eq!(jobs[1]["previouslyEnabled"], true);
    assert_eq!(jobs[1]["message"], "sent");
    assert_eq!(jobs[2]["previouslyEnabled"], false);
    assert_eq!(jobs[2]["payload"], "save-all");
    expect_status(
        &app,
        "POST",
        url,
        json!({"action":"toggle","id":2,"enabled":true}),
        &owner,
        200,
    )
    .await;
    assert!(sqlx::query_scalar::<_,bool>("SELECT enabled AND next_at>unixepoch() AND announcement_index=1 FROM schedules WHERE id=2").fetch_one(&db).await.unwrap());
    let sealed: Vec<u8> =
        sqlx::query_scalar("SELECT sealed FROM integration_records WHERE owner_id=8")
            .fetch_one(&db)
            .await
            .unwrap();
    assert!(!sealed.windows(11).any(|w| w == b"test-secret"));
    sqlx::query("UPDATE integration_records SET sealed=zeroblob(length(sealed))")
        .execute(&db)
        .await
        .unwrap();
    assert!(legacy::integrations::verify(&db, &dest).await.is_err());
    db.close().await;
}

#[tokio::test]
async fn migration_aborts_on_missing_world_and_never_replaces_source() {
    let dir = fixture().await;
    let src = dir.path().join("snapshot");
    let dest = dir.path().join("panel");
    fs::remove_file(src.join("servers/ilha/mc-data/Ilha/level.dat")).unwrap();
    assert!(legacy::migrate(&src, &dest).await.is_err());
    assert!(!dest.exists());
    assert!(legacy::migrate(&src, &src.join("panel")).await.is_err());
    assert!(src.join("data/minepanel.db").is_file());
}

#[tokio::test]
async fn migration_blocks_unknown_grants_and_proxy() {
    let dir = fixture().await;
    let src = dir.path().join("snapshot");
    let mut db = SqliteConnectOptions::new()
        .filename(src.join("data/minepanel.db"))
        .connect()
        .await
        .unwrap();
    sqlx::query(r#"UPDATE users SET permissions='{"unknown":true}' WHERE id=8"#)
        .execute(&mut db)
        .await
        .unwrap();
    assert!(
        legacy::audit(&src)
            .await
            .unwrap_err()
            .to_string()
            .contains("permissão desconhecida")
    );
    sqlx::raw_sql("UPDATE users SET permissions=NULL;
        CREATE TABLE instance_settings(id INTEGER,oidc_disable_password_login INTEGER,oidc_issuer TEXT,proxy_enabled BOOLEAN);
        INSERT INTO instance_settings VALUES(1,0,NULL,1);")
        .execute(&mut db).await.unwrap();
    db.close().await.unwrap();
    assert!(
        legacy::audit(&src)
            .await
            .unwrap_err()
            .to_string()
            .contains("Proxy")
    );
}

#[tokio::test]
async fn migration_never_bypasses_oidc() {
    let dir = fixture().await;
    let src = dir.path().join("snapshot");
    let mut db = SqliteConnectOptions::new()
        .filename(src.join("data/minepanel.db"))
        .connect()
        .await
        .unwrap();
    sqlx::raw_sql(
        "CREATE TABLE instance_settings(oidc_disable_password_login INTEGER,oidc_issuer TEXT);
      INSERT INTO instance_settings VALUES(1, NULL);",
    )
    .execute(&mut db)
    .await
    .unwrap();
    db.close().await.unwrap();
    let dest = dir.path().join("panel");
    let error = legacy::migrate(&src, &dest).await.unwrap_err();
    assert!(error.to_string().contains("OIDC"));
    assert!(!dest.exists());
}

#[tokio::test]
async fn production_rejects_uninitialized_data_and_invalid_origins() {
    for url in [
        "http://site.example",
        "https://user@site.example",
        "https://site.example/path",
        "https://site.example?x",
        "https://site.example#x",
        "",
    ] {
        assert!(public_origin(url).is_err());
    }
    let dir = tempfile::tempdir().unwrap();
    let db = db::open(&dir.path().join("test.sqlite3")).await.unwrap();
    assert!(
        build_state(
            dir.path().join("servers"),
            db,
            Some(public_origin(SITE).unwrap())
        )
        .await
        .is_err()
    );
    assert!(!dir.path().join("setup-code.txt").exists());
}
