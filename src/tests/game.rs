use super::storage::put;
use super::*;
use std::io::{Cursor, Write};
use zip::{ZipWriter, write::SimpleFileOptions};

fn jar(descriptor: &str) -> Vec<u8> {
    let mut zip = ZipWriter::new(Cursor::new(Vec::new()));
    zip.start_file(descriptor, SimpleFileOptions::default())
        .unwrap();
    zip.write_all(b"{}").unwrap();
    zip.finish().unwrap().into_inner()
}

fn update(kind: &str, version: &str) -> serde_json::Value {
    json!({"serverType":kind,"minecraftVersion":version,"backup":true,"confirm":"ilha"})
}

#[tokio::test]
async fn game_permissions_and_players_only_return_public_fields() {
    let (dir, _db, app) = test_app().await;
    let admin = setup(&app).await;
    let (path, user) = create_guest(&app, &admin).await;
    expect_status(
        &app,
        "PATCH",
        &path,
        json!({"serverAccess":["ilha"]}),
        &admin,
        200,
    )
    .await;
    for path in ["/servers/ilha/players", "/servers/ilha/extensions"] {
        expect_status(&app, "GET", path, json!({}), &user, 403).await;
        expect_status(&app, "GET", path, json!({}), "", 401).await;
    }
    expect_status(
        &app,
        "POST",
        "/servers/ilha/version",
        update("FORGE", "1.20.1"),
        &user,
        403,
    )
    .await;
    expect_status(
        &app,
        "POST",
        "/servers/ilha/players",
        json!({"action":"op","name":"Steve"}),
        &user,
        403,
    )
    .await;
    assert_eq!(
        put(
            &app,
            "/servers/ilha/extensions?name=a.jar&kind=mod",
            "data",
            &user
        )
        .await
        .status(),
        403
    );
    let root = dir.path().join("servers/ilha/mc-data");
    fs::create_dir(&root).unwrap();
    fs::write(
        root.join("ops.json"),
        r#"[{"name":"Luna","uuid":"private"}]"#,
    )
    .unwrap();
    fs::write(root.join("whitelist.json"), r#"[{"name":"luna"}]"#).unwrap();
    fs::write(
        root.join("banned-players.json"),
        r#"[{"name":"Alex","reason":"private"}]"#,
    )
    .unwrap();
    let result = get_json(&app, "/servers/ilha/players", &admin).await;
    assert_eq!(result["players"].as_array().unwrap().len(), 2);
    assert_eq!(result["players"][0]["banned"], true);
    assert_eq!(result["players"][1]["allowed"], true);
    assert_eq!(result["players"][1]["operator"], true);
    assert!(!result.to_string().contains("private"));
    let root = dir.path().join("servers/vila/mc-data");
    fs::create_dir(&root).unwrap();
    fs::write(
        root.join("allowlist.json"),
        r#"[{"name":"Player One","xuid":"1234"}]"#,
    )
    .unwrap();
    fs::write(
        root.join("permissions.json"),
        r#"[{"permission":"operator","xuid":"1234"}]"#,
    )
    .unwrap();
    let result = get_json(&app, "/servers/vila/players", &admin).await;
    assert_eq!(result["players"][0]["operator"], true);
    assert!(!result.to_string().contains("1234"));
}

#[tokio::test]
async fn rejects_bad_versions_and_malformed_commands_before_docker() {
    let (_dir, _db, app) = test_app().await;
    let auth = setup(&app).await;
    for (kind, v) in [
        ("CUSTOM", "LATEST"),
        ("PAPER", "1..2"),
        ("VANILLA", "../../x"),
        ("FABRIC", "$VERSION"),
    ] {
        expect_status(
            &app,
            "POST",
            "/servers/ilha/version",
            update(kind, v),
            &auth,
            400,
        )
        .await;
    }
    for value in ["*", "@a", "Alex\nstop", "foo bar", "A\"", "--help"] {
        expect_status(
            &app,
            "POST",
            "/servers/ilha/players",
            json!({"action":"kick","name":value}),
            &auth,
            400,
        )
        .await;
    }
    expect_status(
        &app,
        "POST",
        "/servers/vila/players",
        json!({"action":"ban","name":"Player"}),
        &auth,
        400,
    )
    .await;
    expect_status(
        &app,
        "GET",
        "/servers/vila/extensions",
        json!({}),
        &auth,
        400,
    )
    .await;
}

#[tokio::test]
#[ignore = "Checks Docker before changing versions and managing JARs"]
async fn version_and_extensions_persist_while_preserving_previous_world() {
    let (dir, db, app) = test_app().await;
    let admin = setup(&app).await;
    let root = dir.path().join("servers");
    let world = root.join("ilha/mc-data/world");
    fs::create_dir_all(&world).unwrap();
    fs::write(world.join("level.dat"), "original").unwrap();
    let version = "/servers/ilha/version";
    let plugins = "/servers/ilha/extensions?kind=plugin&name=test.jar";
    let mods = "/servers/ilha/extensions?kind=mod&name=test.jar";
    let extensions = "/servers/ilha/extensions";
    expect_status(
        &app,
        "POST",
        version,
        update("PAPER", "1.21.4"),
        &admin,
        200,
    )
    .await;
    assert_eq!(
        get_json(&app, "/servers/ilha/backups", &admin)
            .await
            .as_array()
            .unwrap()
            .len(),
        1
    );
    assert_eq!(put(&app, plugins, "not a jar", &admin).await.status(), 400);
    assert_eq!(
        put(&app, plugins, jar("fabric.mod.json"), &admin)
            .await
            .status(),
        400
    );
    assert_eq!(
        put(&app, plugins, jar("plugin.yml"), &admin).await.status(),
        200
    );
    assert_eq!(
        put(&app, plugins, jar("plugin.yml"), &admin).await.status(),
        409
    );
    let toggle =
        |enabled| json!({"action":"toggle","kind":"plugin","name":"test.jar","enabled":enabled});
    expect_status(&app, "POST", extensions, toggle(true), &admin, 200).await;
    assert!(
        root.join("ilha/mc-data/plugins/test.jar.disabled")
            .is_file()
    );
    expect_status(&app, "POST", extensions, toggle(false), &admin, 200).await;
    let archive = json!({"action":"archive","kind":"plugin","name":"test.jar","enabled":true,"confirm":"test.jar"});
    expect_status(&app, "POST", extensions, archive, &admin, 200).await;
    assert_eq!(get_json(&app, extensions, &admin).await, json!([]));
    expect_status(
        &app,
        "POST",
        version,
        update("FABRIC", "1.20.1"),
        &admin,
        200,
    )
    .await;
    let bad = "/servers/ilha/extensions?kind=mod&name=..%2Ftest.jar";
    assert_eq!(
        put(&app, bad, jar("fabric.mod.json"), &admin)
            .await
            .status(),
        400
    );
    assert_eq!(
        put(&app, mods, jar("fabric.mod.json"), &admin)
            .await
            .status(),
        200
    );
    expect_status(
        &app,
        "POST",
        version,
        update("FORGE", "1.20.1"),
        &admin,
        400,
    )
    .await;
    let app = api(root, db).await.unwrap();
    let loaded = get_json(&app, "/servers/ilha", &admin).await;
    assert_eq!(loaded["serverType"], "FABRIC");
    assert_eq!(loaded["minecraftVersion"], "1.20.1");
    assert_eq!(
        fs::read_to_string(world.join("level.dat")).unwrap(),
        "original"
    );
    assert_eq!(get_json(&app, extensions, &admin).await[0]["kind"], "mod");
}
