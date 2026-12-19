use super::storage::put;
use super::*;
use std::io::{Cursor, Write};
use zip::{ZipWriter, write::SimpleFileOptions};

fn pack(path: &str) -> Vec<u8> {
    let mut zip = ZipWriter::new(Cursor::new(Vec::new()));
    zip.start_file("modrinth.index.json", SimpleFileOptions::default())
        .unwrap();
    let index = json!({"name":"Ilhas","versionId":"1.0","formatVersion":1,"game":"minecraft",
        "dependencies":{"minecraft":"1.21.4","fabric-loader":"0.16.10"},
        "files":[{"path":path,"downloads":["https://cdn.modrinth.com/data/test.jar"],
        "hashes":{"sha1":"a".repeat(40),"sha512":"b".repeat(128)},"fileSize":100}]});
    zip.write_all(index.to_string().as_bytes()).unwrap();
    zip.finish().unwrap().into_inner()
}

const LIB: &str = "/servers/ilha/modpacks";
#[tokio::test]
async fn private_library_validates_paths_and_archives() {
    let (dir, _db, app) = test_app().await;
    let admin = setup(&app).await;
    let (_, guest) = create_guest(&app, &admin).await;
    for url in [LIB, "/servers/ilha/modrinth?kind=modpack"] {
        expect_status(&app, "GET", url, json!({}), &guest, 403).await;
        expect_status(&app, "GET", url, json!({}), "", 401).await;
    }
    expect_status(&app, "GET", "/servers/ilha/metrics", json!({}), &guest, 404).await;
    expect_status(
        &app,
        "GET",
        "/servers/vila/modpacks",
        json!({}),
        &admin,
        400,
    )
    .await;
    expect_status(
        &app,
        "GET",
        "/servers/ilha/modrinth?kind=modpack&project=..",
        json!({}),
        &admin,
        400,
    )
    .await;
    for path in [
        "../evil",
        "/tmp/x",
        "mods/../../x",
        "C:/a.jar",
        "mods\\a.jar",
    ] {
        assert_eq!(put(&app, LIB, pack(path), &admin).await.status(), 400);
    }
    let data = pack("mods/a.jar");
    let res = put(&app, LIB, data.clone(), &admin).await;
    assert_eq!(res.status(), 200);
    let pack = body(res).await;
    assert_eq!(pack["loader"], "FABRIC");
    assert_eq!(put(&app, LIB, data, &admin).await.status(), 409);
    assert_eq!(get_json(&app, LIB, &admin).await, json!([pack]));
    expect_status(
        &app,
        "POST",
        LIB,
        json!({"id":pack["id"],"action":"archive"}),
        &admin,
        200,
    )
    .await;
    assert_eq!(get_json(&app, LIB, &admin).await, json!([]));
    assert!(!dir.path().join("servers/ilha/mc-data").exists());
}

#[tokio::test]
#[ignore = "Requires Docker"]
async fn profile_roundtrip() {
    let (dir, db, app) = test_app().await;
    let admin = setup(&app).await;
    let root = dir.path().join("servers/ilha");
    fs::create_dir(root.join("mc-data")).unwrap();
    fs::write(root.join("mc-data/original.txt"), "original").unwrap();
    let p = body(put(&app, LIB, pack("mods/a.jar"), &admin).await).await;
    let id = p["id"].as_str().unwrap();
    let action = |action: &str| json!({"id":id,"action":action});
    expect_status(&app, "POST", LIB, action("activate"), &admin, 200).await;
    let restarted = api(dir.path().join("servers"), db).await.unwrap();
    let state = get_json(&restarted, "/servers/ilha", &admin).await;
    assert_eq!(state["activePack"], p);
    assert_eq!(state["serverType"], "FABRIC");
    assert_eq!(state["minecraftVersion"], "1.21.4");
    assert_eq!(state["active"], false);
    expect_status(&restarted, "POST", LIB, action("archive"), &admin, 409).await;
    expect_status(
        &restarted,
        "POST",
        "/servers/ilha/version",
        json!({"serverType":"PAPER","minecraftVersion":"LATEST","confirm":"ilha","backup":false}),
        &admin,
        409,
    )
    .await;
    fs::write(root.join(format!("pack-{id}.mrpack")), "bad").unwrap();
    expect_status(&restarted, "POST", LIB, action("deactivate"), &admin, 200).await;
    expect_status(&restarted, "POST", LIB, action("activate"), &admin, 400).await;
    let state = get_json(&restarted, "/servers/ilha", &admin).await;
    assert_eq!(state["serverType"], "VANILLA");
    assert_eq!(state["minecraftVersion"], "LATEST");
    assert_eq!(state["active"], true);
    assert_eq!(
        fs::read(root.join("mc-data/original.txt")).unwrap(),
        b"original"
    );
}

#[tokio::test]
#[ignore = "Requires Modrinth and Docker. Downloads but never executes a JAR in a temporary directory."]
async fn modrinth_download() {
    let (dir, _db, app) = test_app().await;
    let admin = setup(&app).await;
    for (loader, port, kind, query, id) in [
        ("FABRIC", "25566", "mod", "lithium", "gvQqBUqZ"),
        ("PAPER", "25567", "plugin", "luckperms", "Vebnzrzj"),
    ] {
        let name = loader.to_ascii_lowercase();
        let mut server = spec(&name, port, "JAVA");
        server["serverType"] = json!(loader);
        server["minecraftVersion"] = json!("1.21.4");
        expect_status(&app, "POST", "/servers", server, &admin, 201).await;
        let base = format!("/servers/{name}/modrinth");
        let hits = get_json(&app, &format!("{base}?kind={kind}&q={query}"), &admin).await;
        assert!(
            hits["hits"]
                .as_array()
                .unwrap()
                .iter()
                .any(|h| h["id"] == id),
            "{hits}"
        );
        let versions = get_json(&app, &format!("{base}?kind={kind}&project={id}"), &admin).await;
        let v = &versions["versions"][0];
        assert!(v["id"].is_string(), "{versions}");
        expect_status(
            &app,
            "POST",
            &base,
            json!({"kind":kind,"version":v["id"]}),
            &admin,
            200,
        )
        .await;
        assert!(
            dir.path()
                .join(format!("servers/{name}/mc-data/{kind}s"))
                .join(v["name"].as_str().unwrap())
                .is_file()
        );
    }
}
