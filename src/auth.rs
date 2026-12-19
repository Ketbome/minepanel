pub mod bootstrap;
pub mod totp;
use crate::{
    App,
    error::{ApiError, ApiResult},
    users::{NewUser, User},
};
use argon2::{Argon2, PasswordHash, PasswordHasher, PasswordVerifier, password_hash::SaltString};
use axum::{
    Json,
    extract::{FromRequestParts, State},
    http::{
        HeaderMap, HeaderValue, StatusCode,
        header::{COOKIE, SET_COOKIE},
        request::Parts,
    },
    response::{IntoResponse, Response},
};
use jsonwebtoken::{
    Algorithm, DecodingKey, EncodingKey, Header, Validation, decode, encode, get_current_timestamp,
};
use rand_core::{OsRng, RngCore};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use sqlx::{Sqlite, SqlitePool, Transaction};
use std::{
    sync::Mutex,
    time::{Duration, Instant},
};

fn access_name(app: &App) -> &'static str {
    if app.public_origin.is_some() {
        "__Host-mp_rust_access"
    } else {
        "mp_rust_access"
    }
}
fn refresh_name(app: &App) -> &'static str {
    if app.public_origin.is_some() {
        "__Host-mp_rust_refresh"
    } else {
        "mp_rust_refresh"
    }
}
const ACCESS_TTL: u64 = 900;
const SESSION_TTL: i64 = 8 * 3600;
const ISSUER: &str = "minepanel-rust";

// Shared per-operation budget, independent of forgeable forwarding headers.
pub struct Limit {
    window: Mutex<(Instant, u32)>,
    max: u32,
}
impl Limit {
    pub fn new(max: u32) -> Self {
        Self {
            window: Mutex::new((Instant::now(), 0)),
            max,
        }
    }
    pub fn check(&self) -> ApiResult<()> {
        let mut w = self.window.lock().map_err(|_| ApiError::Internal)?;
        if w.0.elapsed() >= Duration::from_secs(60) {
            *w = (Instant::now(), 0);
        }
        if w.1 >= self.max {
            return Err(ApiError::Limited);
        }
        w.1 += 1;
        Ok(())
    }
}

pub async fn hash_password(password: String) -> ApiResult<String> {
    tokio::task::spawn_blocking(move || {
        let salt = SaltString::generate(&mut OsRng);
        Argon2::default()
            .hash_password(password.as_bytes(), &salt)
            .map(|h| h.to_string())
            .map_err(|_| ApiError::Internal)
    })
    .await
    .map_err(|_| ApiError::Internal)?
}

#[derive(Deserialize, Serialize, Clone)]
struct Claims {
    sub: String,
    jti: String,
    exp: u64,
    iat: u64,
    iss: String,
    aud: String,
}

fn cookie<'a>(headers: &'a HeaderMap, name: &str) -> Option<&'a str> {
    headers
        .get_all(COOKIE)
        .iter()
        .filter_map(|v| v.to_str().ok())
        .flat_map(|s| s.split(';'))
        .filter_map(|s| s.trim().split_once('='))
        .find(|(key, _)| *key == name)
        .map(|(_, v)| v)
}

fn set_cookie(res: &mut Response, name: &str, value: &str, ttl: i64) -> ApiResult<()> {
    let secure = if name.starts_with("__Host-") {
        "; Secure"
    } else {
        ""
    };
    let value = format!("{name}={value}; Path=/; Max-Age={ttl}; HttpOnly; SameSite=Strict{secure}");
    res.headers_mut().append(
        SET_COOKIE,
        HeaderValue::from_str(&value).map_err(|_| ApiError::Internal)?,
    );
    Ok(())
}

fn claims(app: &App, headers: &HeaderMap) -> ApiResult<Claims> {
    let jwt = cookie(headers, access_name(app)).ok_or(ApiError::Unauthorized)?;
    let mut validation = Validation::new(Algorithm::HS256);
    validation.leeway = 0;
    validation.set_issuer(&[ISSUER]);
    validation.set_audience(&[ISSUER]);
    decode::<Claims>(jwt, &DecodingKey::from_secret(&app.key), &validation)
        .map(|data| data.claims)
        .map_err(|_| ApiError::Unauthorized)
}

impl FromRequestParts<App> for User {
    type Rejection = ApiError;
    async fn from_request_parts(parts: &mut Parts, app: &App) -> ApiResult<Self> {
        authenticated_user(app, &parts.headers).await
    }
}
pub(crate) async fn authenticated_user(app: &App, headers: &HeaderMap) -> ApiResult<User> {
    let claims = claims(app, headers)?;
    sqlx::query_as(
        "SELECT u.id,username,email,role,active,all_servers,server_access,permissions
            FROM sessions s JOIN users u ON s.user_id=u.id
            WHERE s.refresh_hash=? AND u.id=? AND u.active=1 AND s.expires_at>unixepoch()",
    )
    .bind(claims.jti)
    .bind(claims.sub)
    .fetch_optional(&app.db)
    .await?
    .ok_or(ApiError::Unauthorized)
}

fn refresh_hash(token: &str) -> String {
    hex::encode(Sha256::digest(token.as_bytes()))
}

async fn issue(
    app: &App,
    mut tx: Transaction<'_, Sqlite>,
    user_id: i64,
    deadline: Option<i64>,
) -> ApiResult<Response> {
    let mut bytes = [0u8; 32];
    OsRng.fill_bytes(&mut bytes);
    let refresh = hex::encode(bytes);
    let now = get_current_timestamp();
    let status = if deadline.is_some() {
        StatusCode::OK
    } else {
        StatusCode::CREATED
    };
    let deadline = deadline.unwrap_or(now as i64 + SESSION_TTL);
    let remaining = deadline - now as i64;
    if remaining <= 0 {
        return Err(ApiError::Unauthorized);
    }
    let ttl = ACCESS_TTL.min(remaining as u64);
    let claims = Claims {
        sub: user_id.to_string(),
        jti: refresh_hash(&refresh),
        iat: now,
        exp: now + ttl,
        iss: ISSUER.into(),
        aud: ISSUER.into(),
    };
    let access = encode(
        &Header::new(Algorithm::HS256),
        &claims,
        &EncodingKey::from_secret(&app.key),
    )
    .map_err(|_| ApiError::Internal)?;

    sqlx::query("DELETE FROM sessions WHERE expires_at<=unixepoch()")
        .execute(&mut *tx)
        .await?;
    let username: String = sqlx::query_scalar("SELECT username FROM users WHERE id=? AND active=1")
        .bind(user_id)
        .fetch_optional(&mut *tx)
        .await?
        .ok_or(ApiError::Unauthorized)?;
    sqlx::query("INSERT INTO sessions(refresh_hash,user_id,expires_at) VALUES(?,?,?)")
        .bind(&claims.jti)
        .bind(user_id)
        .bind(deadline)
        .execute(&mut *tx)
        .await?;
    let mut res = (status, Json(json!({"username":username,"expires_in":ttl}))).into_response();
    set_cookie(&mut res, access_name(app), &access, ttl as i64)?;
    set_cookie(&mut res, refresh_name(app), &refresh, remaining)?;
    tx.commit().await?;
    Ok(res)
}

async fn empty(db: &SqlitePool) -> ApiResult<bool> {
    Ok(sqlx::query_scalar("SELECT NOT EXISTS(SELECT 1 FROM users)")
        .fetch_one(db)
        .await?)
}

pub async fn status(State(app): State<App>) -> ApiResult<Json<Value>> {
    let required = empty(&app.db).await?;
    if required {
        app.setup.issue(false)?;
    }
    Ok(Json(json!({
        "requiresSetup":required, "passwordRecoveryEnabled":false,
        "sso":{"enabled":false,"providerName":"SSO","passwordLoginDisabled":false,"loginUrl":"/auth/oidc/login"}
    })))
}

#[derive(Deserialize)]
pub struct Bootstrap {
    #[serde(default, rename = "setupCode")]
    code: String,
    #[serde(flatten)]
    user: NewUser,
}

pub async fn setup(State(app): State<App>, Json(data): Json<Bootstrap>) -> ApiResult<Response> {
    if app.public_origin.is_some() {
        return Err(ApiError::Forbidden);
    }
    if !empty(&app.db).await? {
        return Err(ApiError::Conflict);
    }
    app.password_limit.check()?;
    app.setup.verify(&data.code)?;
    let prepared = data.user.prepare(true).await?;
    let mut tx = app.db.begin().await?;
    let user = prepared.insert(&mut tx, true).await?;
    app.setup.verify(&data.code)?;
    let response = issue(&app, tx, user.id, None).await?;
    app.setup.finish();
    Ok(response)
}

#[derive(Deserialize)]
pub struct Login {
    username: String,
    password: String,
    #[serde(default)]
    code: String,
}

async fn verify_password(stored: String, password: String) -> ApiResult<String> {
    tokio::task::spawn_blocking(move || {
        if stored.starts_with("$2") {
            return bcrypt::verify(password, &stored)
                .unwrap_or(false)
                .then_some(stored)
                .ok_or(ApiError::Unauthorized);
        }
        let valid = PasswordHash::new(&stored).is_ok_and(|hash| {
            Argon2::default()
                .verify_password(password.as_bytes(), &hash)
                .is_ok()
        });
        valid.then_some(stored).ok_or(ApiError::Unauthorized)
    })
    .await
    .map_err(|_| ApiError::Internal)?
}

pub async fn login(State(app): State<App>, Json(data): Json<Login>) -> ApiResult<Response> {
    app.password_limit.check()?;
    let name = data.username.trim();
    if name.is_empty() || name.len() > 254 || data.password.is_empty() || data.password.len() > 1024
    {
        return Err(ApiError::Invalid);
    }
    let row: Option<(i64, String)> = sqlx::query_as(
        "SELECT id,password_hash FROM users
        WHERE (username=? OR email=?) AND active=1",
    )
    .bind(name)
    .bind(name.to_lowercase())
    .fetch_optional(&app.db)
    .await?;
    let Some((id, stored)) = row else {
        // Keep the password work comparable even when the account is absent or disabled.
        hash_password(data.password).await?;
        return Err(ApiError::Unauthorized);
    };
    let hash = verify_password(stored, data.password).await?;
    let mut tx = app.db.begin_with("BEGIN IMMEDIATE").await?;
    totp::verify(&app, &mut tx, id, &hash, data.code.trim()).await?;
    issue(&app, tx, id, None).await
}

pub async fn me(user: User) -> Json<Value> {
    Json(user.session())
}

pub async fn refresh(State(app): State<App>, headers: HeaderMap) -> ApiResult<Response> {
    let token = cookie(&headers, refresh_name(&app)).ok_or(ApiError::Unauthorized)?;
    app.refresh_limit.check()?;
    let mut tx = app.db.begin().await?;
    // Consuming the old row and creating the next session are atomic, even across clients.
    let (id, deadline): (i64,i64) = sqlx::query_as(
        "DELETE FROM sessions WHERE refresh_hash=? AND expires_at>unixepoch() RETURNING user_id,expires_at",
    )
    .bind(refresh_hash(token))
    .fetch_optional(&mut *tx)
    .await?
    .ok_or(ApiError::Unauthorized)?;
    issue(&app, tx, id, Some(deadline)).await
}

pub async fn logout(State(app): State<App>, headers: HeaderMap) -> ApiResult<Response> {
    let refresh = cookie(&headers, refresh_name(&app)).map(refresh_hash);
    let access = claims(&app, &headers).ok().map(|c| c.jti);
    sqlx::query("DELETE FROM sessions WHERE refresh_hash IN (?,?)")
        .bind(refresh)
        .bind(access)
        .execute(&app.db)
        .await?;
    let mut res = (
        StatusCode::CREATED,
        Json(json!({"message":"Logged out successfully"})),
    )
        .into_response();
    set_cookie(&mut res, access_name(&app), "", 0)?;
    set_cookie(&mut res, refresh_name(&app), "", 0)?;
    Ok(res)
}
