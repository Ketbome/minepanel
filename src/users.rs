use crate::{
    App,
    auth::hash_password,
    error::{ApiError, ApiResult},
};
use axum::{
    Json,
    extract::{Path, State},
    http::StatusCode,
};
use email_address::EmailAddress;
use serde::Deserialize;
use serde_json::{Value, json};
use sqlx::SqliteConnection;
use std::collections::{BTreeMap, BTreeSet};

pub const PERMISSIONS: [&str; 10] = [
    "manageUsers",
    "accessAllServers",
    "viewLogs",
    "useConsole",
    "viewGlobalFiles",
    "useGlobalFiles",
    "viewServerFiles",
    "useServerFiles",
    "changeServerVersion",
    "useApiTokens",
];

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct NewUser {
    username: String,
    email: Option<String>,
    password: String,
}

pub struct User {
    pub id: i64,
    pub username: String,
    email: Option<String>,
    role: String,
    active: bool,
    all_servers: bool,
    server_access: BTreeSet<String>,
    permissions: BTreeMap<String, bool>,
}

impl sqlx::FromRow<'_, sqlx::sqlite::SqliteRow> for User {
    fn from_row(row: &sqlx::sqlite::SqliteRow) -> Result<Self, sqlx::Error> {
        use sqlx::Row;
        Ok(Self {
            id: row.try_get("id")?,
            username: row.try_get("username")?,
            email: row.try_get("email")?,
            role: row.try_get("role")?,
            active: row.try_get("active")?,
            all_servers: row.try_get("all_servers")?,
            server_access: serde_json::from_str(row.try_get("server_access")?)
                .map_err(|err| sqlx::Error::Decode(Box::new(err)))?,
            permissions: serde_json::from_str(row.try_get("permissions")?)
                .map_err(|err| sqlx::Error::Decode(Box::new(err)))?,
        })
    }
}

impl User {
    pub fn admin(&self) -> bool {
        self.role == "ADMIN"
    }

    pub fn require_admin(&self) -> ApiResult<()> {
        if self.admin() {
            Ok(())
        } else {
            Err(ApiError::Forbidden)
        }
    }

    pub fn can_see(&self, id: &str) -> bool {
        self.admin() || self.all_servers || self.server_access.contains(id)
    }

    pub fn can(&self, right: &str) -> bool {
        self.admin()
            || if right == "accessAllServers" {
                self.all_servers
            } else {
                self.permissions.get(right) == Some(&true)
            }
    }

    pub fn require(&self, right: &str) -> ApiResult<()> {
        self.can(right).then_some(()).ok_or(ApiError::Forbidden)
    }

    fn access(&self) -> Value {
        let permissions: BTreeMap<_, _> = PERMISSIONS
            .iter()
            .map(|&name| (name, self.can(name)))
            .collect();
        json!({
            "serverAccess": self.server_access,
            "permissions": permissions
        })
    }

    pub fn session(&self) -> Value {
        json!({"userId":self.id, "username":self.username, "role":self.role, "access":self.access()})
    }

    fn profile(&self) -> Value {
        json!({
            "id": self.id, "username": self.username, "email": self.email, "role": self.role,
            "isActive": self.active, "access": self.access()
        })
    }
}

impl NewUser {
    pub async fn prepare(mut self, admin: bool) -> ApiResult<Self> {
        self.username = self.username.trim().to_owned();
        self.email = self.email.map(|s| s.trim().to_lowercase());
        if self.username.is_empty()
            || self.username.len() > 64
            || self.username.contains('@')
            || self.username.chars().any(char::is_control)
            || self.password.chars().count() < 15
            || self.password.len() > 1024
            || (admin && self.email.is_none())
            || self.email.as_ref().is_some_and(|s| {
                !EmailAddress::is_valid(s)
                    || !s
                        .rsplit_once('@')
                        .is_some_and(|(_, domain)| domain.contains('.'))
                    || s.contains(['<', '>'])
            })
        {
            return Err(ApiError::Invalid);
        }
        self.password = hash_password(self.password).await?;
        Ok(self)
    }

    pub async fn insert(self, conn: &mut SqliteConnection, admin: bool) -> ApiResult<User> {
        // The test for the first account and its creation must be one SQLite statement.
        sqlx::query_as(
            "INSERT INTO users(username, email, password_hash, role)
            SELECT ?, ?, ?, ? WHERE ? OR NOT EXISTS(SELECT 1 FROM users)
            RETURNING id, username, email, role, active, all_servers, server_access,permissions",
        )
        .bind(self.username)
        .bind(self.email)
        .bind(self.password)
        .bind(if admin { "ADMIN" } else { "USER" })
        .bind(!admin)
        .fetch_optional(conn)
        .await?
        .ok_or(ApiError::Conflict)
    }
}

pub async fn create(
    actor: User,
    State(app): State<App>,
    Json(data): Json<NewUser>,
) -> ApiResult<(StatusCode, Json<Value>)> {
    actor.require("manageUsers")?;
    app.password_limit.check()?;
    let data = data.prepare(false).await?;
    let mut conn = app.db.acquire().await?;
    let user = data.insert(&mut conn, false).await?;
    Ok((StatusCode::CREATED, Json(user.profile())))
}

pub async fn list(actor: User, State(app): State<App>) -> ApiResult<Json<Vec<Value>>> {
    actor.require("manageUsers")?;
    let users = sqlx::query_as::<_, User>(
        "SELECT id, username, email, role, active, all_servers, server_access,permissions FROM users ORDER BY id")
        .fetch_all(&app.db).await?;
    Ok(Json(users.iter().map(User::profile).collect()))
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct AccessPatch {
    is_active: Option<bool>,
    server_access: Option<BTreeSet<String>>,
    permissions: Option<BTreeMap<String, bool>>,
}

pub async fn update_access(
    actor: User,
    State(app): State<App>,
    Path(id): Path<i64>,
    Json(patch): Json<AccessPatch>,
) -> ApiResult<Json<Value>> {
    actor.require_admin()?;
    if id == actor.id {
        return Err(ApiError::Forbidden);
    }
    // Hold membership stable through the commit, including against concurrent archival.
    let servers = app.servers.read().await;
    let ids = if let Some(ids) = patch.server_access {
        if ids.iter().any(|id| !servers.contains_key(id)) {
            return Err(ApiError::Invalid);
        }
        Some(serde_json::to_string(&ids).map_err(|_| ApiError::Internal)?)
    } else {
        None
    };
    let mut flags = patch.permissions.unwrap_or_default();
    let all = flags.remove("accessAllServers");
    if flags.keys().any(|k| !PERMISSIONS.contains(&k.as_str())) {
        return Err(ApiError::Invalid);
    }
    let mut tx = app.db.begin().await?;
    let user = sqlx::query_as::<_,User>("UPDATE users SET active=COALESCE(?,active),
        all_servers=COALESCE(?,all_servers), server_access=COALESCE(?,server_access), permissions=json_patch(permissions,?)
        WHERE id=? AND role='USER' RETURNING id, username, email, role, active, all_servers, server_access,permissions")
        .bind(patch.is_active).bind(all)
        .bind(ids).bind(json!(flags).to_string()).bind(id).fetch_optional(&mut *tx).await?.ok_or(ApiError::NotFound)?;
    if !user.active {
        sqlx::query("DELETE FROM sessions WHERE user_id=?")
            .bind(id)
            .execute(&mut *tx)
            .await?;
    }
    tx.commit().await?;
    Ok(Json(user.profile()))
}
