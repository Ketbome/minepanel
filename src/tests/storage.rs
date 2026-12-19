use super::*;

pub(super) async fn put(app: &Router, uri: &str, data: impl Into<Body>, auth: &str) -> Response {
    let request = Request::put(uri)
        .header("host", "minepanel-8092.localhost:8092")
        .header("cookie", auth)
        .body(data.into())
        .unwrap();
    app.clone().oneshot(request).await.unwrap()
}

#[tokio::test]
async fn storage_is_admin_only_and_confined_to_game_data() {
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
    let base = "/servers/ilha/files";
    let world = "/servers/ilha/worlds";
    for uri in [base, world] {
        expect_status(&app, "GET", uri, json!({}), "", 401).await;
        expect_status(&app, "GET", uri, json!({}), &user, 403).await;
    }
    assert_eq!(
        put(&app, "/servers/ilha/files/content?path=a", "x", &user)
            .await
            .status(),
        403
    );
    assert_eq!(get_json(&app, base, &admin).await["entries"], json!([]));
    assert_eq!(get_json(&app, world, &admin).await["active"], "world");
    assert_eq!(
        get_json(&app, "/servers/vila/worlds", &admin).await["active"],
        "Bedrock level"
    );
    let root = dir.path().join("servers/ilha/mc-data");
    assert!(!root.exists());
    fs::create_dir(&root).unwrap();
    fs::write(root.join("mapa.txt"), "Ilha").unwrap();
    for path in [
        "..%2Fserver.json",
        "%2e%2e%5cserver.json",
        "C%3A%5CWindows",
        "%2Ftmp",
        "nul.txt",
        "x%3Ay",
        "sub%2F..%2Fsecret",
        "file.",
        "a%00b",
        "x%2F%2Fy",
    ] {
        let uri = format!("{base}/content?path={path}");
        expect_status(&app, "GET", &uri, json!({}), &admin, 400).await;
    }
    let text = get_json(
        &app,
        "/servers/ilha/files/content?path=mapa.txt&revision=read",
        &admin,
    )
    .await;
    assert_eq!(text["text"], "Ilha");
    assert_eq!(text["revision"].as_str().unwrap().len(), 64);
}

#[tokio::test]
#[ignore = "Requires permission to create a hard link in a temporary directory"]
async fn storage_rejects_files_linked_from_outside_the_mount() {
    let (dir, _db, app) = test_app().await;
    let admin = setup(&app).await;
    let root = dir.path().join("servers/ilha/mc-data");
    fs::create_dir(&root).unwrap();
    fs::hard_link(
        root.parent().unwrap().join("server.json"),
        root.join("alias"),
    )
    .unwrap();
    expect_status(
        &app,
        "GET",
        "/servers/ilha/files/content?path=alias",
        json!({}),
        &admin,
        403,
    )
    .await;
    #[cfg(unix)]
    {
        std::os::unix::fs::symlink(dir.path(), root.join("outside")).unwrap();
        expect_status(
            &app,
            "GET",
            "/servers/ilha/files?path=outside",
            json!({}),
            &admin,
            403,
        )
        .await;
    }
}

#[tokio::test]
#[ignore = "Checks the stopped state through the local Docker engine"]
async fn edits_require_current_revision_and_archive_without_deleting() {
    let (dir, _db, app) = test_app().await;
    let admin = setup(&app).await;
    let base = "/servers/ilha/files";
    let mkdir = json!({"action":"mkdir","path":"config"});
    expect_status(&app, "POST", base, mkdir, &admin, 200).await;
    let path = "config/a.txt";
    let url = format!("{base}/content?path={path}");
    let data = "ab".repeat(25000);
    assert_eq!(put(&app, &url, data.clone(), &admin).await.status(), 200);
    assert_eq!(put(&app, &url, "duplicate", &admin).await.status(), 409);
    let read = get_json(&app, &format!("{url}&revision=read"), &admin).await;
    assert_eq!(read["text"], data);
    let edit = format!("{url}&revision={}", read["revision"].as_str().unwrap());
    assert_eq!(put(&app, &edit, "modified", &admin).await.status(), 200);
    assert_eq!(put(&app, &edit, "stale", &admin).await.status(), 409);
    let result = send(&app, "GET", &url, json!({}), &admin).await;
    assert_eq!(result.headers()["content-disposition"], "attachment");
    assert_eq!(to_bytes(result.into_body(), 100).await.unwrap(), "modified");
    let rename = json!({"action":"rename","path":path,"name":"b.txt"});
    expect_status(&app, "POST", base, rename, &admin, 200).await;
    let trash = json!({"action":"trash","path":"config","confirm":"config"});
    expect_status(&app, "POST", base, trash, &admin, 200).await;
    let root = dir.path().join("servers/ilha");
    let archived = fs::read_dir(&root)
        .unwrap()
        .flatten()
        .find(|e| e.file_name().to_string_lossy().starts_with(".trash-"))
        .unwrap();
    assert_eq!(
        fs::read(archived.path().join("config/b.txt")).unwrap(),
        b"modified"
    );
    let worlds = "/servers/ilha/worlds";
    let create = json!({"action":"create","name":"Novo"});
    expect_status(&app, "POST", worlds, create, &admin, 200).await;
    assert_eq!(get_json(&app, worlds, &admin).await["active"], "Novo");
    assert_eq!(fs::read(root.join("world.txt")).unwrap(), b"Novo");
    assert!(!root.join("mc-data/Novo").exists());
    let protected = json!({"action":"mkdir","path":"Novo"});
    expect_status(&app, "POST", base, protected, &admin, 403).await;
}
