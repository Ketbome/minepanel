use super::*;

const TASKS: &str = "/servers/ilha/schedules";
const BACKUPS: &str = "/servers/ilha/backups";

fn plan(kind: &str, minutes: i64) -> serde_json::Value {
    json!({"action":"save","kind":kind,"at":jsonwebtoken::get_current_timestamp()+3600,"minutes":minutes})
}

async fn tick(app: &App) {
    let mut jobs = tokio::task::JoinSet::new();
    schedules::tick(app, &mut jobs).await.unwrap();
    jobs.join_all().await;
}

#[tokio::test]
async fn schedule_isolation_persistence_and_recovery() {
    let (dir, db, app) = test_app().await;
    let admin = setup(&app).await;
    let (_, guest) = create_guest(&app, &admin).await;
    for path in [TASKS, BACKUPS] {
        expect_status(&app, "GET", path, json!({}), "", 401).await;
        expect_status(&app, "GET", path, json!({}), &guest, 403).await;
        expect_status(&app, "POST", path, plan("backup", 60), &guest, 403).await;
    }
    for invalid in [plan("shell", 60), plan("backup", -1), plan("stop", 600000)] {
        expect_status(&app, "POST", TASKS, invalid, &admin, 400).await;
    }
    let mut backup = plan("backup", 60);
    backup["stopForBackup"] = json!(true);
    backup["keep"] = json!(3);
    expect_status(&app, "POST", TASKS, backup, &admin, 200).await;
    let state = app_state(dir.path().join("servers"), db.clone())
        .await
        .unwrap();
    let app = router(state.clone());
    let list = get_json(&app, TASKS, &admin).await;
    assert_eq!(list[0]["keep"], 3);
    assert_eq!(list[0]["stopForBackup"], true);
    let id = &list[0]["id"];
    let pause = json!({"action":"toggle","id":id,"enabled":false});
    expect_status(
        &app,
        "POST",
        "/servers/vila/schedules",
        pause.clone(),
        &admin,
        404,
    )
    .await;
    expect_status(&app, "POST", TASKS, pause, &admin, 200).await;
    assert_eq!(get_json(&app, TASKS, &admin).await[0]["enabled"], false);
    let resume = json!({"action":"toggle","id":id,"enabled":true});
    expect_status(&app, "POST", TASKS, resume, &admin, 200).await;
    let mut edit = plan("restart", 0);
    edit["id"] = id.clone();
    expect_status(&app, "POST", TASKS, edit, &admin, 200).await;
    sqlx::query("UPDATE schedules SET next_at=unixepoch()-120")
        .execute(&db)
        .await
        .unwrap();
    tick(&state).await;
    let done = get_json(&app, TASKS, &admin).await;
    assert_eq!(done[0]["kind"], "restart");
    assert_eq!(done[0]["result"], "skipped");
    assert_eq!(done[0]["enabled"], false);
    sqlx::query("UPDATE schedules SET running=1,enabled=1")
        .execute(&db)
        .await
        .unwrap();
    schedules::recover(&db).await.unwrap();
    let interrupted = get_json(&app, TASKS, &admin).await;
    assert_eq!(interrupted[0]["result"], "error");
    assert_eq!(interrupted[0]["enabled"], false);
    let delete = json!({"action":"delete","id":id});
    expect_status(&app, "POST", TASKS, delete, &admin, 200).await;
    assert_eq!(get_json(&app, TASKS, &admin).await, json!([]));
}

#[tokio::test]
#[ignore = "Checks Docker before a scheduled backup and restore"]
async fn automatic_backup_runs_once_and_restores_through_http() {
    let (dir, db, app) = test_app().await;
    let admin = setup(&app).await;
    let root = dir.path().join("servers");
    let state = app_state(root.clone(), db.clone()).await.unwrap();
    let app = router(state.clone());
    let world = root.join("ilha/mc-data/world");
    fs::create_dir_all(&world).unwrap();
    fs::write(world.join("level.dat"), b"saved").unwrap();
    expect_status(&app, "POST", TASKS, plan("backup", 60), &admin, 200).await;
    sqlx::query("UPDATE schedules SET next_at=unixepoch()-8000")
        .execute(&db)
        .await
        .unwrap();
    let lock = servers::Operation::acquire(&state, "ilha").await.unwrap();
    tick(&state).await;
    assert!(get_json(&app, TASKS, &admin).await[0]["lastAt"].is_null());
    drop(lock);
    tokio::join!(tick(&state), tick(&state));
    let tasks = get_json(&app, TASKS, &admin).await;
    assert_eq!(tasks[0]["result"], "ok");
    assert!(tasks[0]["at"].as_u64().unwrap() > jsonwebtoken::get_current_timestamp());
    let list = get_json(&app, BACKUPS, &admin).await;
    assert_eq!(list.as_array().unwrap().len(), 1);
    let item = &list[0];
    assert_eq!(item["taskId"], tasks[0]["id"]);
    let restore = json!({"action":"restore","id":item["id"],"name":"Copia","select":true});
    expect_status(
        &app,
        "POST",
        "/servers/vila/backups",
        restore.clone(),
        &admin,
        404,
    )
    .await;
    expect_status(&app, "POST", BACKUPS, restore, &admin, 200).await;
    assert_eq!(
        fs::read(root.join("ilha/mc-data/Copia/level.dat")).unwrap(),
        b"saved"
    );
    let archive = json!({"confirm":"ilha"});
    expect_status(&app, "POST", "/servers/ilha/archive", archive, &admin, 200).await;
    let count: i64 = sqlx::query_scalar("SELECT count(*) FROM schedules")
        .fetch_one(&db)
        .await
        .unwrap();
    assert_eq!(count, 0);
}
