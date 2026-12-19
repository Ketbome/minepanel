use super::*;
use crate::{App, servers, users::User};
use axum::{
    Json,
    extract::{Path, State},
};
use futures_util::{StreamExt, stream};
use serde::Serialize;
use sqlx::{Row, SqlitePool};
use std::{
    sync::{Arc, Mutex},
    time::{SystemTime, UNIX_EPOCH},
};

const PERIOD: u64 = 15;
const MAX_AGE: i64 = 40;

fn now() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_secs() as i64
}

fn profile(s: &Server) -> &str {
    s.pack.as_ref().map_or("base", |pack| pack.id.as_str())
}

#[derive(Default, Clone, Copy, Serialize)]
struct Point {
    at: i64,
    cpu: Option<f64>,
    memory: Option<f64>,
    tps: Option<f64>,
    mspt: Option<f64>,
}

impl Point {
    fn alerts(&self, prev: &Self) -> Vec<&'static str> {
        let mut alerts = Vec::new();
        if self
            .tps
            .zip(prev.tps)
            .is_some_and(|(a, b)| a < 18. && b < 18.)
        {
            alerts.push("tps");
        }
        for (name, value, previous, limit) in [
            ("mspt", self.mspt, prev.mspt, 50.),
            ("cpu", self.cpu, prev.cpu, 100.),
            ("memory", self.memory, prev.memory, 90.),
        ] {
            if value
                .zip(previous)
                .is_some_and(|(a, b)| a >= limit && b >= limit)
            {
                alerts.push(name);
            }
        }
        alerts
    }

    async fn save(&self, db: &SqlitePool, s: &Server) -> ApiResult<()> {
        sqlx::query(
            "INSERT OR REPLACE INTO metrics(server_key,profile,at,cpu,memory,tps,mspt)
                     VALUES(?,?,?,?,?,?,?)",
        )
        .bind(&s.key)
        .bind(profile(s))
        .bind(self.at)
        .bind(self.cpu)
        .bind(self.memory)
        .bind(self.tps)
        .bind(self.mspt)
        .execute(db)
        .await?;
        Ok(())
    }
}

#[derive(Serialize)]
pub struct History {
    now: i64,
    points: Vec<Point>,
}

pub async fn history(
    user: User,
    State(app): State<App>,
    Path(id): Path<String>,
) -> ApiResult<Json<History>> {
    let s = servers::get(&user, &app, &id).await?;
    let end = now();
    let rows = sqlx::query(
        "SELECT at,cpu,memory,tps,mspt FROM metrics
        WHERE server_key=? AND profile=? AND at BETWEEN ? AND ? ORDER BY at",
    )
    .bind(&s.key)
    .bind(profile(&s))
    .bind(end - 86400)
    .bind(end)
    .fetch_all(&app.db)
    .await?;
    let points: Vec<_> = rows
        .into_iter()
        .map(|r| Point {
            at: r.get("at"),
            cpu: r.get("cpu"),
            memory: r.get("memory"),
            tps: r.get("tps"),
            mspt: r.get("mspt"),
        })
        .collect();
    Ok(Json(History { now: end, points }))
}

#[derive(Default)]
struct Readings {
    id: String,
    ticks: Option<(u64, f64)>,
    point: Point,
    alerts: Vec<&'static str>,
}

#[derive(Default, Clone)]
pub struct Monitor(Arc<Mutex<Readings>>);

impl Monitor {
    pub(super) fn attach(&self, id: &str, stats: &mut Value) {
        if let Ok(state) = self.0.lock()
            && state.id == id
            && (0..=MAX_AGE).contains(&(now() - state.point.at))
        {
            stats["sample"] = json!(state.point);
            stats["alerts"] = json!(state.alerts);
        }
    }

    fn record(&self, id: &str, stats: &Value, game: Game, at: i64) -> ApiResult<Point> {
        let mut state = self.0.lock().map_err(|_| ApiError::Internal)?;
        if state.id != id || !(1..=MAX_AGE).contains(&(at - state.point.at)) {
            *state = Readings {
                id: id.to_owned(),
                ..Default::default()
            };
        }
        let tps = game
            .ticks
            .zip(state.ticks)
            .and_then(|((ticks, end), (start, begin))| {
                let seconds = end - begin;
                let delta = ticks.checked_sub(start)?;
                if delta == 0 || !(1.0..=MAX_AGE as f64).contains(&seconds) {
                    return None;
                }
                let rate = delta as f64 / seconds;
                Some((rate * 10.).round() / 10.)
            });
        let point = Point {
            at,
            cpu: percent(&stats["cpu"]),
            memory: percent(&stats["memoryPercent"]),
            tps,
            mspt: game.mspt,
        };
        state.alerts = point.alerts(&state.point);
        state.ticks = game.ticks;
        state.point = point;
        Ok(point)
    }
}

fn percent(value: &Value) -> Option<f64> {
    value
        .as_str()?
        .strip_suffix('%')?
        .parse::<f64>()
        .ok()
        .filter(|n| n.is_finite() && *n >= 0.)
}

#[derive(Default)]
struct Game {
    ticks: Option<(u64, f64)>,
    mspt: Option<f64>,
}

fn parse_game(reply: &str) -> Game {
    let ticks = reply.lines().find_map(|line| {
        let (_, rest) = line.split_once("The time is ")?;
        let ticks = rest
            .split(|ch: char| !ch.is_ascii_digit())
            .next()?
            .parse()
            .ok()?;
        Some(ticks)
    });
    let mspt = reply.lines().find_map(|line| {
        let (_, rest) = line.split_once("Average time per tick: ")?;
        let (number, _) = rest.split_once("ms")?;
        number
            .trim()
            .parse::<f64>()
            .ok()
            .filter(|n| n.is_finite() && *n >= 0.)
    });
    let uptime = reply
        .lines()
        .last()
        .and_then(|line| line.split_whitespace().next()?.parse().ok());
    Game {
        ticks: ticks.zip(uptime),
        mspt,
    }
}

async fn probe(edition: Edition, id: &str) -> Game {
    if edition != Edition::Java {
        return Game::default();
    }
    // Both commands are fixed and read-only. RCON stays inside the owned container.
    // Timestamp beside the tick count to exclude Docker CLI startup and response latency.
    let script = r#"rcon-cli "tick query"; rcon-cli "time query gametime"; echo; cat /proc/uptime"#;
    match cli(&["exec", id, "sh", "-c", script], None, 5).await {
        Ok(reply) => parse_game(&reply),
        Err(_) => Game::default(),
    }
}

pub(crate) async fn collect(db: &SqlitePool, s: &Server, c: &Container) -> ApiResult<()> {
    let id = c.running_id()?;
    let (stats, game) = tokio::join!(c.resources(s), probe(s.spec.edition, id));
    let point = s
        .monitor
        .record(id, &stats.unwrap_or(Value::Null), game, now())?;
    point.save(db, s).await
}

async fn sweep(app: &App) -> ApiResult<()> {
    let servers: Vec<_> = app.servers.read().await.values().cloned().collect();
    if servers.is_empty() {
        return Ok(());
    }
    let inventory = inventory().await?;
    // Leave Docker CLI slots for interactive requests and backups.
    stream::iter(servers)
        .for_each_concurrent(2, |s| {
            let inventory = &inventory;
            async move {
                if let Ok(Some(c)) = owned(inventory, &s)
                    && c.state == "running"
                {
                    if let Err(err) = collect(&app.db, &s, c).await {
                        eprintln!("Falha ao coletar métricas de {}: {err:?}", s.spec.id);
                    }
                } else if let Ok(mut readings) = s.monitor.0.lock() {
                    *readings = Readings::default();
                }
            }
        })
        .await;
    Ok(())
}

pub async fn run(app: App) {
    let mut shutdown = app.stopping.subscribe();
    let mut timer = tokio::time::interval(Duration::from_secs(PERIOD));
    timer.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Skip);
    let mut cleanup = tokio::time::interval(Duration::from_secs(600));
    while !*shutdown.borrow() {
        tokio::select! {
            _ = shutdown.changed() => break,
            _ = cleanup.tick() => {
                if let Err(err) = sqlx::query("DELETE FROM metrics WHERE at < unixepoch()-86400")
                    .execute(&app.db).await {
                    eprintln!("Falha ao limpar métricas: {err}");
                }
            }
            _ = timer.tick() => {
                tokio::select! {
                    _ = shutdown.changed() => break,
                    _ = sweep(&app) => {}
                }
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn uses_elapsed_ticks_and_reported_average_not_target_or_percentiles() {
        let reply = "Target tick rate: 20.0 per second.\n\x1b[0mAverage time per tick: 4.9ms (Target: 50.0ms)\nPercentiles: P50: 0.7ms P95: 18.9ms\nThe time is 61\n\x1b[0m\n100.12 52.34";
        let monitor = Monitor::default();
        let first = monitor
            .record("a", &Value::Null, parse_game(reply), 100)
            .unwrap();
        assert_eq!(first.mspt, Some(4.9));
        assert_eq!(first.tps, None);
        let next = parse_game("The time is 331\n115.12 60.02");
        let second = monitor.record("a", &Value::Null, next, 115).unwrap();
        assert_eq!(second.tps, Some(18.0));
        assert_eq!(second.mspt, None);
        assert!(parse_game("Unknown command").ticks.is_none());
        assert!(percent(&json!("NaN%")).is_none());
    }

    #[test]
    fn overload_requires_two_consecutive_readings_and_resets() {
        let monitor = Monitor::default();
        let stats = json!({"cpu":"110.4%", "memoryPercent":"90%"});
        let slow = |t: u64| Game {
            ticks: Some((t * 15, t as f64)),
            mspt: Some(50.),
        };
        let at = now();
        monitor.record("one", &stats, slow(1), at - 30).unwrap();
        assert!(monitor.0.lock().unwrap().alerts.is_empty());
        monitor.record("one", &stats, slow(16), at - 15).unwrap();
        monitor.record("one", &stats, slow(31), at).unwrap();
        let mut data = json!({});
        monitor.attach("other", &mut data);
        assert!(data.get("sample").is_none());
        monitor.attach("one", &mut data);
        assert_eq!(data["alerts"], json!(["tps", "mspt", "cpu", "memory"]));
        let p = monitor
            .record("one", &Value::Null, Game::default(), at + 15)
            .unwrap();
        assert!(p.tps.is_none() && monitor.0.lock().unwrap().alerts.is_empty());
        monitor.record("one", &stats, slow(61), at + 30).unwrap();
        assert!(
            monitor
                .record("two", &stats, slow(76), at + 45)
                .unwrap()
                .tps
                .is_none()
        );
        assert!(monitor.0.lock().unwrap().alerts.is_empty());
    }
}
