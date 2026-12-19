use super::*;

#[tokio::test]
async fn local_setup_and_headers() {
    let (dir, _, app) = test_app().await;
    let code = fs::read_to_string(dir.path().join("setup-code.txt")).unwrap();
    assert_eq!(code.len(), 32);
    let page = send(&app, "GET", "/", json!({}), "").await;
    assert_eq!(page.headers()["referrer-policy"], "no-referrer");
    assert_eq!(page.headers()["cross-origin-opener-policy"], "same-origin");
    assert!(page.headers().contains_key("permissions-policy"));
    assert!(
        page.headers()["content-security-policy"]
            .to_str()
            .unwrap()
            .contains("frame-ancestors 'none'")
    );
    let status = send(&app, "GET", "/auth/setup-status", json!({}), "").await;
    assert_eq!(
        status.headers()["cross-origin-resource-policy"],
        "same-origin"
    );
    assert_eq!(status.headers()["x-frame-options"], "DENY");
    assert_eq!(status.headers()["cache-control"], "no-store");
    assert!(!body(status).await.to_string().contains(&code));
    let mut data = admin_data();
    data.as_object_mut().unwrap().remove("setupCode");
    expect_status(&app, "POST", "/auth/setup-admin", data.clone(), "", 403).await;
    data["setupCode"] = json!("invalid");
    expect_status(&app, "POST", "/auth/setup-admin", data, "", 403).await;
    for (host, path, expected) in [
        ("localhost:8092", "/", 307),
        ("127.0.0.1:8092", "/auth/me", 403),
        ("minepanel-8093.localhost:8092", "/", 403),
    ] {
        let req = Request::get(path)
            .header("host", host)
            .body(Body::empty())
            .unwrap();
        let res = app.clone().oneshot(req).await.unwrap();
        assert_eq!(res.status(), expected);
        if expected == 307 {
            assert_eq!(
                res.headers()["location"],
                "http://minepanel-8092.localhost:8092/"
            )
        }
    }
}

#[tokio::test]
async fn totp_persistence_replay_and_recovery() {
    use totp_rs::{Algorithm, Secret, TOTP};
    let (dir, db, app) = test_app().await;
    let auth = setup(&app).await;
    let draft = body(send(&app, "POST", "/auth/security/enroll", json!({}), &auth).await).await;
    assert!(draft["qr"].as_str().unwrap().starts_with("iVBOR"));
    let secret = Secret::Encoded(draft["secret"].as_str().unwrap().into())
        .to_bytes()
        .unwrap();
    let sealed: Vec<u8> = sqlx::query_scalar("SELECT totp_pending FROM users")
        .fetch_one(&db)
        .await
        .unwrap();
    assert!(!sealed.windows(secret.len()).any(|s| s == secret));
    let otp = TOTP::new(Algorithm::SHA1, 6, 0, 30, secret, None, "test".into()).unwrap();
    let now = jsonwebtoken::get_current_timestamp();
    let password = admin_data()["password"].clone();
    let enable = json!({"action":"enable","password":password,"code":otp.generate(now)});
    let result = send(&app, "POST", "/auth/security", enable, &auth).await;
    assert_eq!(result.status(), 200);
    let recovery = body(result).await["recovery"].clone();
    assert_eq!(recovery.as_str().unwrap().len(), 32);
    let app = api(dir.path().join("servers"), db.clone()).await.unwrap();
    assert_eq!(
        get_json(&app, "/auth/security", &auth).await["enabled"],
        true
    );
    let mut login = json!({"username":"admin","password":password});
    expect_status(&app, "POST", "/auth/login", login.clone(), "", 428).await;
    login["code"] = json!(otp.generate(now));
    expect_status(&app, "POST", "/auth/login", login.clone(), "", 403).await;
    login["code"] = json!(otp.generate(now + 30));
    let (first, second) = tokio::join!(
        send(&app, "POST", "/auth/login", login.clone(), ""),
        send(&app, "POST", "/auth/login", login.clone(), "")
    );
    let mut statuses = [first.status().as_u16(), second.status().as_u16()];
    statuses.sort();
    assert_eq!(statuses, [201, 403]);
    login["code"] = recovery;
    let restored = cookies(&send(&app, "POST", "/auth/login", login, "").await);
    expect_status(&app, "GET", "/auth/me", json!({}), &auth, 401).await;
    assert_eq!(
        get_json(&app, "/auth/security", &restored).await["enabled"],
        false
    );
    let cleared: bool =
        sqlx::query_scalar("SELECT recovery_hash IS NULL AND totp_secret IS NULL FROM users")
            .fetch_one(&db)
            .await
            .unwrap();
    assert!(cleared);
}

#[tokio::test]
async fn password_change_requires_password_and_revokes_other_sessions() {
    let (_dir, _, app) = test_app().await;
    let auth = setup(&app).await;
    let other = cookies(&send(&app, "POST", "/auth/login", admin_data(), "").await);
    let mut change =
        json!({"action":"password","password":"wrong","newPassword":"new local password"});
    expect_status(&app, "POST", "/auth/security", change.clone(), &auth, 403).await;
    change["password"] = admin_data()["password"].clone();
    expect_status(&app, "POST", "/auth/security", change, &auth, 200).await;
    expect_status(&app, "GET", "/auth/me", json!({}), &other, 401).await;
    expect_status(&app, "GET", "/auth/me", json!({}), &auth, 200).await;
    expect_status(&app, "POST", "/auth/login", admin_data(), "", 401).await;
    expect_status(
        &app,
        "POST",
        "/auth/login",
        json!({"username":"admin","password":"new local password"}),
        "",
        201,
    )
    .await;
}
