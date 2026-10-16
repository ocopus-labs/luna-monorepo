//! The hub's HTTPS + WebSocket API (offline-write-brief §10.2, §10.4), on
//! port 47800 of the private interfaces, TLS 1.3 with the device key.
//!
//! | Route | |
//! |---|---|
//! | `GET /hub/v1/hello` | unsigned: who this hub is (`hubDeviceId`, `businessId`) |
//! | `POST /hub/v1/commands` | a till's outbox batch, forwarded to the cloud at once with `via` |
//! | `GET /hub/v1/state` | the outlet replica |
//! | `GET /hub/v1/changes?since=<hubSeq>` | replica rows changed since |
//! | `GET /hub/v1/ws` | cloud order/KDS events, relayed |
//! | `POST /hub/v1/labels` | LAN-02: the next outlet call label (`H12`), while the hub is authority |
//!
//! LAN-02: while the hub is authority (`authority`), `POST /commands` holds
//! the batch (202, `outcome: held`) instead of forwarding it, and the WebSocket
//! also carries `authority` and `hub` (orders the hub changed) events.
//!
//! Every route but `hello` needs the TAURI-03 device headers of an active
//! device in the outlet trust list (`devices/keys`), signed for that method
//! and path.

use std::sync::atomic::Ordering;
use std::sync::Arc;
use std::time::Duration;

use axum::body::Bytes;
use axum::extract::ws::{Message, WebSocket, WebSocketUpgrade};
use axum::extract::{DefaultBodyLimit, Query, State};
use axum::http::{HeaderMap, Method, StatusCode};
use axum::response::{IntoResponse, Response};
use axum::routing::{get, post};
use axum::{Json, Router};
use serde::Deserialize;
use serde_json::{json, Value};
use tokio::net::TcpListener;
use tokio::sync::watch;

use super::authority::{self, Incoming, Mode, Refused};
use super::replica::{self, OutboxCommand};
use super::signer::now_ms;
use super::trust::{HEADER_DEVICE, HEADER_SIG, HEADER_TS};
use super::{cloud, HubCore, API_PREFIX, MAX_BATCH};

/// The largest batch body a till may send (the API's 1 MB plus envelope).
pub const MAX_BODY: usize = 1_200_000;

fn error(status: StatusCode, code: &str, message: &str) -> Response {
    (status, Json(json!({ "code": code, "message": message }))).into_response()
}

/// Check the device headers; the caller's device id, or the refusal.
fn authorize(
    core: &HubCore,
    headers: &HeaderMap,
    method: &Method,
    path: &str,
) -> Result<String, Box<Response>> {
    if !core.designated.load(Ordering::SeqCst) {
        return Err(Box::new(error(
            StatusCode::SERVICE_UNAVAILABLE,
            "HUB_NOT_DESIGNATED",
            "This PC is no longer the hub.",
        )));
    }
    let h = |name: &str| headers.get(name).and_then(|v| v.to_str().ok());
    let trust = core.trust.read().unwrap();
    trust
        .verify_request(
            h(HEADER_DEVICE),
            h(HEADER_TS),
            h(HEADER_SIG),
            method.as_str(),
            path,
            now_ms(),
        )
        .map_err(|refusal| {
            Box::new(error(
                StatusCode::UNAUTHORIZED,
                refusal.code(),
                "Only this business's registered devices can use the hub.",
            ))
        })
}

pub fn router(core: Arc<HubCore>) -> Router {
    Router::new()
        .route(&format!("{API_PREFIX}/hello"), get(hello))
        .route(&format!("{API_PREFIX}/commands"), post(commands))
        .route(&format!("{API_PREFIX}/state"), get(state))
        .route(&format!("{API_PREFIX}/changes"), get(changes))
        .route(&format!("{API_PREFIX}/ws"), get(ws))
        .route(&format!("{API_PREFIX}/labels"), post(labels))
        .layer(DefaultBodyLimit::max(MAX_BODY))
        .with_state(core)
}

async fn hello(State(core): State<Arc<HubCore>>) -> Response {
    Json(json!({
        "hubDeviceId": core.signer.device_id(),
        "businessId": core.business_id,
        "version": 2,
        "authority": core.mode().as_str(),
        "queued": core.queued(),
    }))
    .into_response()
}

#[derive(Deserialize)]
struct LabelRequest {
    day: String,
}

/// LAN-02: the next outlet-wide call label while the hub is authority.
async fn labels(State(core): State<Arc<HubCore>>, headers: HeaderMap, body: Bytes) -> Response {
    let path = format!("{API_PREFIX}/labels");
    if let Err(r) = authorize(&core, &headers, &Method::POST, &path) {
        return *r;
    }
    let Ok(req) = serde_json::from_slice::<LabelRequest>(&body) else {
        return error(StatusCode::BAD_REQUEST, "INVALID_INPUT", "Send { day }.");
    };
    match authority::next_label(&core, &req.day).await {
        Ok(label) => Json(json!({ "callLabel": label })).into_response(),
        Err(e) if e.code == "HUB_NOT_AUTHORITY" => error(StatusCode::CONFLICT, e.code, &e.message),
        Err(e) if e.code == "INVALID_INPUT" => error(StatusCode::BAD_REQUEST, e.code, &e.message),
        Err(e) => error(StatusCode::SERVICE_UNAVAILABLE, e.code, &e.message),
    }
}

#[derive(Deserialize)]
struct Batch<'a> {
    #[serde(borrow)]
    commands: Vec<&'a serde_json::value::RawValue>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct CommandHead {
    id: String,
    business_id: String,
    device_id: String,
    seq: i64,
}

/// A till's batch: checked, stored as `forwarding`, forwarded to the cloud
/// with `via`, answered with the cloud's own answer. Nothing stays pending
/// here (LAN-01): when the cloud doesn't answer the till keeps its commands
/// and sends them itself.
async fn commands(State(core): State<Arc<HubCore>>, headers: HeaderMap, body: Bytes) -> Response {
    let path = format!("{API_PREFIX}/commands");
    let caller = match authorize(&core, &headers, &Method::POST, &path) {
        Ok(id) => id,
        Err(r) => return *r,
    };
    let invalid = |m: &str| error(StatusCode::BAD_REQUEST, "HUB_BATCH_INVALID", m);
    let Ok(batch) = serde_json::from_slice::<Batch<'_>>(&body) else {
        return invalid("Send { commands: [...] }.");
    };
    if batch.commands.is_empty() || batch.commands.len() > MAX_BATCH {
        return invalid("Send 1-50 commands.");
    }
    let mut heads = Vec::with_capacity(batch.commands.len());
    for raw in &batch.commands {
        let Ok(head) = serde_json::from_str::<CommandHead>(raw.get()) else {
            return invalid("A command is malformed.");
        };
        // A till relays only its own commands, for this business.
        if head.business_id != core.business_id || head.device_id != caller {
            return invalid("A command isn't this device's.");
        }
        heads.push(head);
    }

    // LAN-02: the hub is authority: hold the batch (arrival order).
    if core.tick() != Mode::Cloud {
        let incoming: Vec<Incoming<'_>> = heads
            .iter()
            .zip(&batch.commands)
            .map(|(h, raw)| Incoming {
                id: &h.id,
                device_id: &h.device_id,
                seq: h.seq,
                raw: raw.get(),
            })
            .collect();
        return match authority::hold_batch(&core, &caller, &incoming).await {
            Ok(answer) => (StatusCode::ACCEPTED, Json(answer)).into_response(),
            Err(Refused::Invalid(m)) => invalid(m),
            Err(Refused::Store) => error(
                StatusCode::SERVICE_UNAVAILABLE,
                "HUB_STORE_FAILED",
                "The hub couldn't store the commands.",
            ),
        };
    }
    let now = now_ms();
    let records: Vec<OutboxCommand<'_>> = heads
        .iter()
        .zip(&batch.commands)
        .map(|(h, raw)| OutboxCommand {
            id: &h.id,
            device_id: &h.device_id,
            seq: h.seq,
            canonical: raw.get().as_bytes(),
        })
        .collect();
    if core
        .with_store(|s| replica::outbox_record(s, &core.business_id, &records, now))
        .is_err()
    {
        return error(
            StatusCode::SERVICE_UNAVAILABLE,
            "HUB_STORE_FAILED",
            "The hub couldn't store the commands.",
        );
    }
    let ids: Vec<&str> = heads.iter().map(|h| h.id.as_str()).collect();
    let envelope = cloud::via_envelope(&batch.commands, core.signer.device_id());
    let answer = core.cloud.post_sync(&core.business_id, envelope).await;
    let done = now_ms();
    match answer {
        Ok((200, body)) => {
            let _ = core.with_store(|s| {
                replica::outbox_mark(s, &core.business_id, &ids, "forwarded", None, done)
            });
            core.relayed.fetch_add(ids.len() as u64, Ordering::SeqCst);
            core.replica_kick.notify_one();
            (StatusCode::OK, [("content-type", "application/json")], body).into_response()
        }
        Ok((status, _)) => {
            let _ = core.with_store(|s| {
                replica::outbox_mark(
                    s,
                    &core.business_id,
                    &ids,
                    "released",
                    Some("HUB_CLOUD_REFUSED"),
                    done,
                )
            });
            // The hub's own session was refused: the till sends directly.
            (
                StatusCode::BAD_GATEWAY,
                Json(json!({
                    "code": "HUB_CLOUD_REFUSED",
                    "message": "The cloud refused the hub. Send directly.",
                    "cloudStatus": status,
                })),
            )
                .into_response()
        }
        Err(e) => {
            let _ = core.with_store(|s| {
                replica::outbox_mark(s, &core.business_id, &ids, "released", Some(e.code), done)
            });
            // The cloud didn't answer: maybe the 40 s are up already.
            core.tick();
            error(
                StatusCode::SERVICE_UNAVAILABLE,
                "HUB_CLOUD_UNREACHABLE",
                "The hub can't reach the cloud. Keep the commands on the till.",
            )
        }
    }
}

async fn state(State(core): State<Arc<HubCore>>, headers: HeaderMap) -> Response {
    let path = format!("{API_PREFIX}/state");
    if let Err(r) = authorize(&core, &headers, &Method::GET, &path) {
        return *r;
    }
    let read = core.with_store(|s| {
        Ok((
            replica::meta(s, &core.business_id)?,
            replica::state(s, &core.business_id)?,
            replica::state_get(s, &core.business_id, "menu")?,
        ))
    });
    match read {
        Ok((meta, rows, menu)) => Json(json!({
            "businessId": core.business_id,
            "hubSeq": meta.as_ref().map_or(0, |m| m.hub_seq),
            "warmedAt": meta.as_ref().and_then(|m| m.warmed_at),
            "rows": rows,
            // LAN-02: the menu the hub prices with (STAFF projection), for a
            // till that never saved one.
            "menu": menu
                .and_then(|b| serde_json::from_slice::<Value>(&b).ok())
                .unwrap_or(Value::Null),
            "authority": core.mode().as_str(),
        }))
        .into_response(),
        Err(_) => error(
            StatusCode::SERVICE_UNAVAILABLE,
            "HUB_STORE_FAILED",
            "The hub couldn't read its replica.",
        ),
    }
}

#[derive(Deserialize)]
struct ChangesQuery {
    since: Option<i64>,
    limit: Option<i64>,
}

async fn changes(
    State(core): State<Arc<HubCore>>,
    headers: HeaderMap,
    Query(q): Query<ChangesQuery>,
) -> Response {
    let path = format!("{API_PREFIX}/changes");
    if let Err(r) = authorize(&core, &headers, &Method::GET, &path) {
        return *r;
    }
    let since = q.since.unwrap_or(0).max(0);
    let limit = q.limit.unwrap_or(500).clamp(1, 500);
    let read = core.with_store(|s| {
        Ok((
            replica::meta(s, &core.business_id)?,
            replica::since(s, &core.business_id, since, limit + 1)?,
        ))
    });
    match read {
        Ok((meta, mut rows)) => {
            let more = rows.len() as i64 > limit;
            rows.truncate(limit as usize);
            let hub_seq = if more {
                rows.last().map_or(since, |r| r.hub_seq)
            } else {
                meta.map_or(0, |m| m.hub_seq).max(since)
            };
            Json(json!({ "hubSeq": hub_seq, "more": more, "rows": rows })).into_response()
        }
        Err(_) => error(
            StatusCode::SERVICE_UNAVAILABLE,
            "HUB_STORE_FAILED",
            "The hub couldn't read its replica.",
        ),
    }
}

async fn ws(
    State(core): State<Arc<HubCore>>,
    headers: HeaderMap,
    upgrade: WebSocketUpgrade,
) -> Response {
    let path = format!("{API_PREFIX}/ws");
    let device = match authorize(&core, &headers, &Method::GET, &path) {
        Ok(id) => id,
        Err(r) => return *r,
    };
    upgrade
        .max_message_size(64 * 1024)
        .on_upgrade(move |socket| relay(core, device, socket))
}

/// One LAN client: the hub's events until it leaves, its device is
/// revoked, or the hub stops.
async fn relay(core: Arc<HubCore>, device: String, mut socket: WebSocket) {
    core.clients.fetch_add(1, Ordering::SeqCst);
    let mut events = core.events.subscribe();
    let mut shutdown = core.shutdown.clone();
    let link = json!({
        "type": "link",
        "cloud": if core.cloud_up.load(Ordering::SeqCst) { "up" } else { "down" },
    })
    .to_string();
    let mut ok = socket.send(Message::text(link)).await.is_ok();
    // LAN-02: who is authority right now (then every change).
    let auth = json!({
        "type": "authority",
        "authority": core.mode().as_str(),
        "queued": core.queued(),
    })
    .to_string();
    ok = ok && socket.send(Message::text(auth)).await.is_ok();
    let mut ping = tokio::time::interval(Duration::from_secs(20));
    while ok {
        tokio::select! {
            event = events.recv() => match event {
                Ok(text) => {
                    // Revoked since it connected: drop it.
                    if !core.trust.read().unwrap().is_active(&device) {
                        break;
                    }
                    ok = socket.send(Message::text(text)).await.is_ok();
                }
                Err(tokio::sync::broadcast::error::RecvError::Lagged(_)) => {
                    // Too slow: tell it to catch up from the replica.
                    let seq = core.hub_seq.load(Ordering::SeqCst);
                    let text = json!({ "type": "replica", "hubSeq": seq }).to_string();
                    ok = socket.send(Message::text(text)).await.is_ok();
                }
                Err(_) => break,
            },
            incoming = socket.recv() => match incoming {
                Some(Ok(Message::Close(_))) | None | Some(Err(_)) => break,
                _ => {}
            },
            _ = ping.tick() => {
                // No longer the hub (a manager moved it): let the till re-find it.
                if !core.designated.load(Ordering::SeqCst) {
                    break;
                }
                ok = socket.send(Message::Ping(Bytes::new())).await.is_ok();
            }
            _ = shutdown.changed() => break,
        }
    }
    let _ = socket.send(Message::Close(None)).await;
    core.clients.fetch_sub(1, Ordering::SeqCst);
}

/// Accept TLS connections on one listener until shutdown.
pub async fn serve(
    listener: TcpListener,
    tls: Arc<rustls::ServerConfig>,
    app: Router,
    mut shutdown: watch::Receiver<bool>,
) {
    let acceptor = tokio_rustls::TlsAcceptor::from(tls);
    loop {
        let accepted = tokio::select! {
            a = listener.accept() => a,
            _ = shutdown.changed() => return,
        };
        let Ok((tcp, _peer)) = accepted else {
            tokio::time::sleep(Duration::from_millis(50)).await;
            continue;
        };
        let _ = tcp.set_nodelay(true);
        let acceptor = acceptor.clone();
        let app = app.clone();
        let mut stop = shutdown.clone();
        tokio::spawn(async move {
            let Ok(Ok(stream)) =
                tokio::time::timeout(Duration::from_secs(10), acceptor.accept(tcp)).await
            else {
                return;
            };
            let service = hyper_util::service::TowerToHyperService::new(app);
            let builder =
                hyper_util::server::conn::auto::Builder::new(hyper_util::rt::TokioExecutor::new());
            let conn = builder
                .serve_connection_with_upgrades(hyper_util::rt::TokioIo::new(stream), service);
            tokio::select! {
                _ = conn => {}
                _ = stop.changed() => {}
            }
        });
    }
}

/// The JSON a LAN client gets for an event.
pub fn cloud_event(name: &str, data: Value) -> String {
    json!({ "type": "cloud", "event": name, "data": data }).to_string()
}
