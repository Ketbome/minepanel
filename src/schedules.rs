use crate::{
    App, docker,
    error::{ApiError, ApiResult},
    files::worlds::backups,
    servers::{self, Operation},
    users::User,
};
use axum::{
    Json,
    extract::{Path, State},
};
use serde::Deserialize;
use serde_json::{Value, json};
use sqlx::{Row, SqlitePool};
use std::time::Duration;
use tokio::{sync::oneshot, task::JoinSet};

fn now() -> i64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .unwrap_or_default()
        .as_secs() as i64
}

pub async fn list(
    user: User,
    State(app): State<App>,
    Path(id): Path<String>,
) -> ApiResult<Json<Vec<Value>>> {
    user.require_admin()?;
    let server = servers::get(&user, &app, &id).await?;
    let rows = sqlx::query(
        "SELECT id,kind,next_at,minutes,keep,stop_for_backup,enabled,running,last_at,result,message,
         name,cron,timezone,previously_enabled,payload
        FROM schedules WHERE server_id=? AND server_key=? ORDER BY enabled DESC,next_at,id",
    )
    .bind(id)
    .bind(&server.key)
    .fetch_all(&app.db)
    .await?;
    Ok(Json(rows.iter().map(|r|json!({
        "id":r.get::<i64,_>("id"),"kind":r.get::<String,_>("kind"),
        "name":r.get::<Option<String>,_>("name"),"cron":r.get::<Option<String>,_>("cron"),
        "timezone":r.get::<String,_>("timezone"),"previouslyEnabled":r.get::<Option<bool>,_>("previously_enabled"),
        "payload":r.get::<Option<String>,_>("payload"),
        "at":r.get::<i64,_>("next_at"),"minutes":r.get::<i64,_>("minutes"),
        "keep":r.get::<i64,_>("keep"),"stopForBackup":r.get::<bool,_>("stop_for_backup"),
        "enabled":r.get::<bool,_>("enabled"),"running":r.get::<bool,_>("running"),
        "lastAt":r.get::<Option<i64>,_>("last_at"),"result":r.get::<Option<String>,_>("result"),
        "message":r.get::<Option<String>,_>("message")
    })).collect()))
}

#[derive(Deserialize)]
#[serde(
    tag = "action",
    rename_all = "camelCase",
    rename_all_fields = "camelCase",
    deny_unknown_fields
)]
pub enum Change {
    Save {
        id: Option<i64>,
        kind: String,
        at: i64,
        minutes: i64,
        #[serde(default)]
        keep: i64,
        #[serde(default)]
        stop_for_backup: bool,
    },
    Toggle {
        id: i64,
        enabled: bool,
    },
    Delete {
        id: i64,
    },
}

pub async fn change(
    op: Operation,
    State(app): State<App>,
    Json(change): Json<Change>,
) -> ApiResult<Json<Value>> {
    let server = &op.server;
    let key = &server.key;
    let name = &server.spec.id;
    let timestamp = now();
    let changed = match change {
        Change::Save {
            id,
            kind,
            at,
            minutes,
            keep,
            stop_for_backup,
        } => {
            if !matches!(kind.as_str(), "backup" | "start" | "stop" | "restart")
                || !(timestamp..=253402300799).contains(&at)
                || !(0..=525600).contains(&minutes)
                || !(0..=100).contains(&keep)
                || (kind != "backup" && (keep != 0 || stop_for_backup))
            {
                return Err(ApiError::Invalid);
            }
            if let Some(id) = id {
                sqlx::query("UPDATE schedules SET kind=?, next_at=?, minutes=?, keep=?, stop_for_backup=?,enabled=1,
                    last_at=NULL,result=NULL,message=NULL WHERE id=? AND server_key=? AND server_id=? AND running=0 AND cron IS NULL AND kind NOT IN ('command','announce')")
                    .bind(kind).bind(at).bind(minutes).bind(keep).bind(stop_for_backup).bind(id).bind(key).bind(name)
                    .execute(&app.db).await?
            } else {
                sqlx::query("INSERT INTO schedules(kind,next_at,minutes,keep,stop_for_backup,server_key,server_id)
                    VALUES(?,?,?,?,?,?,?)")
                    .bind(kind).bind(at).bind(minutes).bind(keep).bind(stop_for_backup).bind(key).bind(name)
                    .execute(&app.db).await?
            }
        }
        Change::Toggle { id, enabled } => {
            let row=sqlx::query("SELECT next_at,minutes,cron,timezone FROM schedules WHERE id=? AND server_id=? AND server_key=? AND running=0")
                .bind(id).bind(name).bind(key).fetch_optional(&app.db).await?.ok_or(ApiError::TaskMissing)?;
            let at: i64 = row.get("next_at");
            let next = if enabled && at <= timestamp {
                if let Some(expr) = row.get::<Option<String>, _>("cron") {
                    cron_next(&expr, row.get("timezone"), timestamp).ok_or(ApiError::Invalid)?
                } else {
                    let minutes: i64 = row.get("minutes");
                    if minutes == 0 {
                        return Err(ApiError::TaskMissing);
                    }
                    timestamp + 60 * minutes
                }
            } else {
                at
            };
            sqlx::query("UPDATE schedules SET enabled=?, next_at=? WHERE id=? AND server_key=? AND server_id=? AND running=0")
                .bind(enabled).bind(next).bind(id).bind(key).bind(name).execute(&app.db).await?
        }
        Change::Delete { id } => {
            sqlx::query(
                "DELETE FROM schedules WHERE id=? AND server_key=? AND server_id=? AND running=0",
            )
            .bind(id)
            .bind(key)
            .bind(name)
            .execute(&app.db)
            .await?
        }
    };
    if changed.rows_affected() != 1 {
        return Err(ApiError::TaskMissing);
    }
    Ok(Json(json!({"ok":true})))
}

pub(crate) fn cron_next(expr: &str, zone: &str, after: i64) -> Option<i64> {
    use croner::parser::{CronParser, Seconds};
    if expr.len() > 256 {
        return None;
    }
    let tz = zone.parse::<chrono_tz::Tz>().ok()?;
    let now = chrono::DateTime::from_timestamp(after, 0)?.with_timezone(&tz);
    let cron = CronParser::builder()
        .seconds(Seconds::Optional)
        .build()
        .parse(expr.trim())
        .ok()?;
    Some(cron.find_next_occurrence(&now, false).ok()?.timestamp())
}

fn lines(text: &str) -> impl Iterator<Item = &str> {
    text.lines().map(str::trim).filter(|line| !line.is_empty())
}

pub(crate) fn valid_payload(kind: &str, text: Option<&str>) -> bool {
    let raw = text.unwrap_or_default();
    match kind {
        "restart" => true,
        "command" => docker::valid_command(raw, 1024),
        "announce" => {
            (1..=20).contains(&lines(raw).count())
                && lines(raw)
                    .all(|line| line.chars().count() <= 256 && !line.chars().any(char::is_control))
        }
        _ => false,
    }
}

fn announcement(raw: &str, index: usize) -> ApiResult<(String, usize)> {
    let messages: Vec<_> = lines(raw).collect();
    if messages.is_empty() {
        return Err(ApiError::Invalid);
    }
    let at = index % messages.len();
    let mut chars = messages[at].chars().peekable();
    let mut text = String::new();
    while let Some(c) = chars.next() {
        if c == '&'
            && chars
                .peek()
                .is_some_and(|v| "0123456789abcdefklmnor".contains(v.to_ascii_lowercase()))
        {
            text.push('§');
        } else {
            text.push(c)
        }
    }
    Ok((
        format!("tellraw @a {}", json!({"text":text})),
        (at + 1) % messages.len(),
    ))
}

struct Job {
    id: i64,
    kind: String,
    at: i64,
    minutes: i64,
    keep: usize,
    stop_for_backup: bool,
    cron: Option<String>,
    timezone: String,
    payload: Option<String>,
    index: usize,
}

impl Job {
    async fn run(&mut self, op: &Operation) -> ApiResult<()> {
        let action = match self.kind.as_str() {
            "command" | "announce" => {
                if op.server.spec.edition != servers::Edition::Java
                    || !valid_payload(&self.kind, self.payload.as_deref())
                {
                    return Err(ApiError::Invalid);
                }
                let payload = self.payload.as_deref().ok_or(ApiError::Invalid)?;
                let (line, next) = if self.kind == "announce" {
                    announcement(payload, self.index)?
                } else {
                    (payload.to_owned(), self.index)
                };
                docker::scheduled_command(&op.server, &line).await?;
                self.index = next;
                return Ok(());
            }
            "backup" => {
                return backups::scheduled(op, self.id, self.keep, self.stop_for_backup).await;
            }
            "start" => docker::Action::Start(false),
            "stop" => docker::Action::Stop,
            "restart" => docker::Action::Restart,
            _ => return Err(ApiError::Invalid),
        };
        docker::control(&op.server, action).await
    }

    async fn execute(mut self, op: Operation, db: SqlitePool) -> ApiResult<()> {
        // Never replay an old shutdown or maintenance window after a long outage.
        let (status, message) =
            if now() - self.at > 60 && (self.kind != "backup" || self.stop_for_backup) {
                ("skipped", "Horário perdido. Nenhuma ação no servidor.")
            } else {
                match self.run(&op).await {
                    Ok(()) => ("ok", "Concluída"),
                    Err(error) => ("error", error.details().1),
                }
            };
        let next = match self.cron.as_deref() {
            Some(expr) => cron_next(expr, &self.timezone, now().max(self.at)),
            None => next_time(self.at, self.minutes, now()),
        };
        sqlx::query("UPDATE schedules SET running=0,result=?,message=?,enabled=?,next_at=?,announcement_index=? WHERE id=? AND running=1")
            .bind(status).bind(message).bind(next.is_some()).bind(next.unwrap_or(self.at)).bind(self.index as i64).bind(self.id)
            .execute(&db).await?;
        Ok(())
    }
}

// Preserve cadence without a burst of catch-up jobs after downtime or a long ZIP operation.
fn next_time(at: i64, minutes: i64, finished: i64) -> Option<i64> {
    let step = minutes * 60;
    (step > 0).then(|| at + ((finished - at).max(0) / step + 1) * step)
}

pub(crate) async fn tick(app: &App, jobs: &mut JoinSet<()>) -> ApiResult<()> {
    let due=sqlx::query_as::<_,(i64,String,String)>(
        "SELECT id,server_id,server_key FROM schedules WHERE enabled=1 AND running=0 AND next_at<=? ORDER BY next_at,id")
        .bind(now()).fetch_all(&app.db).await?;
    for (id, name, key) in due {
        if jobs.len() >= 4 {
            break;
        }
        let op = match Operation::acquire(app, &name).await {
            Ok(op) if op.server.key == key => op,
            Err(ApiError::Busy) => continue,
            _ => {
                sqlx::query("UPDATE schedules SET enabled=0,result='error',message='Servidor indisponível' WHERE id=?")
                    .bind(id).execute(&app.db).await?;
                continue;
            }
        };
        let row = sqlx::query(
            "UPDATE schedules SET running=1,last_at=?,message=NULL,result=NULL
            WHERE id=? AND enabled=1 AND running=0 AND next_at<=?
            RETURNING kind,next_at,minutes,keep,stop_for_backup,cron,timezone,payload,announcement_index",
        )
        .bind(now())
        .bind(id)
        .bind(now())
        .fetch_optional(&app.db)
        .await?;
        let Some(row) = row else { continue };
        let job = Job {
            id,
            kind: row.get("kind"),
            at: row.get("next_at"),
            minutes: row.get("minutes"),
            keep: row.get::<i64, _>("keep") as usize,
            stop_for_backup: row.get("stop_for_backup"),
            cron: row.get("cron"),
            timezone: row.get("timezone"),
            payload: row.get("payload"),
            index: row.get::<i64, _>("announcement_index") as usize,
        };
        let db = app.db.clone();
        jobs.spawn(async move {
            if let Err(err) = job.execute(op, db).await {
                eprintln!("Falha ao concluir tarefa {id}: {err:?}");
            }
        });
    }
    Ok(())
}

pub async fn recover(db: &SqlitePool) -> Result<(), sqlx::Error> {
    sqlx::query(
        "UPDATE schedules SET enabled=0,running=0,result='error',
        message='Painel interrompido. Verifique o servidor antes de retomar.' WHERE running=1",
    )
    .execute(db)
    .await?;
    Ok(())
}

pub async fn run(app: App, mut shutdown: oneshot::Receiver<()>) {
    let mut jobs = JoinSet::new();
    let mut timer = tokio::time::interval(Duration::from_secs(5));
    timer.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Skip);
    loop {
        tokio::select! {
            biased;
            _=&mut shutdown=>break,
            result=jobs.join_next(),if !jobs.is_empty()=>{
                if let Some(Err(e))=result {eprintln!("Falha em tarefa: {e}");}
            }
            _=timer.tick()=>{
                if let Err(err)=tick(&app,&mut jobs).await{eprintln!("Falha no agendador: {err:?}");}
            }
        }
    }
    // In particular, allow a backup to restart the container it had stopped.
    while jobs.join_next().await.is_some() {}
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn imported_cron_and_rotation() {
        assert_eq!(cron_next("*/15 * * * *", "UTC", 0), Some(900));
        assert_eq!(
            cron_next("0 9 * * *", "America/New_York", 0),
            Some(14 * 3600)
        );
        assert_eq!(cron_next("0 9 * * *", "invalid", 0), None);
        assert!(!valid_payload("command", Some("list\nstop")));
        let (msg, next) = announcement("oi\n&aOlá", 1).unwrap();
        assert_eq!(next, 0);
        assert_eq!(msg, r#"tellraw @a {"text":"§aOlá"}"#);
    }
    #[test]
    fn recurrence_skips_missed_intervals_and_keeps_the_anchor() {
        assert_eq!(next_time(100, 0, 105), None);
        assert_eq!(next_time(100, 5, 105), Some(400));
        assert_eq!(next_time(100, 5, 700), Some(1000));
        assert_eq!(next_time(100, 5, 999), Some(1000));
    }
}
