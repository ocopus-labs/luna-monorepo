//! LAN-01 integration tests: a real hub (axum + rustls + SQLCipher store) on
//! loopback, real hub clients with the pinned key, and a fake cloud (axum
//! over plain HTTP on loopback) that speaks the API routes the hub uses and
//! the `/orders` Socket.IO namespace. Nothing binds a non-loopback address,
//! so no firewall prompt; nothing touches the real app's data or keys.

use std::collections::HashSet;
use std::net::SocketAddr;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use axum::extract::ws::{Message, WebSocketUpgrade};
use axum::extract::{Path, Query, State};
use axum::http::{HeaderMap, StatusCode};
use axum::response::{IntoResponse, Response};
use axum::routing::{get, post};
use axum::{Json, Router};
use serde_json::{json, Value};
use tokio::sync::broadcast;

use super::client::HubLink;
use super::cloud::{CloudAuth, CloudClient};
use super::replica::{self, HubStore};
use super::signer::test_key::TestSigner;
use super::signer::{spki_base64, HubSigner};
use super::trust::{KeysResponse, TrustList, TrustedDevice, HEADER_DEVICE, HEADER_SIG, HEADER_TS};
use super::{Bind, HubOptions, RunningHub};
use crate::error::CmdResult;
use crate::store::Store;

pub(super) const BIZ: &str = "biz-0000-1111";
pub(super) const TOKEN: &str = "test-bearer-token-0123456789";

pub(super) struct TestAuth {
    pub(super) signer: Arc<dyn HubSigner>,
}

impl CloudAuth for TestAuth {
    fn bearer(&self) -> CmdResult<Option<String>> {
        Ok(Some(TOKEN.into()))
    }
    fn signer(&self) -> Arc<dyn HubSigner> {
        Arc::clone(&self.signer)
    }
    fn client_header(&self) -> String {
        "desktop/0.1.0".into()
    }
}

pub(super) fn trusted(s: &TestSigner, mode: &str, hub: bool, revoked: bool) -> TrustedDevice {
    TrustedDevice {
        id: s.device_id().into(),
        name: s.device_id().into(),
        mode: Some(mode.into()),
        platform: "windows".into(),
        public_key: spki_base64(s),
        key_algorithm: "p256".into(),
        is_hub: hub,
        revoked,
    }
}

// ── The fake cloud ──────────────────────────────────────────────────────

#[derive(Default)]
pub(super) struct CloudLog {
    /// Raw bodies of every `POST …/sync/commands`.
    pub(super) sync_bodies: Vec<String>,
    pub(super) applied: HashSet<String>,
    /// LAN-02: every command id in the order the cloud first applied it.
    pub(super) applied_order: Vec<String>,
    pub(super) heartbeats: Vec<Value>,
    /// `view` query of every change-feed read.
    pub(super) feed_views: Vec<String>,
    pub(super) socket_auth_ok: bool,
    /// RX-18: full `GET …/menu` reads, and the `since` of each changes read.
    pub(super) menu_reads: usize,
    pub(super) menu_change_sinces: Vec<String>,
}

pub(super) struct FakeCloud {
    keys: Mutex<KeysResponse>,
    /// All changes; the cursor is the index after the last one returned.
    pub(super) changes: Mutex<Vec<Value>>,
    /// Cursors below this answer 410.
    min_cursor: Mutex<usize>,
    page: usize,
    pub(super) log: Mutex<CloudLog>,
    events: broadcast::Sender<String>,
    hub_trust: TrustList,
    pub(super) refuse_sync: AtomicBool,
    /// LAN-02: commands the cloud answers `deferred` (a dependency not yet there).
    pub(super) defer: Mutex<HashSet<String>>,
    /// RX-18: what `GET …/menu/changes` answers; `None` = 404 (an older API).
    pub(super) menu_changes: Mutex<Option<Value>>,
    /// RX-18: the kit `GET …/sync/pricing` answers instead of the fixture's.
    pub(super) kit: Mutex<Option<Value>>,
    /// RX-18: `GET …/menu` answers 503.
    pub(super) menu_down: AtomicBool,
}

pub(super) type Cloud = Arc<FakeCloud>;

fn signed_by_hub(cloud: &FakeCloud, headers: &HeaderMap, method: &str, path: &str) -> bool {
    let h = |n: &str| headers.get(n).and_then(|v| v.to_str().ok());
    let bearer = h("authorization") == Some(&format!("Bearer {TOKEN}"));
    bearer
        && cloud
            .hub_trust
            .verify_request(
                h(HEADER_DEVICE),
                h(HEADER_TS),
                h(HEADER_SIG),
                method,
                path,
                super::signer::now_ms(),
            )
            .is_ok()
}

async fn keys_route(
    State(c): State<Cloud>,
    headers: HeaderMap,
    Path(id): Path<String>,
) -> Response {
    let path = format!("/api/v1/business/{id}/devices/keys");
    if !signed_by_hub(&c, &headers, "GET", &path) {
        return StatusCode::UNAUTHORIZED.into_response();
    }
    Json(c.keys.lock().unwrap().clone()).into_response()
}

async fn sync_state(State(c): State<Cloud>) -> Response {
    let min = *c.min_cursor.lock().unwrap();
    Json(json!({ "changes": { "cursor": min.to_string(), "minCursor": min.to_string() } }))
        .into_response()
}

async fn changes(
    State(c): State<Cloud>,
    headers: HeaderMap,
    Path(id): Path<String>,
    Query(q): Query<std::collections::HashMap<String, String>>,
) -> Response {
    let path = format!("/api/v1/business/{id}/pos/changes");
    if !signed_by_hub(&c, &headers, "GET", &path) {
        return StatusCode::UNAUTHORIZED.into_response();
    }
    c.log
        .lock()
        .unwrap()
        .feed_views
        .push(q.get("view").cloned().unwrap_or_default());
    let since: usize = q.get("since").and_then(|s| s.parse().ok()).unwrap_or(0);
    if since < *c.min_cursor.lock().unwrap() {
        return (
            StatusCode::GONE,
            Json(json!({ "code": "CHANGES_CURSOR_EXPIRED" })),
        )
            .into_response();
    }
    let all = c.changes.lock().unwrap().clone();
    let end = (since + c.page).min(all.len());
    let page: Vec<Value> = all[since.min(all.len())..end].to_vec();
    Json(json!({ "cursor": end.to_string(), "more": end < all.len(), "changes": page }))
        .into_response()
}

async fn sync_commands(
    State(c): State<Cloud>,
    headers: HeaderMap,
    Path(id): Path<String>,
    body: String,
) -> Response {
    let path = format!("/api/v1/business/{id}/sync/commands");
    if !signed_by_hub(&c, &headers, "POST", &path) {
        return StatusCode::UNAUTHORIZED.into_response();
    }
    if c.refuse_sync.load(Ordering::SeqCst) {
        return (
            StatusCode::FORBIDDEN,
            Json(json!({ "code": "HUB_NOT_DESIGNATED" })),
        )
            .into_response();
    }
    let parsed: Value = serde_json::from_str(&body).unwrap();
    let mut log = c.log.lock().unwrap();
    log.sync_bodies.push(body.clone());
    // As the server: dedupe by command id.
    let results: Vec<Value> = parsed["commands"]
        .as_array()
        .unwrap()
        .iter()
        .map(|cmd| {
            let id = cmd["id"].as_str().unwrap().to_owned();
            if c.defer.lock().unwrap().contains(&id) {
                return json!({ "id": id, "outcome": "deferred", "code": "DEPENDENCY_PENDING" });
            }
            let outcome = if log.applied.insert(id.clone()) {
                log.applied_order.push(id.clone());
                "applied"
            } else {
                "replayed"
            };
            json!({ "id": id, "outcome": outcome })
        })
        .collect();
    Json(json!({ "results": results, "cursor": "x" })).into_response()
}

async fn heartbeat(State(c): State<Cloud>, body: Json<Value>) -> Response {
    c.log.lock().unwrap().heartbeats.push(body.0["hub"].clone());
    Json(json!({ "ok": true })).into_response()
}

async fn socket(State(c): State<Cloud>, upgrade: WebSocketUpgrade) -> Response {
    upgrade.on_upgrade(move |mut ws| async move {
        let mut events = c.events.subscribe();
        let _ = ws
            .send(Message::text(
                r#"0{"sid":"e1","pingInterval":25000,"pingTimeout":20000}"#,
            ))
            .await;
        // `40/orders,{auth}`: check the device signature over GET /socket.io.
        let Some(Ok(Message::Text(connect))) = ws.recv().await else {
            return;
        };
        let auth: Value =
            serde_json::from_str(connect.as_str().trim_start_matches("40/orders,")).unwrap();
        let ok = auth["token"] == TOKEN
            && c.hub_trust
                .verify_request(
                    auth["deviceId"].as_str(),
                    auth["timestamp"].as_str(),
                    auth["signature"].as_str(),
                    "GET",
                    "/socket.io",
                    super::signer::now_ms(),
                )
                .is_ok();
        c.log.lock().unwrap().socket_auth_ok = ok;
        if !ok {
            let _ = ws
                .send(Message::text(r#"44/orders,{"message":"unauthorized"}"#))
                .await;
            return;
        }
        let _ = ws.send(Message::text(r#"40/orders,{"sid":"s1"}"#)).await;
        let Some(Ok(Message::Text(join))) = ws.recv().await else {
            return;
        };
        assert_eq!(
            join.as_str(),
            format!(r#"42/orders,["join:business","{BIZ}"]"#)
        );
        let _ = ws
            .send(Message::text(format!(
                r#"42/orders,["joined",{{"businessId":"{BIZ}"}}]"#
            )))
            .await;
        loop {
            tokio::select! {
                e = events.recv() => match e {
                    Ok(frame) => { if ws.send(Message::text(frame)).await.is_err() { return; } }
                    Err(_) => return,
                },
                m = ws.recv() => match m { Some(Ok(_)) => {}, _ => return },
            }
        }
    })
}

/// LAN-02: the menu the hub prices with (the domain parity fixture's).
const PARITY: &str =
    include_str!("../../../../../packages/domain/test/fixtures/hub-runtime-parity.json");

async fn menu_route(
    State(c): State<Cloud>,
    headers: HeaderMap,
    Path(id): Path<String>,
) -> Response {
    let path = format!("/api/v1/business/{id}/menu");
    if !signed_by_hub(&c, &headers, "GET", &path) {
        return StatusCode::UNAUTHORIZED.into_response();
    }
    c.log.lock().unwrap().menu_reads += 1;
    if c.menu_down.load(std::sync::atomic::Ordering::SeqCst) {
        return StatusCode::SERVICE_UNAVAILABLE.into_response();
    }
    let fixture: Value = serde_json::from_str(PARITY).unwrap();
    Json(fixture["menu"].clone()).into_response()
}

/// RX-18: the menu delta the test set (signed like every hub read).
async fn menu_changes_route(
    State(c): State<Cloud>,
    headers: HeaderMap,
    Path(id): Path<String>,
    Query(q): Query<std::collections::HashMap<String, String>>,
) -> Response {
    let path = format!("/api/v1/business/{id}/menu/changes");
    if !signed_by_hub(&c, &headers, "GET", &path) {
        return StatusCode::UNAUTHORIZED.into_response();
    }
    c.log
        .lock()
        .unwrap()
        .menu_change_sinces
        .push(q.get("since").cloned().unwrap_or_default());
    match c.menu_changes.lock().unwrap().clone() {
        Some(delta) => Json(delta).into_response(),
        None => StatusCode::NOT_FOUND.into_response(),
    }
}

async fn pricing_route(
    State(c): State<Cloud>,
    headers: HeaderMap,
    Path(id): Path<String>,
) -> Response {
    let path = format!("/api/v1/business/{id}/sync/pricing");
    if !signed_by_hub(&c, &headers, "GET", &path) {
        return StatusCode::UNAUTHORIZED.into_response();
    }
    if let Some(kit) = c.kit.lock().unwrap().clone() {
        return Json(kit).into_response();
    }
    let fixture: Value = serde_json::from_str(PARITY).unwrap();
    Json(fixture["kit"].clone()).into_response()
}

pub(super) async fn fake_cloud(
    hub: &TestSigner,
    devices: Vec<TrustedDevice>,
) -> (Cloud, String, tokio::task::JoinHandle<()>) {
    let keys = KeysResponse {
        hub_device_id: devices
            .iter()
            .find(|d| d.is_hub && !d.revoked)
            .map(|d| d.id.clone()),
        devices,
        fetched_at: String::new(),
    };
    let hub_trust = TrustList::new(
        BIZ,
        &KeysResponse {
            devices: vec![trusted(hub, "counter", true, false)],
            hub_device_id: Some(hub.device_id().into()),
            fetched_at: String::new(),
        },
    );
    let (events, _) = broadcast::channel(64);
    let cloud = Arc::new(FakeCloud {
        keys: Mutex::new(keys),
        changes: Mutex::new(Vec::new()),
        min_cursor: Mutex::new(0),
        page: 2,
        log: Mutex::new(CloudLog::default()),
        events,
        hub_trust,
        refuse_sync: AtomicBool::new(false),
        defer: Mutex::new(HashSet::new()),
        menu_changes: Mutex::new(None),
        kit: Mutex::new(None),
        menu_down: AtomicBool::new(false),
    });
    let app = Router::new()
        .route("/api/v1/business/{id}/devices/keys", get(keys_route))
        .route("/api/v1/business/{id}/sync-state", get(sync_state))
        .route("/api/v1/business/{id}/pos/changes", get(changes))
        .route("/api/v1/business/{id}/sync/commands", post(sync_commands))
        .route("/api/v1/devices/{id}/heartbeat", post(heartbeat))
        .route("/api/v1/business/{id}/menu", get(menu_route))
        .route(
            "/api/v1/business/{id}/menu/changes",
            get(menu_changes_route),
        )
        .route("/api/v1/business/{id}/sync/pricing", get(pricing_route))
        .route(
            "/health/live",
            get(|| async { Json(json!({ "status": "ok" })) }),
        )
        .route("/socket.io/", get(socket))
        .with_state(Arc::clone(&cloud));
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let origin = format!("http://{}", listener.local_addr().unwrap());
    let task = tokio::spawn(async move {
        let _ = axum::serve(listener, app).await;
    });
    (cloud, origin, task)
}

// ── Rig ─────────────────────────────────────────────────────────────────

struct Rig {
    cloud: Cloud,
    cloud_task: tokio::task::JoinHandle<()>,
    hub: RunningHub,
    hub_signer: Arc<TestSigner>,
    till: Arc<TestSigner>,
    store: Arc<Store>,
    dir: std::path::PathBuf,
}

impl Rig {
    fn addr(&self) -> SocketAddr {
        self.hub.addresses[0]
    }

    async fn link(&self, signer: Arc<TestSigner>) -> CmdResult<HubLink> {
        HubLink::connect(
            self.addr(),
            BIZ,
            self.hub_signer.device_id(),
            self.hub_signer.spki_der(),
            signer,
        )
        .await
    }

    async fn finish(self) {
        self.hub.stop().await;
        self.cloud_task.abort();
        self.store.close();
        let _ = std::fs::remove_dir_all(&self.dir);
    }
}

async fn rig(name: &str, socket: bool, report: bool) -> Rig {
    let hub_signer = Arc::new(TestSigner::new("hub-pc-0001", 3));
    let till = Arc::new(TestSigner::new("till-0002", 4));
    let gone = TestSigner::new("gone-0003", 5);
    let kds = TestSigner::new("kds-0004", 6);
    let devices = vec![
        trusted(&hub_signer, "kitchen", true, false),
        trusted(&till, "counter", false, false),
        trusted(&gone, "counter", false, true),
        trusted(&kds, "kitchen", false, false),
    ];
    let (cloud, origin, cloud_task) = fake_cloud(&hub_signer, devices).await;
    let (store, dir) = replica::tests::temp_store(name);
    let store = Arc::new(store);
    let auth = Arc::new(TestAuth {
        signer: hub_signer.clone(),
    });
    let client = CloudClient::new(&origin, auth).unwrap();
    let hub = super::start(
        hub_signer.clone(),
        client,
        store.clone() as Arc<dyn HubStore>,
        HubOptions {
            business_id: BIZ.into(),
            bind: Bind::Loopback(0),
            mdns: false,
            report_status: report,
            cloud_socket: socket,
            timing: Default::default(),
        },
    )
    .await
    .unwrap();
    Rig {
        cloud,
        cloud_task,
        hub,
        hub_signer,
        till,
        store,
        dir,
    }
}

fn command(id: &str, device: &str, seq: i64) -> Value {
    json!({
        "v": 1, "id": id, "businessId": BIZ, "deviceId": device, "seq": seq,
        "prevHash": "", "actorUserId": "u-staff", "capturedAt": "2026-11-23T10:00:00.000Z",
        "clock": { "skewMs": 0, "highWater": "2026-11-23T10:00:00.000Z" },
        "grantId": "online", "menuRevision": 1, "kind": "order.kot", "dependsOn": [],
        "payload": { "orderId": "o-1", "zeta": 1, "alpha": "a" }, "sig": "SIGNED-BY-THE-TILL"
    })
}

pub(super) async fn eventually(mut f: impl FnMut() -> bool) -> bool {
    for _ in 0..100 {
        if f() {
            return true;
        }
        tokio::time::sleep(Duration::from_millis(50)).await;
    }
    false
}

// ── Tests ───────────────────────────────────────────────────────────────

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn tls_pins_the_hubs_registered_key() {
    let r = rig("it-tls", false, false).await;
    // The right pin: hello names this business's hub.
    assert!(r.link(r.till.clone()).await.is_ok());
    // Pinning any other key (an impostor hub, or the wrong hub) fails the handshake.
    let impostor = TestSigner::new("impostor", 9);
    let err = HubLink::connect(
        r.addr(),
        BIZ,
        r.hub_signer.device_id(),
        impostor.spki_der(),
        r.till.clone(),
    )
    .await
    .err()
    .unwrap();
    assert_eq!(err.code, "HUB_UNTRUSTED");
    // The right key but another business: hello refuses it.
    let err = HubLink::connect(
        r.addr(),
        "another-business",
        r.hub_signer.device_id(),
        r.hub_signer.spki_der(),
        r.till.clone(),
    )
    .await
    .err()
    .unwrap();
    assert_eq!(err.code, "HUB_UNTRUSTED");
    // The certificate carries exactly the registered key.
    let cert = super::tls::self_signed_cert(r.hub_signer.as_ref()).unwrap();
    let parsed = rustls::server::ParsedCertificate::try_from(&cert).unwrap();
    assert_eq!(
        parsed.subject_public_key_info().as_ref(),
        r.hub_signer.spki_der()
    );
    r.finish().await;
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn refuses_unknown_revoked_and_unsigned_devices() {
    let r = rig("it-trust", false, false).await;
    let ok = r.link(r.till.clone()).await.unwrap();
    assert_eq!(ok.state().await.unwrap().0, 200);

    let stranger = r
        .link(Arc::new(TestSigner::new("stranger-9", 10)))
        .await
        .unwrap();
    let (status, body) = stranger.state().await.unwrap();
    assert_eq!(status, 401);
    assert!(String::from_utf8_lossy(&body).contains("HUB_DEVICE_UNKNOWN"));

    let revoked = r
        .link(Arc::new(TestSigner::new("gone-0003", 5)))
        .await
        .unwrap();
    let (status, body) = revoked
        .send_commands(br#"{"commands":[]}"#.to_vec())
        .await
        .unwrap();
    assert_eq!(status, 401);
    assert!(String::from_utf8_lossy(&body).contains("DEVICE_REVOKED"));

    // A device id with someone else's key: the signature fails.
    let forged = r
        .link(Arc::new(TestSigner::new("till-0002", 11)))
        .await
        .unwrap();
    let (status, body) = forged.state().await.unwrap();
    assert_eq!(status, 401);
    assert!(String::from_utf8_lossy(&body).contains("DEVICE_SIGNATURE_INVALID"));
    assert!(r.cloud.log.lock().unwrap().sync_bodies.is_empty());
    r.finish().await;
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn relays_commands_to_the_cloud_with_via_and_the_original_bytes() {
    let r = rig("it-relay", false, false).await;
    let link = r.link(r.till.clone()).await.unwrap();
    let cmd = command("cmd-1", "till-0002", 1);
    let raw_cmd = serde_json::to_string(&cmd).unwrap();
    let body = format!(r#"{{"commands":[{raw_cmd}]}}"#);

    let (status, answer) = link.send_commands(body.clone().into_bytes()).await.unwrap();
    assert_eq!(status, 200);
    let answer: Value = serde_json::from_slice(&answer).unwrap();
    assert_eq!(answer["results"][0]["outcome"], "applied");
    {
        let log = r.cloud.log.lock().unwrap();
        let sent = &log.sync_bodies[0];
        // The envelope: via = the hub, and the till's command byte for byte.
        assert!(sent.starts_with(r#"{"via":"hub-pc-0001","commands":["#));
        assert!(sent.contains(&raw_cmd));
    }
    // Stored durably, then marked forwarded.
    let counts = replica::outbox_counts(r.store.as_ref(), BIZ).unwrap();
    assert_eq!(counts, vec![("forwarded".to_string(), 1)]);
    assert_eq!(r.hub.status().relayed, 1);

    // Sent again (a retry, or the till also sent it directly): the cloud
    // answers replayed and the hub keeps one row.
    let (_, again) = link.send_commands(body.into_bytes()).await.unwrap();
    let again: Value = serde_json::from_slice(&again).unwrap();
    assert_eq!(again["results"][0]["outcome"], "replayed");
    assert_eq!(
        replica::outbox_counts(r.store.as_ref(), BIZ).unwrap(),
        vec![("forwarded".to_string(), 1)]
    );

    // A till can't relay another device's commands, or another business's.
    let other = format!(r#"{{"commands":[{}]}}"#, command("cmd-2", "kds-0004", 1));
    let (status, body) = link.send_commands(other.into_bytes()).await.unwrap();
    assert_eq!(status, 400);
    assert!(String::from_utf8_lossy(&body).contains("HUB_BATCH_INVALID"));
    let mut foreign = command("cmd-3", "till-0002", 2);
    foreign["businessId"] = json!("biz-other");
    let (status, _) = link
        .send_commands(format!(r#"{{"commands":[{foreign}]}}"#).into_bytes())
        .await
        .unwrap();
    assert_eq!(status, 400);
    assert_eq!(r.cloud.log.lock().unwrap().sync_bodies.len(), 2);
    r.finish().await;
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn when_the_cloud_refuses_or_is_gone_the_till_keeps_its_commands() {
    let r = rig("it-down", false, false).await;
    let link = r.link(r.till.clone()).await.unwrap();
    r.cloud.refuse_sync.store(true, Ordering::SeqCst);
    let body = format!(r#"{{"commands":[{}]}}"#, command("cmd-r", "till-0002", 1));
    let (status, answer) = link.send_commands(body.into_bytes()).await.unwrap();
    assert_eq!(status, 502);
    assert!(String::from_utf8_lossy(&answer).contains("HUB_CLOUD_REFUSED"));

    r.cloud_task.abort();
    tokio::time::sleep(Duration::from_millis(100)).await;
    let body = format!(r#"{{"commands":[{}]}}"#, command("cmd-d", "till-0002", 2));
    let (status, answer) = link.send_commands(body.into_bytes()).await.unwrap();
    assert_eq!(status, 503);
    assert!(String::from_utf8_lossy(&answer).contains("HUB_CLOUD_UNREACHABLE"));
    // Nothing is left pending on the hub (LAN-01): both released to the till.
    assert_eq!(
        replica::outbox_counts(r.store.as_ref(), BIZ).unwrap(),
        vec![("released".to_string(), 2)]
    );
    assert_eq!(r.store.unsynced().unwrap(), 0);
    r.finish().await;
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn the_replica_catches_up_from_the_change_feed_and_serves_clients() {
    let r = rig("it-replica", false, false).await;
    {
        let mut changes = r.cloud.changes.lock().unwrap();
        for i in 0..5 {
            changes.push(json!({
                "entity": "order", "entityId": format!("o{i}"), "op": "upsert", "version": 100 + i,
                "data": { "id": format!("o{i}"), "status": "pending" }
            }));
        }
        changes.push(json!({ "entity": "menu", "entityId": "menu", "op": "upsert", "version": 7 }));
    }
    // Three pages of two.
    super::catch_up(&r.hub.core).await.unwrap();
    assert_eq!(replica::state(r.store.as_ref(), BIZ).unwrap().len(), 6);
    // Read as STAFF only: the replica serves every till.
    assert!(r
        .cloud
        .log
        .lock()
        .unwrap()
        .feed_views
        .iter()
        .all(|v| v == "staff"));

    let link = r.link(r.till.clone()).await.unwrap();
    let (status, body) = link.state().await.unwrap();
    assert_eq!(status, 200);
    let state: Value = serde_json::from_slice(&body).unwrap();
    assert_eq!(state["rows"].as_array().unwrap().len(), 6);
    assert_eq!(state["hubSeq"], 6);

    // New changes: a client catches up with `since`.
    r.cloud.changes.lock().unwrap().push(json!({
        "entity": "order", "entityId": "o1", "op": "upsert", "version": 200,
        "data": { "id": "o1", "status": "ready" }
    }));
    super::catch_up(&r.hub.core).await.unwrap();
    let (_, body) = link.changes(6).await.unwrap();
    let tail: Value = serde_json::from_slice(&body).unwrap();
    assert_eq!(tail["rows"].as_array().unwrap().len(), 1);
    assert_eq!(tail["rows"][0]["data"]["status"], "ready");
    assert_eq!(tail["hubSeq"], 7);

    // The feed pruned past the hub's cursor (410): start again, nothing lost.
    *r.cloud.min_cursor.lock().unwrap() = 100;
    r.cloud.changes.lock().unwrap().extend((0..101).map(|i| {
        json!({ "entity": "table", "entityId": format!("t{i}"), "op": "upsert", "version": 1, "data": {} })
    }));
    super::catch_up(&r.hub.core).await.unwrap();
    let rows = replica::state(r.store.as_ref(), BIZ).unwrap();
    // Cleared, then refilled from the oldest kept change (index 100 onwards).
    assert!(rows.iter().all(|row| row.entity == "table"));
    assert!(!rows.is_empty());
    r.finish().await;
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_lan_kds_receives_cloud_orders_through_the_hub() {
    // The acceptance: online, a new order reaches the kitchen screen via the hub.
    let r = rig("it-kds", true, false).await;
    assert!(
        eventually(|| r.hub.status().cloud).await,
        "hub joined the cloud socket"
    );
    assert!(r.cloud.log.lock().unwrap().socket_auth_ok);

    let kds = r
        .link(Arc::new(TestSigner::new("kds-0004", 6)))
        .await
        .unwrap();
    let got: Arc<Mutex<Vec<Value>>> = Arc::new(Mutex::new(Vec::new()));
    let sink = Arc::clone(&got);
    let follow = tokio::spawn(async move {
        let on_event = move |text: String| {
            sink.lock()
                .unwrap()
                .push(serde_json::from_str(&text).unwrap());
        };
        let _ = kds.subscribe(&on_event).await;
    });
    assert!(eventually(|| r.hub.status().clients == 1).await);
    // The first frame says the cloud link is up.
    assert!(
        eventually(|| got
            .lock()
            .unwrap()
            .iter()
            .any(|e| e["type"] == "link" && e["cloud"] == "up"))
        .await
    );

    let _ = r.cloud.events.send(
        r#"42/orders,["order:created",{"id":"o-77","status":"pending","items":[{"name":"Dosa"}]}]"#
            .into(),
    );
    // An event the hub doesn't relay.
    let _ = r
        .cloud
        .events
        .send(r#"42/orders,["catalog:changed",{}]"#.into());
    assert!(
        eventually(|| got.lock().unwrap().iter().any(|e| e["type"] == "cloud"
            && e["event"] == "order:created"
            && e["data"]["id"] == "o-77"))
        .await,
        "the KDS got the order through the hub"
    );
    assert!(!got
        .lock()
        .unwrap()
        .iter()
        .any(|e| e["event"] == "catalog:changed"));
    follow.abort();
    r.finish().await;
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn reports_its_status_with_the_heartbeat() {
    let r = rig("it-status", false, true).await;
    assert!(eventually(|| !r.cloud.log.lock().unwrap().heartbeats.is_empty()).await);
    let hb = r.cloud.log.lock().unwrap().heartbeats[0].clone();
    assert_eq!(hb["running"], true);
    assert_eq!(hb["mdns"], false);
    assert_eq!(hb["clients"], 0);
    r.finish().await;
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn only_the_designated_hub_starts() {
    let not_hub = Arc::new(TestSigner::new("till-0002", 4));
    let hub = TestSigner::new("hub-pc-0001", 3);
    let (cloud, origin, task) = fake_cloud(
        &hub,
        vec![
            trusted(&hub, "kitchen", true, false),
            trusted(&not_hub, "counter", false, false),
        ],
    )
    .await;
    let (store, dir) = replica::tests::temp_store("it-nothub");
    let store = Arc::new(store);
    // The fake cloud only accepts the hub's own signature, so a till asking
    // gets 401 and has no cached list either: refused.
    let client = CloudClient::new(
        &origin,
        Arc::new(TestAuth {
            signer: not_hub.clone(),
        }),
    )
    .unwrap();
    let err = super::start(
        not_hub.clone(),
        client,
        store.clone() as Arc<dyn HubStore>,
        HubOptions {
            business_id: BIZ.into(),
            bind: Bind::Loopback(0),
            mdns: false,
            report_status: false,
            cloud_socket: false,
            timing: Default::default(),
        },
    )
    .await
    .err()
    .unwrap();
    assert!(err.code == "HUB_CLOUD_SIGNED_OUT" || err.code == "HUB_NOT_DESIGNATED");
    // With a cached list naming another hub: HUB_NOT_DESIGNATED.
    let raw = serde_json::to_vec(&*cloud.keys.lock().unwrap()).unwrap();
    replica::link_put_trust(store.as_ref(), BIZ, &raw, 1).unwrap();
    let client = CloudClient::new(
        &origin,
        Arc::new(TestAuth {
            signer: not_hub.clone(),
        }),
    )
    .unwrap();
    let err = super::start(
        not_hub,
        client,
        store.clone() as Arc<dyn HubStore>,
        HubOptions {
            business_id: BIZ.into(),
            bind: Bind::Loopback(0),
            mdns: false,
            report_status: false,
            cloud_socket: false,
            timing: Default::default(),
        },
    )
    .await
    .err()
    .unwrap();
    assert_eq!(err.code, "HUB_NOT_DESIGNATED");
    task.abort();
    store.close();
    let _ = std::fs::remove_dir_all(dir);
}
