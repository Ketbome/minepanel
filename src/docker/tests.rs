use super::*;
use crate::servers::{Spec, save};

#[test]
fn installed_neoforge_pins_the_loader_without_provider_secrets() {
    let tmp = tempfile::tempdir().unwrap();
    let mut server = sample(tmp.path(), Edition::Java, "ilha");
    server.spec.server_type = "NEOFORGE".into();
    server.spec.minecraft_version = "26.2".into();
    server.installed_neoforge = Some("26.2.0.95".into());
    let manifest = compose(&server, None);
    let env = &manifest["services"]["mc"]["environment"];
    assert_eq!(env["NEOFORGE_VERSION"], "26.2.0.95");
    assert_eq!(env["TYPE"], "NEOFORGE");
    assert!(env.get("CF_API_KEY").is_none());
}

#[test]
fn java_bindings_are_opt_in_and_scoped_to_the_game_port() {
    let tmp = tempfile::tempdir().unwrap();
    let s = sample(tmp.path(), Edition::Java, "ilha");
    let original = runtime(&s);
    let mut servers =
        std::collections::BTreeMap::from([("ilha".to_owned(), std::sync::Arc::new(s))]);
    for invalid in [
        "ilha=0.0.0.0:32563",
        "ilha=192.0.2.1:25575",
        "outra=192.0.2.1:32563",
    ] {
        assert!(crate::servers::configure_java(&mut servers, invalid, "").is_err());
    }
    assert!(
        crate::servers::configure_java(
            &mut servers,
            "ilha=192.0.2.1:32563",
            "https://wrong:25565/"
        )
        .is_err()
    );
    crate::servers::configure_java(&mut servers, "ilha=192.0.2.1:32563", "game.example.org")
        .unwrap();
    let server = &servers["ilha"];
    assert_eq!(server.public_host.as_deref(), Some("game.example.org"));
    assert_ne!(runtime(server), original);
    let config = compose(server, None);
    assert_eq!(
        config["services"]["mc"]["ports"],
        json!(["192.0.2.1:32563:25565/tcp"])
    );
    assert_eq!(
        config["services"]["mc"]["environment"]["ONLINE_MODE"],
        "TRUE"
    );
}

// Only compiled into the test executable. Never change online mode for panel servers.
pub(crate) async fn start_player_benchmark(s: &Server) -> ApiResult<()> {
    crate::files::modpacks::verify(s).await?;
    s.ensure_world()?;
    let mut manifest = compose(s, None);
    let mc = &mut manifest["services"]["mc"];
    assert_eq!(
        mc["ports"],
        json!([format!("127.0.0.1:{}:25565/tcp", s.spec.port)])
    );
    let env = mc["environment"].as_object_mut().unwrap();
    for (key, value) in [
        ("ONLINE_MODE", "FALSE"),
        ("ENFORCE_SECURE_PROFILE", "FALSE"),
        ("PAUSE_WHEN_EMPTY_SECONDS", "-1"),
        ("LEVEL_TYPE", "minecraft:flat"),
        (
            "GENERATOR_SETTINGS",
            r#"{"biome":"minecraft:plains","layers":[{"block":"minecraft:bedrock","height":1},{"block":"minecraft:dirt","height":2},{"block":"minecraft:grass_block","height":1}]}"#,
        ),
        ("SEED", "12142026"),
        ("MODE", "creative"),
        ("DIFFICULTY", "peaceful"),
        ("VIEW_DISTANCE", "8"),
        ("SIMULATION_DISTANCE", "6"),
    ] {
        env.insert(key.into(), json!(value));
    }
    libraries::prepare(s, &manifest).await?;
    project(
        s,
        &manifest,
        &[
            "up",
            "-d",
            "--no-build",
            "--pull",
            "missing",
            "--no-recreate",
            "mc",
        ],
    )
    .await?;
    Ok(())
}

fn sample(path: &std::path::Path, edition: Edition, id: &str) -> Server {
    save(
        path,
        Spec {
            id: id.into(),
            server_name: "Mundo local".into(),
            edition,
            server_type: "VANILLA".into(),
            minecraft_version: "LATEST".into(),
            port: "32563".into(),
            max_players: 6,
            memory_mb: 1024,
        },
        &Default::default(),
    )
    .unwrap()
}

#[test]
fn manifests_use_fixed_images_loopback_and_separate_bedrock_transport() {
    let root = tempfile::tempdir().unwrap();
    let java = sample(root.path(), Edition::Java, "java");
    let bedrock = sample(root.path(), Edition::Bedrock, "bedrock");
    let j = &compose(&java, Some("Ilha"))["services"]["mc"];
    assert_eq!(j["environment"]["LEVEL"], "Ilha");
    assert_eq!(j["image"], "itzg/minecraft-server:latest");
    assert_eq!(j["ports"], json!(["127.0.0.1:32563:25565/tcp"]));
    assert_eq!(j["environment"]["MEMORY"], "1024M");
    assert_eq!(j["environment"]["ONLINE_MODE"], "TRUE");
    assert_eq!(j["volumes"][0]["source"], "./mc-data");
    let b = &compose(&bedrock, Some("Praia"))["services"]["mc"];
    assert_eq!(b["environment"]["LEVEL_NAME"], "Praia");
    assert_eq!(b["image"], "itzg/minecraft-bedrock-server:latest");
    assert_eq!(b["ports"][1], "127.0.0.1:32564-32569:32564-32569/udp");
    assert_eq!(
        b["environment"]["SERVER_UDP_PORTS"],
        "127.0.0.1:32564-32569:32564-32569"
    );
    assert_ne!(java.key, bedrock.key);
}

#[tokio::test]
async fn rejects_unowned_containers_and_multiline_commands() {
    let root = tempfile::tempdir().unwrap();
    let s = sample(root.path(), Edition::Java, "test");
    let mut items = Inventory::new();
    assert_eq!(status(&items, &s).unwrap()["state"], "missing");
    items.insert(
        s.name(),
        Container {
            id: "123".into(),
            state: "running".into(),
            description: "Up".into(),
            owner: "foreign".into(),
            runtime: String::new(),
        },
    );
    assert!(matches!(status(&items, &s), Err(ApiError::Unavailable)));
    for invalid in ["", "  /", "--help", "list\nstop", "list\rstop"] {
        assert!(matches!(command(&s, invalid).await, Err(ApiError::Invalid)));
    }
}

async fn check_dashboard(
    app: &axum::Router,
    auth: &str,
    s: &Server,
    c: &Container,
) -> ApiResult<()> {
    use crate::tests::send;
    use http_body_util::BodyExt;

    for (path, metrics) in [
        ("/servers/all-status/smoke?resources=false", false),
        ("/servers/all-status/smoke", true),
    ] {
        let response = send(app, "GET", path, json!({}), auth).await;
        let body = axum::body::to_bytes(response.into_body(), 65536)
            .await
            .map_err(|_| ApiError::Operation)?;
        let state: Value = serde_json::from_slice(&body).map_err(|_| ApiError::Operation)?;
        let item = &state["smoke"];
        if item["state"] != "running"
            || !item["logs"].is_string()
            || item["resources"]["memory"].is_string() != metrics
        {
            return Err(ApiError::Operation);
        }
    }

    let feed = live::subscribe(s, c)?;
    let second = live::subscribe(s, c)?;
    if !std::sync::Arc::ptr_eq(&feed, &second) {
        return Err(ApiError::Operation);
    }
    let mut stream = send(app, "GET", "/servers/smoke/metrics", json!({}), auth)
        .await
        .into_body();
    let frame = timeout(Duration::from_secs(10), stream.frame())
        .await
        .map_err(|_| ApiError::Timeout)?
        .and_then(Result::ok)
        .and_then(|f| f.into_data().ok())
        .ok_or(ApiError::Operation)?;
    let payload = frame.strip_prefix(b"data: ").ok_or(ApiError::Operation)?;
    let event: Value = serde_json::from_slice(payload).map_err(|_| ApiError::Operation)?;
    if !event["cpu"].is_string() || live::latest(s, c).is_none() {
        return Err(ApiError::Operation);
    }
    drop((stream, feed, second));
    if live::latest(s, c).is_some() {
        return Err(ApiError::Operation);
    }
    Ok(())
}

async fn check_container(
    op: &crate::servers::Operation,
    manifest: &Value,
    app: &axum::Router,
    auth: &str,
) -> ApiResult<()> {
    use crate::files::worlds::backups::scheduled;
    let s = &op.server;
    project(
        s,
        manifest,
        &["up", "-d", "--no-build", "--pull", "never", "mc"],
    )
    .await?;
    let c = container(s).await?;
    let result = cli(
        &["exec", c.running_id()?, "cat", "/data/probe.txt"],
        None,
        10,
    )
    .await?;
    if result != "minepanel-check" {
        return Err(ApiError::Operation);
    }
    check_dashboard(app, auth, s, &c).await?;
    if !matches!(stop_for_backup(s, false).await, Err(ApiError::StopRequired)) {
        return Err(ApiError::Operation);
    }
    let world = s.dir.join("mc-data/world");
    std::fs::create_dir(&world)?;
    std::fs::write(world.join("level.dat"), b"probe")?;
    // A blocked destination forces a failure after the controlled stop.
    let blocked = s.dir.join("backups");
    std::fs::write(&blocked, b"blocked")?;
    if !matches!(scheduled(op, 1, 2, true).await, Err(ApiError::Protected))
        || container(s).await?.running_id()? != c.id
    {
        return Err(ApiError::Operation);
    }
    std::fs::remove_file(blocked)?;
    scheduled(op, 1, 2, true).await?;
    if container(s).await?.running_id()? != c.id
        || std::fs::read_dir(s.dir.join("backups"))?.count() != 1
    {
        return Err(ApiError::Operation);
    }
    control(s, Action::Restart).await?;
    control(s, Action::Stop).await?;
    if status(&inventory().await?, s)?["state"] != "exited" {
        return Err(ApiError::Operation);
    }
    if status(&inventory().await?, s)?["versionPending"] != false {
        return Err(ApiError::Operation);
    }
    control(s, Action::Start(false)).await?;
    container(s).await?.running_id()?;
    if !matches!(retire(s).await, Err(ApiError::Unavailable)) {
        return Err(ApiError::Operation);
    }
    control(s, Action::Stop).await?;
    retire(s).await?;
    if status(&inventory().await?, s)?["state"] != "missing" {
        return Err(ApiError::Operation);
    }
    Ok(())
}

#[tokio::test]
#[ignore = "Needs local Docker Compose and a cached postgres:18-alpine test image"]
async fn docker_lifecycle_local() {
    let root = tempfile::tempdir_in("target").unwrap();
    let s = sample(root.path(), Edition::Java, "smoke");
    assert!(matches!(
        control(&s, Action::Start(false)).await,
        Err(ApiError::Eula)
    ));
    s.ensure_world().unwrap();
    let bed = sample(root.path(), Edition::Bedrock, "bed");
    bed.ensure_world().unwrap();
    for cfg in [&s, &bed] {
        project(cfg, &compose(cfg, Some("Ilha")), &["config", "--quiet"])
            .await
            .unwrap();
    }
    let probe = s.dir.join("mc-data/probe.txt");
    std::fs::write(&probe, "minepanel-check").unwrap();
    let mut manifest = compose(&s, None);
    let mc = &mut manifest["services"]["mc"];
    mc["image"] = json!("postgres:18-alpine");
    mc["entrypoint"] = json!(["/bin/sleep", "240"]);
    mc["init"] = json!(true);
    mc["tmpfs"] = json!(["/var/lib/postgresql"]);
    mc["environment"] = json!({});
    mc["ports"] = json!([]);
    let db = crate::db::open(&root.path().join("test.sqlite"))
        .await
        .unwrap();
    let app = crate::app_state(root.path().to_owned(), db).await.unwrap();
    let op = crate::servers::Operation::acquire(&app, "smoke")
        .await
        .unwrap();
    let router = crate::router(app);
    let auth = crate::tests::setup(&router).await;
    let result = check_container(&op, &manifest, &router, &auth).await;
    project(&s, &manifest, &["down", "--timeout", "5", "--volumes"])
        .await
        .unwrap();
    result.unwrap();
    assert_eq!(std::fs::read_to_string(probe).unwrap(), "minepanel-check");
}

#[test]
fn versioned_manifests_use_fixed_runtimes_and_preserve_the_mount() {
    let root = tempfile::tempdir().unwrap();
    let mut server = sample(root.path(), Edition::Java, "modded");
    for (kind, release, tag) in [
        ("FORGE", "1.12.2", "java8"),
        ("FABRIC", "1.20.1", "java17"),
        ("NEOFORGE", "1.21.1", "java21"),
        ("PAPER", "1.21.4", "java21"),
    ] {
        server.spec.server_type = kind.into();
        server.spec.minecraft_version = release.into();
        let config = &compose(&server, None)["services"]["mc"];
        assert_eq!(config["image"], format!("itzg/minecraft-server:{tag}"));
        assert_eq!(config["environment"]["TYPE"], kind);
        assert_eq!(config["environment"]["VERSION"], release);
        assert_eq!(config["volumes"][0]["source"], "./mc-data");
        assert_eq!(
            config["labels"]["io.minepanel.rust.runtime"],
            if matches!(kind, "FORGE" | "NEOFORGE") {
                format!("{kind}:{release}:libraries-v1")
            } else {
                format!("{kind}:{release}")
            }
        );
    }
    let mut bed = sample(root.path(), Edition::Bedrock, "pinned");
    bed.spec.minecraft_version = "1.26.50.2".into();
    assert_eq!(
        compose(&bed, None)["services"]["mc"]["environment"]["VERSION"],
        "1.26.50.2"
    );
}

#[test]
fn stats_with_terminal_controls_and_profile_mounts() {
    let line = "\x1b[J\x1b[H{\"CPUPerc\":\"104%\",\"MemPerc\":\"27%\",\"NetIO\":\"2kB / 1kB\",\"PIDs\":\"4\"}\x1b[K";
    let stats = live::sample(line).unwrap();
    assert_eq!(stats["cpu"], "104%");
    assert_eq!(stats["pids"], "4");
    assert!(live::sample("\x1b[K").is_err());
    let root = tempfile::tempdir().unwrap();
    let mut s = sample(root.path(), Edition::Java, "modded");
    let id = "a".repeat(64);
    s.pack = Some(crate::files::modpacks::Pack {
        id: id.clone(),
        name: "Test".into(),
        version: "1".into(),
        minecraft: "1.21.4".into(),
        loader: "FABRIC".into(),
        files: 5,
    });
    let mc = &compose(&s, None)["services"]["mc"];
    assert_eq!(mc["volumes"][0]["source"], format!("./pack-{id}-mc-data"));
    assert_eq!(mc["volumes"][1]["source"], format!("./pack-{id}.mrpack"));
    assert_eq!(mc["volumes"][1]["read_only"], true);
    assert_eq!(
        mc["environment"]["MODRINTH_MODPACK"],
        mc["volumes"][1]["target"]
    );
    assert_eq!(mc["environment"]["TYPE"], "MODRINTH");
}

#[test]
fn library_volumes_belong_to_one_server_and_profile() {
    let root = tempfile::tempdir().unwrap();
    let mut s = sample(root.path(), Edition::Java, "modded");
    for kind in ["PAPER", "FABRIC", "VANILLA"] {
        s.spec.server_type = kind.into();
        assert!(compose(&s, None)["volumes"].is_null());
    }
    s.spec.server_type = "FORGE".into();
    let forge = compose(&s, None);
    let base = &forge["volumes"]["libraries"]["name"];
    assert!(base.as_str().unwrap().contains(&s.key));
    assert_eq!(
        forge["services"]["mc"]["volumes"][1]["target"],
        "/data/libraries"
    );
    assert_eq!(
        forge["services"]["mc"]["volumes"][1]["volume"]["nocopy"],
        true
    );
    let mut servers = Inventory::new();
    servers.insert(
        s.name(),
        Container {
            id: "id".into(),
            owner: s.key.clone(),
            state: "exited".into(),
            description: String::new(),
            runtime: "FORGE:LATEST".into(),
        },
    );
    assert_eq!(status(&servers, &s).unwrap()["versionPending"], true);
    s.spec.server_type = "NEOFORGE".into();
    let mut last = base.clone();
    for id in ["a".repeat(64), "b".repeat(64)] {
        s.pack = Some(crate::files::modpacks::Pack {
            id,
            name: "Test".into(),
            version: "1".into(),
            minecraft: "1.21.4".into(),
            loader: "NEOFORGE".into(),
            files: 2,
        });
        let pack = compose(&s, None);
        assert_eq!(
            pack["services"]["mc"]["volumes"][2]["target"],
            "/data/libraries"
        );
        let name = &pack["volumes"]["libraries"]["name"];
        assert_ne!(name, base);
        assert_ne!(name, &last);
        last = name.clone();
    }
    assert!(compose(&sample(root.path(), Edition::Bedrock, "bed"), None)["volumes"].is_null());
    s.ensure_world().unwrap();
    std::fs::write(s.data_dir().join("libraries"), "not a folder").unwrap();
    assert!(matches!(
        libraries::validate_mount(&s),
        Err(ApiError::Protected)
    ));
}

#[tokio::test]
#[ignore = "Needs Docker Compose and a cached postgres:18-alpine image"]
async fn library_migration_is_one_way_and_survives_recreation() {
    let root = tempfile::tempdir_in("target").unwrap();
    let mut s = sample(root.path(), Edition::Java, "cache-test");
    s.spec.server_type = "NEOFORGE".into();
    s.ensure_world().unwrap();
    let host = s.data_dir().join("libraries");
    std::fs::create_dir_all(host.join("legacy")).unwrap();
    let input = host.join("legacy/sample.jar");
    std::fs::write(&input, "before").unwrap();
    let mut spec = compose(&s, None);
    let image = "postgres:18-alpine";
    spec["services"]["mc"]["image"] = json!(image);
    let mount = format!(
        "type=volume,src={},dst=/cache",
        spec["volumes"]["libraries"]["name"].as_str().unwrap()
    );
    let probe = async |script: &str| {
        cli(
            &[
                "run",
                "--rm",
                "--pull",
                "never",
                "--network",
                "none",
                "--user",
                "1000:1000",
                "--mount",
                &mount,
                "--entrypoint",
                "/bin/sh",
                image,
                "-ec",
                script,
            ],
            None,
            25,
        )
        .await
    };
    let result:ApiResult<()>=async{
        libraries::prepare(&s,&spec).await?;
        probe("test \"$(cat /cache/legacy/sample.jar)\" = before && echo active > /cache/legacy/sample.jar").await?;
        libraries::prepare(&s,&spec).await?;
        probe("test \"$(cat /cache/legacy/sample.jar)\" = active").await?;
        Ok(())
    }.await;
    let removed = remove_test_volume(&s).await;
    result.unwrap();
    removed.unwrap();
    assert_eq!(std::fs::read(input).unwrap(), b"before");
}
