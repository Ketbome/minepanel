use super::*;
use chacha20poly1305::{
    KeyInit, XChaCha20Poly1305,
    aead::{Aead, Payload},
};
use totp_rs::{Algorithm as Hash, TOTP};

fn authenticator(id: i64, secret: Vec<u8>) -> ApiResult<TOTP> {
    TOTP::new(
        Hash::SHA1,
        6,
        0,
        30,
        secret,
        Some("MinePanel".into()),
        format!("Conta {id}"),
    )
    .map_err(|_| ApiError::Internal)
}

fn matching_step(app: &App, id: i64, sealed: &[u8], code: &str) -> ApiResult<i64> {
    let (nonce, ciphertext) = sealed.split_first_chunk::<24>().ok_or(ApiError::Internal)?;
    let secret = XChaCha20Poly1305::new((&app.totp_key).into())
        .decrypt(
            nonce.into(),
            Payload {
                msg: ciphertext,
                aad: &id.to_le_bytes(),
            },
        )
        .map_err(|_| ApiError::Internal)?;
    let otp = authenticator(id, secret)?;
    let now = get_current_timestamp() / 30;
    [now, now - 1, now + 1]
        .into_iter()
        .find(|step| otp.check(code, step * 30))
        .map(|step| step as i64)
        .ok_or(ApiError::Verification)
}

const DISABLE: &str = "UPDATE users SET totp_secret=NULL,totp_last=NULL,recovery_hash=NULL,totp_pending=NULL,pending_until=NULL WHERE id=?";

// Recheck the password hash after Argon2, then consume the factor in the session transaction.
pub(super) async fn verify(
    app: &App,
    tx: &mut Transaction<'_, Sqlite>,
    id: i64,
    hash: &str,
    code: &str,
) -> ApiResult<()> {
    let secret: Option<Vec<u8>> = sqlx::query_scalar(
        "SELECT totp_secret FROM users WHERE id=? AND password_hash=? AND active=1",
    )
    .bind(id)
    .bind(hash)
    .fetch_optional(&mut **tx)
    .await?
    .ok_or(ApiError::Unauthorized)?;
    let Some(secret) = secret else { return Ok(()) };
    if code.is_empty() {
        return Err(ApiError::SecondFactor);
    }
    if code.len() == 32 {
        let valid: bool =
            sqlx::query_scalar("SELECT EXISTS(SELECT 1 FROM users WHERE id=? AND recovery_hash=?)")
                .bind(id)
                .bind(refresh_hash(code))
                .fetch_one(&mut **tx)
                .await?;
        if !valid {
            return Err(ApiError::Verification);
        }
        sqlx::query(DISABLE).bind(id).execute(&mut **tx).await?;
        sqlx::query("DELETE FROM sessions WHERE user_id=?")
            .bind(id)
            .execute(&mut **tx)
            .await?;
        return Ok(());
    }
    let step = matching_step(app, id, &secret, code)?;
    let result = sqlx::query(
        "UPDATE users SET totp_last=? WHERE id=? AND (totp_last IS NULL OR totp_last<?)",
    )
    .bind(step)
    .bind(id)
    .bind(step)
    .execute(&mut **tx)
    .await?;
    if result.rows_affected() != 1 {
        return Err(ApiError::Verification);
    }
    Ok(())
}

pub async fn status(user: User, State(app): State<App>) -> ApiResult<Json<Value>> {
    let enabled: bool = sqlx::query_scalar("SELECT totp_secret IS NOT NULL FROM users WHERE id=?")
        .bind(user.id)
        .fetch_one(&app.db)
        .await?;
    Ok(Json(json!({"enabled":enabled})))
}

pub async fn enroll(user: User, State(app): State<App>) -> ApiResult<Json<Value>> {
    let id = user.id;
    let mut nonce = [0; 24];
    let mut secret = vec![0; 20];
    OsRng.fill_bytes(&mut nonce);
    OsRng.fill_bytes(&mut secret);
    let mut sealed = nonce.to_vec();
    sealed.extend(
        XChaCha20Poly1305::new((&app.totp_key).into())
            .encrypt(
                (&nonce).into(),
                Payload {
                    msg: &secret,
                    aad: &id.to_le_bytes(),
                },
            )
            .map_err(|_| ApiError::Internal)?,
    );
    let otp = authenticator(id, secret)?;
    let qr = tokio::task::spawn_blocking(move || {
        let image = otp.get_qr_base64().map_err(|_| ApiError::Internal)?;
        Ok::<_, ApiError>(json!({"qr":image,"secret":otp.get_secret_base32()}))
    })
    .await
    .map_err(|_| ApiError::Internal)??;
    let result=sqlx::query("UPDATE users SET totp_pending=?, pending_until=unixepoch()+600 WHERE id=? AND totp_secret IS NULL")
        .bind(sealed).bind(id).execute(&app.db).await?;
    if result.rows_affected() != 1 {
        return Err(ApiError::Conflict);
    }
    Ok(Json(qr))
}

#[derive(Deserialize)]
#[serde(rename_all = "lowercase")]
enum Action {
    Enable,
    Disable,
    Password,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Change {
    action: Action,
    password: String,
    #[serde(default)]
    code: String,
    new_password: Option<String>,
}

pub async fn change(
    user: User,
    State(app): State<App>,
    headers: HeaderMap,
    Json(data): Json<Change>,
) -> ApiResult<Json<Value>> {
    app.password_limit.check()?;
    let id = user.id;
    let jti = claims(&app, &headers)?.jti;
    let code = data.code.trim();
    if code.len() > 6 || data.password.len() > 1024 {
        return Err(ApiError::Invalid);
    }
    let stored = sqlx::query_scalar("SELECT password_hash FROM users WHERE id=?")
        .bind(id)
        .fetch_one(&app.db)
        .await?;
    let hash = verify_password(stored, data.password)
        .await
        .map_err(|e| match e {
            ApiError::Unauthorized => ApiError::Verification,
            _ => e,
        })?;
    let new_hash = if matches!(data.action, Action::Password) {
        let password = data.new_password.ok_or(ApiError::Invalid)?;
        if password.chars().count() < 15 || password.len() > 1024 {
            return Err(ApiError::Invalid);
        }
        Some(hash_password(password).await?)
    } else {
        None
    };

    let mut tx = app.db.begin_with("BEGIN IMMEDIATE").await?;
    let valid:bool=sqlx::query_scalar("SELECT EXISTS(SELECT 1 FROM sessions WHERE user_id=? AND refresh_hash=? AND expires_at>unixepoch())")
        .bind(id).bind(&jti).fetch_one(&mut *tx).await?;
    if !valid {
        return Err(ApiError::Unauthorized);
    }
    verify(&app, &mut tx, id, &hash, code).await?;
    let mut result = json!({});
    match data.action {
        Action::Enable => {
            let pending:Vec<u8>=sqlx::query_scalar("SELECT totp_pending FROM users WHERE id=? AND totp_secret IS NULL AND pending_until>unixepoch()")
                .bind(id).fetch_optional(&mut *tx).await?.ok_or(ApiError::Verification)?;
            let step = matching_step(&app, id, &pending, code)?;
            let mut recovery = [0; 16];
            OsRng.fill_bytes(&mut recovery);
            let recovery = hex::encode(recovery);
            sqlx::query("UPDATE users SET totp_secret=totp_pending,totp_pending=NULL,pending_until=NULL,totp_last=?,recovery_hash=? WHERE id=?")
                .bind(step).bind(refresh_hash(&recovery)).bind(id).execute(&mut *tx).await?;
            result = json!({"recovery":recovery});
        }
        Action::Disable => {
            sqlx::query(DISABLE).bind(id).execute(&mut *tx).await?;
        }
        Action::Password => {
            sqlx::query(
                "UPDATE users SET password_hash=?,totp_pending=NULL,pending_until=NULL WHERE id=?",
            )
            .bind(new_hash)
            .bind(id)
            .execute(&mut *tx)
            .await?;
        }
    }
    sqlx::query("DELETE FROM sessions WHERE user_id=? AND refresh_hash<>?")
        .bind(id)
        .bind(jti)
        .execute(&mut *tx)
        .await?;
    tx.commit().await?;
    Ok(Json(result))
}
