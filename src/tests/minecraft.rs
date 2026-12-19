use super::storage::put;
use super::*;
use crate::error::{ApiError, ApiResult};
use serde_json::Value;
use sha2::{Digest, Sha512};
use std::{
    io::{Cursor, Write},
    time::Duration,
};
use zip::{ZipWriter, write::SimpleFileOptions};

struct Loader {
    name: &'static str,
    dependency: &'static str,
    version: &'static str,
}
const FABRIC: Loader = Loader {
    name: "FABRIC",
    dependency: "fabric-loader",
    version: "0.18.4",
};
const FORGE: Loader = Loader {
    name: "FORGE",
    dependency: "forge",
    version: "54.1.22",
};
const NEOFORGE: Loader = Loader {
    name: "NEOFORGE",
    dependency: "neoforge",
    version: "21.4.161",
};

fn manifest(loader: &Loader) -> Value {
    let files = if loader.name == "FABRIC" {
        json!([{
            "path":"mods/lithium-fabric-0.15.3+mc1.21.4.jar",
            "downloads":["https://cdn.modrinth.com/data/gvQqBUqZ/versions/u8pHPXJl/lithium-fabric-0.15.3%2Bmc1.21.4.jar"],
            "hashes":{"sha1":"b7100505d1178b0f9a1dac4a24472ad1293b890c","sha512":"b8b541c0e968571c8972872b342e34b92573bc9210d455dc1349589f30a67a90d930dbfd99b176ab9b110350ceb53e11118378dc13a35e83a9090826627bdac0"},
            "fileSize":797555,"env":{"client":"optional","server":"required"}
        },{
            "path":"mods/fabric-api-0.119.4+1.21.4.jar",
            "downloads":["https://cdn.modrinth.com/data/P7dR8mSH/versions/p96k10UR/fabric-api-0.119.4%2B1.21.4.jar"],
            "hashes":{"sha1":"1c7871b6af04edc8b8f0dbad12606d67f6118a11","sha512":"16b679f6a42549ca3b6bc147de710b2c8ba2d5e4661ed88df22782c05a4a5f6c1163d7b13867687ed91acde0fdfe5a5037d05662431c946865b58396284e7ee7"},
            "fileSize":2149128,"env":{"client":"optional","server":"required"}
        }])
    } else {
        json!([{
            "path":"mods/collective-1.21.4-8.3.jar",
            "downloads":["https://cdn.modrinth.com/data/e0M1UDsY/versions/I5jY2gQ2/collective-1.21.4-8.3.jar"],
            "hashes":{"sha1":"ad74bd823d10b777c0c5ef247667bcd5270a789c","sha512":"95c18b55a631bfdcbc501c17238f36c1f284d90a866f498dbf2b77ce7b9dcb0260cba0143a16dcbf254660710ea8fdbd8948cac94139e660bf25581b49fa2337"},
            "fileSize":940082,"env":{"client":"optional","server":"required"}
        },{
            "path":"mods/treeharvester-1.21.4-9.1.jar",
            "downloads":["https://cdn.modrinth.com/data/abooMhox/versions/ilGj0jiA/treeharvester-1.21.4-9.1.jar"],
            "hashes":{"sha1":"3d69b8cc3fd2061ef2d40592a5ce808c153a83f2","sha512":"aeaa9c1ddb93f1cf240f5b1dfe8fc937806589f1d8b95d5193b81b7e2f7e4dcd0ae509e4cfbea75ae8f6b2b4edf43c286b3523acd8d0af3b009af4b45588cdd0"},
            "fileSize":119124,"env":{"client":"optional","server":"required"}
        }])
    };
    json!({
        "formatVersion":1,"game":"minecraft","name":format!("MinePanel {}",loader.name),"versionId":"1",
        "dependencies":{"minecraft":"1.21.4",(loader.dependency):loader.version},
        "files":files
    })
}

fn fixture(loader: &Loader) -> Vec<u8> {
    let mut zip = ZipWriter::new(Cursor::new(Vec::new()));
    zip.start_file("modrinth.index.json", SimpleFileOptions::default())
        .unwrap();
    zip.write_all(manifest(loader).to_string().as_bytes())
        .unwrap();
    zip.finish().unwrap().into_inner()
}

async fn check_ready(server: &servers::Server, loader: &Loader) -> ApiResult<()> {
    let mut previous = String::new();
    let mut loader_ready = false;
    let mut done = false;
    let mut lithium = false;
    let mut collective = false;
    let mut tree = false;
    let mut fabric_api = false;
    // Cold Forge installs rewrite thousands of ZIP entries on a Windows bind mount.
    let start = tokio::time::Instant::now();
    let mut report_at = Duration::from_secs(60);
    while start.elapsed() < Duration::from_secs(60 * 60) {
        if start.elapsed() >= report_at {
            eprintln!(
                "{}: waiting for readiness ({}s)",
                loader.name,
                start.elapsed().as_secs()
            );
            report_at += Duration::from_secs(60);
        }
        tokio::time::sleep(Duration::from_secs(3)).await;
        let inventory = docker::inventory().await?;
        let status = docker::status(&inventory, server)?;
        let logs = docker::owned(&inventory, server)?
            .ok_or(ApiError::Unavailable)?
            .logs()
            .await?;
        if let Some(last) = logs.lines().last()
            && previous != last
        {
            eprintln!("{} {last}", status["health"]);
            previous = last.to_owned();
        }
        if status["state"] != "running" {
            eprintln!("{logs}");
            return Err(ApiError::Operation);
        }
        done |= logs.contains("Done (");
        for line in logs.lines() {
            let lower = line.to_ascii_lowercase();
            if !loader_ready
                && line.contains(loader.version)
                && lower.contains(&loader.name.to_ascii_lowercase())
                && (lower.contains("mod loading")
                    || lower.contains("with fabric loader")
                    || lower.contains("modlauncher running")
                    || lower.contains("minecraftforge v"))
            {
                eprintln!("Loader: {line}");
                loader_ready = true;
            }
            lithium |= lower.contains("lithium 0.15.3");
            fabric_api |= lower.contains("fabric-api 0.119.4");
            tree |= lower.contains("treeharvester 9.1");
            collective |=
                lower.contains("collective 8.3") || lower.contains("collective version 8.3");
        }
        if status["health"] == "healthy" && done {
            let output = docker::command(server, "list").await?;
            if loader.name != "FABRIC" {
                let packs = docker::command(server, "datapack list enabled").await?;
                eprintln!("Datapacks: {packs}");
                tree |= packs.contains("mod:treeharvester")
                    || server
                        .data_dir()
                        .join("config/treeharvester.json5")
                        .is_file();
                collective |= packs.contains("mod:collective");
            }
            eprintln!(
                "Done, healthy, {} {}={loader_ready}, Tree Harvester={tree}, Collective={collective}, RCON={output}",
                loader.name, loader.version
            );
            if loader_ready
                && tree
                && collective
                && (loader.name != "FABRIC" || (lithium && fabric_api))
                && output.contains("players online")
            {
                eprintln!("{} ready in {}s", loader.name, start.elapsed().as_secs());
                return Ok(());
            }
            eprintln!("{logs}");
            return Err(ApiError::Operation);
        }
    }
    Err(ApiError::Timeout)
}

async fn check_catalog(app: &Router, auth: &str) {
    let install = json!({"kind":"mod","version":"ilGj0jiA"});
    for expected in [2, 0] {
        let res = send(
            app,
            "POST",
            "/servers/mc-test/modrinth",
            install.clone(),
            auth,
        )
        .await;
        let status = res.status();
        let result = body(res).await;
        eprintln!("Tree Harvester: {result}");
        assert_eq!(status, 200);
        assert_eq!(result["installed"].as_array().unwrap().len(), expected);
        assert_eq!(result["reused"].as_array().unwrap().len(), 2 - expected);
    }
}

async fn measure_players(server: &servers::Server) -> ApiResult<()> {
    let mut command = tokio::process::Command::new("node");
    command
        .args([
            "bench/players/run.mjs",
            &server.name(),
            &server.spec.port,
            &server.spec.server_type,
        ])
        .env_remove("DOCKER_CONTEXT")
        .env_remove("DOCKER_HOST")
        .kill_on_drop(true);
    #[cfg(windows)]
    command.creation_flags(0x08000000);
    let status = tokio::time::timeout(Duration::from_secs(360), command.status())
        .await
        .map_err(|_| ApiError::Timeout)??;
    if !status.success() {
        return Err(ApiError::Operation);
    }
    Ok(())
}

async fn run_server(
    app: &Router,
    db: &SqlitePool,
    auth: &mut String,
    server: &servers::Server,
    loader: &Loader,
    players: bool,
) -> ApiResult<()> {
    let result: ApiResult<()> = async {
        if players {
            docker::start_player_benchmark(server).await?;
        } else {
            let response = send(
                app,
                "POST",
                "/servers/mc-test/start",
                json!({"acceptEula":true}),
                auth,
            )
            .await;
            if response.status() != 200 {
                eprintln!("{}", body(response).await);
                return Err(ApiError::Operation);
            }
        }
        check_ready(server, loader).await?;
        if players {
            measure_players(server).await?;
        } else {
            let c = docker::container(server).await?;
            docker::monitor::collect(db, server, &c).await?;
            tokio::time::sleep(Duration::from_secs(2)).await;
            docker::monitor::collect(db, server, &c).await?;
            let stats = c.resources(server).await?;
            eprintln!("Metrics: {}", stats["sample"]);
            for metric in ["tps", "mspt", "cpu", "memory"] {
                if !stats["sample"][metric].is_number() {
                    return Err(ApiError::Operation);
                }
            }
        }
        Ok(())
    }
    .await;
    // A cold install can outlast the access token. Follow the browser's 401 retry.
    let path = "/servers/mc-test/stop";
    let mut stop = send(app, "POST", path, json!({}), auth).await;
    if stop.status() == StatusCode::UNAUTHORIZED {
        let refresh = send(app, "POST", "/auth/refresh", json!({}), auth).await;
        if refresh.status() == StatusCode::OK {
            eprintln!("Renewing session to stop {}", loader.name);
            *auth = cookies(&refresh);
            stop = send(app, "POST", path, json!({}), auth).await;
        }
    }
    // Never remove mounted files under a live JVM, even on an HTTP test failure.
    if !stop.status().is_success() {
        eprintln!(
            "Stop returned {}. Cleaning up the test server.",
            stop.status()
        );
        let _ = docker::control(server, docker::Action::Stop).await;
    }

    result?;
    if stop.status() != 200 || !fs::metadata(server.data_dir().join("world/level.dat"))?.is_file() {
        return Err(ApiError::Operation);
    }
    Ok(())
}

// The three optional tests share a Docker engine and a limited JVM memory budget.
static BOOT: tokio::sync::Mutex<()> = tokio::sync::Mutex::const_new(());

async fn boot(loader: &Loader) {
    if std::env::var("MINEPANEL_TEST_EULA").as_deref() != Ok("TRUE") {
        eprintln!("Skipped real server. Read https://www.minecraft.net/eula before opting in.");
        return;
    }
    let _guard = BOOT.lock().await;
    let dir = tempfile::tempdir_in("target").unwrap();
    let port = std::net::TcpListener::bind("127.0.0.1:0")
        .unwrap()
        .local_addr()
        .unwrap()
        .port();
    let root = dir.path().join("servers");
    let db = db::open(&dir.path().join("test.sqlite")).await.unwrap();
    let state = app_state(root, db).await.unwrap();
    let app = router(state.clone());
    let mut auth = setup(&app).await;
    let mut config = spec("mc-test", &port.to_string(), "JAVA");
    config["memoryMb"] = json!(2048);
    expect_status(&app, "POST", "/servers", config, &auth, 201).await;
    let lib = "/servers/mc-test/modpacks";
    let response = put(&app, lib, fixture(loader), &auth).await;
    assert_eq!(response.status(), 200);
    let pack = body(response).await;
    assert_eq!(pack["loader"], loader.name);
    assert_eq!(pack["minecraft"], "1.21.4");
    expect_status(
        &app,
        "POST",
        lib,
        json!({"id":pack["id"],"action":"activate"}),
        &auth,
        200,
    )
    .await;
    let server = state.servers.read().await["mc-test"].clone();
    assert_eq!(server.spec.server_type, loader.name);
    if loader.name == "FABRIC" {
        check_catalog(&app, &auth).await;
    }
    eprintln!(
        "{} {}: {} on 127.0.0.1:{port}",
        loader.name,
        loader.version,
        server.name()
    );
    let native = docker::native_libraries(&server);
    let players = native && std::env::var("MINEPANEL_TEST_PLAYERS").as_deref() == Ok("TRUE");
    let mut result = run_server(&app, &state.db, &mut auth, &server, loader, players).await;
    if native && !players && result.is_ok() {
        // Recreate the container without discarding the profile or its named volume.
        if let Err(err) = docker::retire(&server).await {
            result = Err(err);
        } else {
            eprintln!(
                "{} recreating container with existing libraries",
                loader.name
            );
            result = run_server(&app, &state.db, &mut auth, &server, loader, false).await;
        }
    }
    let retired = docker::retire(&server).await;
    state.db.close().await;
    if let Err(error) = retired {
        let path = dir.keep();
        panic!(
            "Failed to retire {} ({error:?}). Preserved {path:?}",
            server.name()
        );
    }
    if native {
        docker::remove_test_volume(&server).await.unwrap();
    }
    result.unwrap();
    let data = server.data_dir();
    let level = fs::metadata(data.join("world/level.dat")).unwrap();
    assert!(level.len() > 0);
    for file in manifest(loader)["files"].as_array().unwrap() {
        let bytes = fs::read(data.join(file["path"].as_str().unwrap())).unwrap();
        assert_eq!(hex::encode(Sha512::digest(bytes)), file["hashes"]["sha512"]);
    }
    if docker::native_libraries(&server) {
        assert!(
            fs::read_dir(data.join("libraries"))
                .unwrap()
                .next()
                .is_none()
        );
    }
    assert!(!server.dir.join("mc-data").exists());
    eprintln!(
        "{}: saved level.dat ({} bytes), verified JARs, retired container",
        loader.name,
        level.len()
    );
    dir.close().unwrap();
}

#[tokio::test]
#[ignore = "Real Minecraft. Requires MINEPANEL_TEST_EULA and local Docker."]
async fn minecraft_modpack_boot_fabric() {
    boot(&FABRIC).await
}

#[tokio::test]
#[ignore = "Real Minecraft. Requires MINEPANEL_TEST_EULA and local Docker."]
async fn minecraft_modpack_boot_forge() {
    boot(&FORGE).await
}

#[tokio::test]
#[ignore = "Real Minecraft. Requires MINEPANEL_TEST_EULA and local Docker."]
async fn minecraft_modpack_boot_neoforge() {
    boot(&NEOFORGE).await
}
