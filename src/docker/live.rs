use super::*;
use crate::{App, auth, servers, users::User};
use axum::{
    extract::{Path, State},
    http::HeaderMap,
    response::{
        IntoResponse,
        sse::{Event, Sse},
    },
};
use std::sync::Arc;
use tokio::{
    io::{AsyncBufReadExt, BufReader},
    sync::watch,
    time::Instant,
};

static STREAMS: Semaphore = Semaphore::const_new(8);
pub struct Feed {
    id: String,
    rx: watch::Receiver<Option<Value>>,
}

pub(super) fn sample(line: &str) -> ApiResult<Value> {
    let start = line.find('{').ok_or(ApiError::Operation)?;
    // Docker Desktop wraps JSON in cursor movement and line clearing sequences.
    let end = line[start..].rfind('}').ok_or(ApiError::Operation)?;
    let stats: Value =
        serde_json::from_str(&line[start..=start + end]).map_err(|_| ApiError::Operation)?;
    if !stats["CPUPerc"].is_string() || !stats["MemPerc"].is_string() {
        return Err(ApiError::Operation);
    }
    Ok(
        json!({"cpu":stats["CPUPerc"],"memory":stats["MemUsage"],"memoryPercent":stats["MemPerc"],
        "network":stats["NetIO"],"block":stats["BlockIO"],"pids":stats["PIDs"]}),
    )
}

pub fn latest(s: &Server, c: &Container) -> Option<Value> {
    let feed = s.feed.lock().ok()?.upgrade()?;
    if c.state != "running" || feed.id != c.id || feed.rx.has_changed().is_err() {
        return None;
    }
    feed.rx.borrow().clone()
}

pub(super) fn subscribe(s: &Server, c: &Container) -> ApiResult<Arc<Feed>> {
    let id = c.running_id()?;
    let mut current = s.feed.lock().map_err(|_| ApiError::Internal)?;
    if let Some(feed) = current.upgrade()
        && feed.id == id
        && feed.rx.has_changed().is_ok()
    {
        return Ok(feed);
    }
    let permit = STREAMS.try_acquire().map_err(|_| ApiError::Busy)?;
    let mut child = docker_command(&["stats", "--format", "{{json .}}", id], false)
        .stderr(Stdio::null())
        .spawn()
        .map_err(|_| ApiError::Docker)?;
    let output = child.stdout.take().ok_or(ApiError::Internal)?;
    let (tx, rx) = watch::channel(None);
    let feed = Arc::new(Feed {
        id: id.to_owned(),
        rx,
    });
    *current = Arc::downgrade(&feed);
    let monitor = s.monitor.clone();
    let id = id.to_owned();
    tokio::spawn(async move {
        let _permit = permit;
        let mut lines = BufReader::new(output).lines();
        loop {
            tokio::select! {
                _=tx.closed()=>break,
                result=timeout(Duration::from_secs(12),lines.next_line())=>{
                    let Ok(Ok(Some(line)))=result else{break};
                    if !line.contains('{') {continue}
                    let Ok(mut value)=sample(&line) else{break};
                    monitor.attach(&id, &mut value);
                    if tx.send(Some(value)).is_err(){break}
                }
            }
        }
        let _ = child.kill().await;
    });
    Ok(feed)
}

pub async fn stream(
    user: User,
    State(app): State<App>,
    Path(id): Path<String>,
    headers: HeaderMap,
) -> ApiResult<impl IntoResponse> {
    let s = servers::get(&user, &app, &id).await?;
    let c = container(&s).await?;
    let feed = subscribe(&s, &c)?;
    let shutdown = app.stopping.subscribe();
    if *shutdown.borrow() {
        return Err(ApiError::Unavailable);
    }
    let mut rx = feed.rx.clone();
    if rx.borrow().is_some() {
        rx.mark_changed();
    }
    let events = futures_util::stream::unfold(
        (feed, rx, shutdown, Instant::now(), (app, s, headers)),
        |(feed, mut rx, mut shutdown, mut checked, session)| async move {
            tokio::select! {
                _=shutdown.changed()=>return None,
                change=rx.changed()=>change.ok()?,
            }
            if checked.elapsed() >= Duration::from_secs(5) {
                let (app, s, headers) = &session;
                let user = auth::authenticated_user(app, headers).await.ok()?;
                let current = servers::get(&user, app, &s.spec.id).await.ok()?;
                if !Arc::ptr_eq(s, &current) {
                    return None;
                }
                checked = Instant::now();
            }
            let event = Event::default().json_data(rx.borrow_and_update().as_ref()?);
            Some((event, (feed, rx, shutdown, checked, session)))
        },
    );
    Ok(Sse::new(events))
}
