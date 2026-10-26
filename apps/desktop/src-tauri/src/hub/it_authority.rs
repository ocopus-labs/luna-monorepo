//! LAN-02 partition drills (offline-write-brief §10.5, §15 "Hub"): a real hub
//! on loopback (axum + rustls + SQLCipher store + the embedded reducer), real
//! hub clients with the pinned key, and LAN-01's fake cloud behind a TCP
//! proxy that can cut the internet (every connection to the cloud refused
//! and the open ones dropped) and bring it back. Timings are shortened (the
//! takeover is 600 ms here, 40 s in the app); nothing binds a non-loopback
//! address.

use std::net::SocketAddr;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use base64::engine::general_purpose::URL_SAFE_NO_PAD;
use base64::Engine;
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use tokio::net::{TcpListener, TcpStream};
use tokio::task::JoinHandle;

use super::authority::Timing;
use super::client::HubLink;
use super::cloud::CloudClient;
use super::it::{eventually, fake_cloud, trusted, Cloud, TestAuth, BIZ};
use super::reducer::HubReducer;
use super::replica::{self, HubStore};
use super::signer::test_key::TestSigner;
use super::signer::HubSigner;
use super::{Bind, HubOptions, RunningHub};
use crate::store::Store;

// ── A cuttable internet ─────────────────────────────────────────────────

struct Proxy {
    addr: SocketAddr,
    cut: Arc<AtomicBool>,
    conns: Arc<Mutex<Vec<JoinHandle<()>>>>,
    task: JoinHandle<()>,
}

impl Proxy {
    async fn start(target: SocketAddr) -> Self {
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();
        let cut = Arc::new(AtomicBool::new(false));
        let conns: Arc<Mutex<Vec<JoinHandle<()>>>> = Arc::new(Mutex::new(Vec::new()));
        let (c2, k2) = (Arc::clone(&cut), Arc::clone(&conns));
        let task = tokio::spawn(async move {
            loop {
                let Ok((mut inbound, _)) = listener.accept().await else {
                    continue;
                };
                if c2.load(Ordering::SeqCst) {
                    drop(inbound); // the internet is down: refused
                    continue;
                }
                let handle = tokio::spawn(async move {
                    if let Ok(mut out) = TcpStream::connect(target).await {
                        let _ = tokio::io::copy_bidirectional(&mut inbound, &mut out).await;
                    }
                });
                k2.lock().unwrap().push(handle);
            }
        });
        Self {
            addr,
            cut,
            conns,
            task,
        }
    }

    fn cut(&self) {
        self.cut.store(true, Ordering::SeqCst);
        for c in self.conns.lock().unwrap().drain(..) {
            c.abort();
        }
    }

    fn restore(&self) {
        self.cut.store(false, Ordering::SeqCst);
    }
}

impl Drop for Proxy {
    fn drop(&mut self) {
        self.task.abort();
        for c in self.conns.lock().unwrap().drain(..) {
            c.abort();
        }
    }
}

// ── Signed commands, as a till's outbox makes them ──────────────────────

struct Till {
    signer: Arc<TestSigner>,
    seq: i64,
    prev: String,
    n: u32,
}

const GRANT: &str = "0192f3a1-7c00-7abc-8def-0000000000aa";

fn uuid(prefix: &str, n: u32) -> String {
    format!("0192f3a1-7c00-7abc-8def-{prefix}{n:010}")
}

impl Till {
    fn new(signer: Arc<TestSigner>) -> Self {
        Self {
            signer,
            seq: 0,
            prev: String::new(),
            n: 0,
        }
    }

    /// Mint, sign and chain the next command (canonical text from the domain runtime).
    fn cmd(&mut self, reducer: &HubReducer, kind: &str, payload: Value) -> Value {
        self.seq += 1;
        self.n += 1;
        let tag = match self.signer.device_id() {
            "till-a-0001" => "a1",
            "till-b-0002" => "b2",
            _ => "c3",
        };
        let mut c = json!({
            "v": 1,
            "id": uuid(tag, self.n),
            "businessId": BIZ,
            "deviceId": self.signer.device_id(),
            "seq": self.seq,
            "prevHash": self.prev,
            "actorUserId": "u-staff",
            "capturedAt": "2026-10-17T10:00:00.000Z",
            "clock": { "skewMs": 0, "highWater": "2026-10-17T10:00:00.000Z" },
            "grantId": GRANT,
            "menuRevision": 7,
            "kind": kind,
            "dependsOn": [],
            "payload": payload,
            "sig": "x",
        });
        let input = reducer.signing_input(&c.to_string()).unwrap();
        let sig = self.signer.sign_p256(input.as_bytes()).unwrap();
        c["sig"] = json!(URL_SAFE_NO_PAD.encode(sig));
        self.prev = hex(&Sha256::digest(input.as_bytes()));
        c
    }
}

fn hex(b: &[u8]) -> String {
    b.iter().map(|x| format!("{x:02x}")).collect()
}

fn batch(cmds: &[&Value]) -> Vec<u8> {
    let inner: Vec<String> = cmds.iter().map(|c| c.to_string()).collect();
    format!(r#"{{"commands":[{}]}}"#, inner.join(",")).into_bytes()
}

const ORDER: &str = "0192f3a1-7c00-7abc-8def-0d0000000001";
fn line(n: u32) -> String {
    uuid("1e", n)
}

fn create_payload(label: &str) -> Value {
    json!({
        "orderType": "dine_in",
        "tableId": "t-1",
        "tableNumber": "1",
        "items": [
            { "menuItemId": "m-tea", "name": "Tea", "quantity": 2, "basePrice": 20 },
            { "menuItemId": "m-dosa", "name": "Dosa", "quantity": 1, "basePrice": 120 }
        ],
        "offline": { "orderId": ORDER, "lineIds": [line(1), line(2)], "localRef": "A-0001", "callLabel": label }
    })
}

// ── Rig ─────────────────────────────────────────────────────────────────

const FAST: Timing = Timing {
    takeover: Duration::from_millis(600),
    probe: Duration::from_millis(100),
    drain_backoff_max: Duration::from_millis(300),
};

struct Rig {
    cloud: Cloud,
    cloud_task: JoinHandle<()>,
    proxy: Proxy,
    hub: Option<RunningHub>,
    hub_signer: Arc<TestSigner>,
    till_a: Arc<TestSigner>,
    till_b: Arc<TestSigner>,
    kds: Arc<TestSigner>,
    store: Arc<Store>,
    dir: std::path::PathBuf,
    reducer: HubReducer,
}

async fn start_hub(store: &Arc<Store>, hub_signer: &Arc<TestSigner>, origin: &str) -> RunningHub {
    let client = CloudClient::new(
        origin,
        Arc::new(TestAuth {
            signer: hub_signer.clone(),
        }),
    )
    .unwrap();
    super::start(
        hub_signer.clone(),
        client,
        store.clone() as Arc<dyn HubStore>,
        HubOptions {
            business_id: BIZ.into(),
            bind: Bind::Loopback(0),
            mdns: false,
            report_status: false,
            cloud_socket: false,
            timing: FAST,
        },
    )
    .await
    .unwrap()
}

impl Rig {
    async fn new(name: &str) -> Self {
        let hub_signer = Arc::new(TestSigner::new("hub-pc-0001", 3));
        let till_a = Arc::new(TestSigner::new("till-a-0001", 31));
        let till_b = Arc::new(TestSigner::new("till-b-0002", 32));
        let kds = Arc::new(TestSigner::new("kds-c-0003", 33));
        let devices = vec![
            trusted(&hub_signer, "counter", true, false),
            trusted(&till_a, "counter", false, false),
            trusted(&till_b, "counter", false, false),
            trusted(&kds, "kitchen", false, false),
        ];
        let (cloud, origin, cloud_task) = fake_cloud(&hub_signer, devices).await;
        let target: SocketAddr = origin.trim_start_matches("http://").parse().unwrap();
        let proxy = Proxy::start(target).await;
        let (store, dir) = replica::tests::temp_store(name);
        let store = Arc::new(store);
        let hub = start_hub(&store, &hub_signer, &format!("http://{}", proxy.addr)).await;
        let rig = Self {
            cloud,
            cloud_task,
            proxy,
            hub: Some(hub),
            hub_signer,
            till_a,
            till_b,
            kds,
            store,
            dir,
            reducer: HubReducer::new().unwrap(),
        };
        // The hub saw the cloud and fetched the menu.
        assert!(eventually(|| rig.status().cloud_down_since.is_none()).await);
        assert!(
            eventually(|| replica::state_get(rig.store.as_ref(), BIZ, "menu")
                .unwrap()
                .is_some())
            .await
        );
        rig
    }

    fn hub(&self) -> &RunningHub {
        self.hub.as_ref().unwrap()
    }

    fn status(&self) -> super::HubStatus {
        self.hub().status()
    }

    async fn link(&self, signer: &Arc<TestSigner>) -> HubLink {
        HubLink::connect(
            self.hub().addresses[0],
            BIZ,
            self.hub_signer.device_id(),
            self.hub_signer.spki_der(),
            signer.clone(),
        )
        .await
        .unwrap()
    }

    async fn wait_for(&self, authority: &str, within: Duration) -> bool {
        let until = Instant::now() + within;
        while Instant::now() < until {
            if self.status().authority == authority {
                return true;
            }
            tokio::time::sleep(Duration::from_millis(20)).await;
        }
        false
    }

    fn replica_order(&self, id: &str) -> Option<Value> {
        replica::replica_get(self.store.as_ref(), BIZ, "order", id)
            .unwrap()
            .and_then(|r| r.data)
    }

    async fn finish(mut self) {
        if let Some(h) = self.hub.take() {
            h.stop().await;
        }
        self.cloud_task.abort();
        self.store.close();
        let _ = std::fs::remove_dir_all(&self.dir);
    }
}

/// A KDS following the hub's WebSocket, keeping every event.
fn follow(link: HubLink) -> (Arc<Mutex<Vec<Value>>>, JoinHandle<()>) {
    let got: Arc<Mutex<Vec<Value>>> = Arc::new(Mutex::new(Vec::new()));
    let sink = Arc::clone(&got);
    let task = tokio::spawn(async move {
        let on_event = move |text: String| {
            if let Ok(v) = serde_json::from_str(&text) {
                sink.lock().unwrap().push(v);
            }
        };
        let _ = link.subscribe(&on_event).await;
    });
    (got, task)
}

async fn send(link: &HubLink, cmds: &[&Value]) -> (u16, Value) {
    let (status, body) = link.send_commands(batch(cmds)).await.unwrap();
    (status, serde_json::from_slice(&body).unwrap_or(Value::Null))
}

fn held(answer: &Value, n: usize) -> bool {
    answer["results"]
        .as_array()
        .is_some_and(|r| r.len() == n && r.iter().all(|x| x["outcome"] == "held"))
        && answer["hub"]["authority"] != "cloud"
}

// ── Drills ──────────────────────────────────────────────────────────────

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn takes_over_after_the_threshold_and_takes_back_released_commands() {
    let r = Rig::new("auth-takeover").await;
    assert_eq!(r.status().authority, "cloud");
    let a = r.link(&r.till_a).await;
    let mut till = Till::new(r.till_a.clone());
    // Online the hub relays at once and labels are the tills' own.
    let (status, _) = a.label("2026-10-17").await.unwrap();
    assert_eq!(status, 409);

    let cut_at = Instant::now();
    r.proxy.cut();
    // Inside the threshold: still relaying; the cloud's silence releases the
    // batch back to the till (LAN-01 behaviour).
    let create = till.cmd(&r.reducer, "order.create", create_payload("A1"));
    let (status, _) = send(&a, &[&create]).await;
    assert_eq!(status, 503);
    assert_eq!(r.status().authority, "cloud");

    assert!(r.wait_for("hub", Duration::from_secs(5)).await);
    assert!(cut_at.elapsed() >= FAST.takeover);
    let (_, hello) = a.state().await.unwrap();
    assert!(!hello.is_empty());

    // The till sends the released command again: now the hub holds it.
    let (status, answer) = send(&a, &[&create]).await;
    assert_eq!(status, 202, "{answer}");
    assert!(held(&answer, 1));
    assert_eq!(
        replica::outbox_counts(r.store.as_ref(), BIZ).unwrap(),
        vec![("queued".to_string(), 1)]
    );
    // Held commands count as unsent on the hub PC (a wipe warns).
    assert_eq!(r.store.unsynced().unwrap(), 1);
    assert_eq!(r.status().queued, 1);
    r.finish().await;
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn serialises_the_tills_fans_out_and_hands_out_outlet_labels() {
    let r = Rig::new("auth-serial").await;
    r.proxy.cut();
    assert!(r.wait_for("hub", Duration::from_secs(5)).await);
    let a = r.link(&r.till_a).await;
    let b = r.link(&r.till_b).await;
    let (events, follow_task) = follow(r.link(&r.kds).await);
    assert!(eventually(|| r.status().clients == 1).await);
    let (mut ta, mut tb, mut tk) = (
        Till::new(r.till_a.clone()),
        Till::new(r.till_b.clone()),
        Till::new(r.kds.clone()),
    );

    // Outlet-wide labels: one sequence across the tills.
    let label = |link: &HubLink| {
        let link = link.clone();
        async move {
            let (s, body) = link.label("2026-10-17").await.unwrap();
            assert_eq!(s, 200);
            serde_json::from_slice::<Value>(&body).unwrap()["callLabel"]
                .as_str()
                .unwrap()
                .to_owned()
        }
    };
    assert_eq!(label(&a).await, "H1");
    assert_eq!(label(&b).await, "H2");
    assert_eq!(label(&a).await, "H3");

    let create = ta.cmd(&r.reducer, "order.create", create_payload("H1"));
    let round = tb.cmd(
        &r.reducer,
        "order.addItems",
        json!({ "orderId": ORDER, "items": [{ "menuItemId": "m-water", "name": "Water", "quantity": 1, "basePrice": 15 }], "offline": { "lineIds": [line(3)] } }),
    );
    let void_a = ta.cmd(
        &r.reducer,
        "order.voidItem",
        json!({ "orderId": ORDER, "itemId": line(2), "reason": "customer_changed_mind" }),
    );
    let void_b = tb.cmd(
        &r.reducer,
        "order.voidItem",
        json!({ "orderId": ORDER, "itemId": line(2), "reason": "customer_changed_mind" }),
    );
    let bump = tk.cmd(
        &r.reducer,
        "kds.itemStatus",
        json!({ "orderId": ORDER, "itemIds": [line(1)], "status": "ready" }),
    );
    for (link, c) in [(&a, &create), (&b, &round), (&a, &void_a), (&b, &void_b)] {
        let (status, answer) = send(link, &[c]).await;
        assert_eq!(status, 202);
        assert!(held(&answer, 1));
    }
    let kds_link = r.link(&r.kds).await;
    let (status, _) = send(&kds_link, &[&bump]).await;
    assert_eq!(status, 202);

    // The replica: one order, both tills' lines, the line voided once, the bump.
    let order = r.replica_order(ORDER).unwrap();
    let items = order["items"].as_array().unwrap();
    let statuses: Vec<(&str, &str)> = items
        .iter()
        .map(|i| (i["name"].as_str().unwrap(), i["status"].as_str().unwrap()))
        .collect();
    assert_eq!(
        statuses,
        vec![("Tea", "ready"), ("Dosa", "cancelled"), ("Water", "ready")]
    );
    assert_eq!(order["callLabel"], "H1");
    assert_eq!(order["offlineRef"], "A-0001");
    // Tea 40 + water 15 (the dosa voided) + 10 % service + 5 % tax.
    assert_eq!(order["pricing"]["subtotal"], json!(55));

    // The kitchen got every change, and nothing for the second void.
    assert!(
        eventually(|| events
            .lock()
            .unwrap()
            .iter()
            .filter(|e| e["type"] == "hub")
            .count()
            >= 4)
        .await
    );
    tokio::time::sleep(Duration::from_millis(200)).await;
    let hub_events: Vec<Value> = events
        .lock()
        .unwrap()
        .iter()
        .filter(|e| e["type"] == "hub")
        .cloned()
        .collect();
    assert_eq!(hub_events.len(), 4, "{hub_events:?}");
    assert_eq!(hub_events[0]["event"], "order:created");
    assert!(hub_events[1..]
        .iter()
        .all(|e| e["event"] == "order:updated"));
    // It heard the authority too (on connect and on every change).
    assert!(events
        .lock()
        .unwrap()
        .iter()
        .any(|e| e["type"] == "authority" && e["authority"] == "hub"));

    // The state LAN clients read has the hub's copy.
    let (s, state) = a.state().await.unwrap();
    assert_eq!(s, 200);
    let state: Value = serde_json::from_slice(&state).unwrap();
    assert!(state["rows"]
        .as_array()
        .unwrap()
        .iter()
        .any(|row| row["entityId"] == ORDER));
    assert_eq!(r.status().queued, 5);
    follow_task.abort();
    r.finish().await;
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn drains_in_arrival_order_before_handing_back() {
    let r = Rig::new("auth-drain").await;
    r.proxy.cut();
    assert!(r.wait_for("hub", Duration::from_secs(5)).await);
    let a = r.link(&r.till_a).await;
    let b = r.link(&r.till_b).await;
    let (events, follow_task) = follow(r.link(&r.kds).await);
    let (mut ta, mut tb) = (Till::new(r.till_a.clone()), Till::new(r.till_b.clone()));
    let create = ta.cmd(&r.reducer, "order.create", create_payload("H1"));
    let round = tb.cmd(
        &r.reducer,
        "order.addItems",
        json!({ "orderId": ORDER, "items": [{ "menuItemId": "m-tea", "name": "Tea", "quantity": 1, "basePrice": 20 }], "offline": { "lineIds": [line(3)] } }),
    );
    let kot = ta.cmd(&r.reducer, "order.kot", json!({ "orderId": ORDER }));
    assert_eq!(send(&a, &[&create]).await.0, 202);
    assert_eq!(send(&b, &[&round]).await.0, 202);
    assert_eq!(send(&a, &[&kot]).await.0, 202);

    // The cloud is back, but defers the KOT for now: the hub keeps draining
    // and new commands still queue behind the outbox.
    r.cloud
        .defer
        .lock()
        .unwrap()
        .insert(kot["id"].as_str().unwrap().to_owned());
    r.proxy.restore();
    assert!(r.wait_for("draining", Duration::from_secs(5)).await);
    assert!(
        eventually(|| r.cloud.log.lock().unwrap().applied.len() == 2).await,
        "the create and the round drained"
    );
    let late = tb.cmd(
        &r.reducer,
        "order.status",
        json!({ "orderId": ORDER, "status": "serving" }),
    );
    let (status, answer) = send(&b, &[&late]).await;
    assert_eq!(status, 202, "still the hub's while it drains");
    assert_eq!(answer["hub"]["authority"], "draining");
    assert_eq!(r.status().authority, "draining");

    r.cloud.defer.lock().unwrap().clear();
    assert!(r.wait_for("cloud", Duration::from_secs(5)).await);
    {
        let log = r.cloud.log.lock().unwrap();
        let ids = |c: &Value| c["id"].as_str().unwrap().to_owned();
        assert_eq!(
            log.applied_order,
            vec![ids(&create), ids(&round), ids(&kot), ids(&late)],
            "arrival order"
        );
        assert!(log
            .sync_bodies
            .iter()
            .all(|b| b.starts_with(r#"{"via":"hub-pc-0001","commands":["#)));
        // At most 50 a batch.
        assert!(log
            .sync_bodies
            .iter()
            .all(|b| b.matches("\"seq\":").count() <= 50));
    }
    assert_eq!(r.status().queued, 0);
    let mut counts = replica::outbox_counts(r.store.as_ref(), BIZ).unwrap();
    counts.sort();
    assert_eq!(counts, vec![("forwarded".to_string(), 4)]);
    // The hub's own copy of an order the cloud's feed doesn't have (here the
    // fake feed is empty: as if the cloud refused the create) is dropped once
    // the replica has caught up, so LAN clients don't keep a phantom ticket.
    assert!(r.replica_order(ORDER).is_none());
    // Tills heard "drained": the authority went back to the cloud.
    assert!(
        eventually(|| events
            .lock()
            .unwrap()
            .iter()
            .any(|e| e["type"] == "authority" && e["authority"] == "cloud"))
        .await
    );
    // And the relay is back to LAN-01: forwarded at once, 200.
    let mut tc = Till::new(r.till_a.clone());
    tc.seq = ta.seq;
    tc.prev = ta.prev.clone();
    tc.n = 50;
    let next = tc.cmd(
        &r.reducer,
        "order.kot",
        json!({ "orderId": ORDER, "reprint": true }),
    );
    assert_eq!(send(&a, &[&next]).await.0, 200);
    follow_task.abort();
    r.finish().await;
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn the_hub_dies_mid_outage_returns_and_nothing_is_duplicated() {
    let mut r = Rig::new("auth-die").await;
    r.proxy.cut();
    assert!(r.wait_for("hub", Duration::from_secs(5)).await);
    let a = r.link(&r.till_a).await;
    let mut ta = Till::new(r.till_a.clone());
    let create = ta.cmd(&r.reducer, "order.create", create_payload("H1"));
    let round = ta.cmd(
        &r.reducer,
        "order.addItems",
        json!({ "orderId": ORDER, "items": [{ "menuItemId": "m-tea", "name": "Tea", "quantity": 1, "basePrice": 20 }], "offline": { "lineIds": [line(3)] } }),
    );
    assert_eq!(send(&a, &[&create, &round]).await.0, 202);

    // The hub dies. The till runs on its own (its own outbox, device labels).
    r.hub.take().unwrap().stop().await;
    let own = ta.cmd(&r.reducer, "order.kot", json!({ "orderId": ORDER }));

    // The hub comes back, the internet still down: it is authority at once
    // (it still holds commands) and nothing it held was lost.
    let origin = format!("http://{}", r.proxy.addr);
    r.hub = Some(start_hub(&r.store, &r.hub_signer, &origin).await);
    assert_eq!(r.status().authority, "hub");
    assert_eq!(r.status().queued, 2);
    // The till re-offers what the hub held, plus what it took on its own.
    let a = r.link(&r.till_a).await;
    let (status, answer) = send(&a, &[&create, &round, &own]).await;
    assert_eq!(status, 202);
    assert!(held(&answer, 3));
    assert_eq!(r.status().queued, 3);
    // The re-offered round didn't add its line twice.
    let order = r.replica_order(ORDER).unwrap();
    assert_eq!(order["items"].as_array().unwrap().len(), 3);

    // Meanwhile the till itself reached the cloud first with the create
    // (the server dedupes by command id): the hub's copy comes back replayed.
    r.cloud
        .log
        .lock()
        .unwrap()
        .applied
        .insert(create["id"].as_str().unwrap().to_owned());
    r.proxy.restore();
    assert!(r.wait_for("cloud", Duration::from_secs(5)).await);
    {
        let log = r.cloud.log.lock().unwrap();
        let ids: std::collections::HashSet<_> = log.applied.iter().cloned().collect();
        assert_eq!(ids.len(), 3, "each command applied once");
        let mut seen = std::collections::HashSet::new();
        assert!(
            log.applied_order.iter().all(|id| seen.insert(id.clone())),
            "no command applied twice"
        );
    }
    r.finish().await;
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn refuses_a_batch_whose_capture_signature_does_not_verify() {
    let r = Rig::new("auth-sig").await;
    r.proxy.cut();
    assert!(r.wait_for("hub", Duration::from_secs(5)).await);
    let a = r.link(&r.till_a).await;
    // Signed with till B's key but claiming till A.
    let mut forged = Till::new(Arc::new(TestSigner::new("till-a-0001", 32)));
    let c = forged.cmd(&r.reducer, "order.create", create_payload("H1"));
    let (status, answer) = send(&a, &[&c]).await;
    assert_eq!(status, 400, "{answer}");
    assert_eq!(answer["code"], "HUB_BATCH_INVALID");
    assert!(replica::outbox_counts(r.store.as_ref(), BIZ)
        .unwrap()
        .is_empty());
    assert!(r.replica_order(ORDER).is_none());
    r.finish().await;
}

// ── RX-18: the hub fetches menu deltas ──────────────────────────────────

/// The parity fixture's menu (what the fake cloud's `GET …/menu` serves).
fn parity_menu() -> Value {
    let fixture: Value = serde_json::from_str(include_str!(
        "../../../../../packages/domain/test/fixtures/hub-runtime-parity.json"
    ))
    .unwrap();
    fixture["menu"].clone()
}

fn menu_delta(since: i64, revision: i64, items: Vec<Value>) -> Value {
    let menu = parity_menu();
    json!({
        "full": false,
        "since": since,
        "revision": revision,
        "items": items,
        "removedItemIds": [],
        "categories": menu["categories"].clone(),
        "modifierGroups": [],
        "groups": [],
    })
}

fn stored_menu(rig: &Rig) -> Value {
    let bytes = replica::state_get(rig.store.as_ref(), BIZ, "menu")
        .unwrap()
        .unwrap();
    serde_json::from_slice(&bytes).unwrap()
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn refreshes_the_menu_by_delta_and_resyncs_on_a_gap() {
    let rig = Rig::new("rx18-menu-delta").await;
    let core = &rig.hub().core;
    // Started with nothing saved: one full read.
    assert!(eventually(|| rig.status().menu_last_sync.as_deref() == Some("full")).await);
    assert_eq!(rig.status().menu_revision, Some(7));
    let full_reads = rig.cloud.log.lock().unwrap().menu_reads;
    assert_eq!(full_reads, 1);

    // An empty delta at 7 adds the empty collections once, then nothing moves.
    *rig.cloud.menu_changes.lock().unwrap() = Some(menu_delta(7, 7, vec![]));
    super::authority::refresh_context(core).await.unwrap();
    assert_eq!(rig.status().menu_last_sync.as_deref(), Some("delta"));
    super::authority::refresh_context(core).await.unwrap();
    assert_eq!(rig.status().menu_last_sync.as_deref(), Some("unchanged"));

    // A price edit: only the changed item comes, the hub stores and prices it.
    let mut tea = parity_menu()["items"]
        .as_array()
        .unwrap()
        .iter()
        .find(|i| i["id"] == "m-tea")
        .unwrap()
        .clone();
    tea["price"] = json!(25);
    *rig.cloud.menu_changes.lock().unwrap() = Some(menu_delta(7, 8, vec![tea]));
    super::authority::refresh_context(core).await.unwrap();
    let st = rig.status();
    assert_eq!(st.menu_last_sync.as_deref(), Some("delta"));
    assert_eq!(st.menu_revision, Some(8));
    let menu = stored_menu(&rig);
    assert_eq!(menu["revision"], 8);
    let stored_tea = menu["items"]
        .as_array()
        .unwrap()
        .iter()
        .find(|i| i["id"] == "m-tea")
        .unwrap()
        .clone();
    assert_eq!(stored_tea["price"], 25);
    // STAFF projection on the folded item too.
    assert!(stored_tea.get("foodCost").is_none());
    assert_eq!(rig.cloud.log.lock().unwrap().menu_reads, full_reads);

    // A delta that doesn't start at 8 is a gap: the whole menu again.
    super::authority::refresh_context(core).await.unwrap();
    let st = rig.status();
    assert_eq!(st.menu_last_sync.as_deref(), Some("resync:gap"));
    assert_eq!(st.menu_revision, Some(7));
    assert_eq!(st.menu_resyncs, 1);
    assert_eq!(rig.cloud.log.lock().unwrap().menu_reads, full_reads + 1);

    // The server can't say (full), and an API without the route (404).
    *rig.cloud.menu_changes.lock().unwrap() =
        Some(json!({ "full": true, "since": 7, "revision": 9 }));
    super::authority::refresh_context(core).await.unwrap();
    assert_eq!(rig.status().menu_last_sync.as_deref(), Some("resync:full"));
    *rig.cloud.menu_changes.lock().unwrap() = None;
    super::authority::refresh_context(core).await.unwrap();
    assert_eq!(rig.status().menu_last_sync.as_deref(), Some("resync:error"));
    assert_eq!(rig.status().menu_resyncs, 3);
    let sinces = rig.cloud.log.lock().unwrap().menu_change_sinces.clone();
    assert_eq!(sinces, ["7", "7", "7", "8", "7", "7"]);

    // A catalog change in the feed: the hub fetches the delta without
    // waiting for the 5-minute refresh.
    *rig.cloud.menu_changes.lock().unwrap() = Some(menu_delta(7, 7, vec![]));
    let at = rig.status().menu_at;
    rig.cloud.changes.lock().unwrap().push(json!({
        "entity": "menu", "entityId": "menu", "op": "upsert", "version": 7
    }));
    core.replica_kick.notify_one();
    assert!(eventually(|| rig.status().menu_at != at).await);
    rig.finish().await;
}

/// What the hub's reducer prices the parity fixture's first command at.
fn priced(reducer: &HubReducer) -> Value {
    let fixture: Value = serde_json::from_str(include_str!(
        "../../../../../packages/domain/test/fixtures/hub-runtime-parity.json"
    ))
    .unwrap();
    let cmd = fixture["commands"][0].to_string();
    Value::Object(reducer.apply(&serde_json::Map::new(), &cmd).unwrap().orders)
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_new_kit_reaches_pricing_even_when_the_menu_refresh_fails() {
    let rig = Rig::new("rx18-kit").await;
    let core = &rig.hub().core;
    assert!(eventually(|| rig.status().menu_last_sync.as_deref() == Some("full")).await);
    let menu = stored_menu(&rig).to_string();
    let mut k2: Value = serde_json::from_str::<Value>(include_str!(
        "../../../../../packages/domain/test/fixtures/hub-runtime-parity.json"
    ))
    .unwrap()["kit"]
        .clone();
    k2["serviceChargeRate"] = json!(20);
    k2["flatRate"] = json!(18);
    let want = HubReducer::new().unwrap();
    want.set_context(&menu, &k2.to_string()).unwrap();
    let before = priced(&core.reducer);
    assert_ne!(before, priced(&want));

    // The kit moves; the menu answer is a gap and the full menu is down.
    *rig.cloud.kit.lock().unwrap() = Some(k2.clone());
    *rig.cloud.menu_changes.lock().unwrap() = Some(menu_delta(3, 9, vec![]));
    rig.cloud.menu_down.store(true, Ordering::SeqCst);
    assert!(super::authority::refresh_context(core).await.is_err());
    // Priced with the new kit already, and saved for a restart.
    assert_eq!(priced(&core.reducer), priced(&want));
    let saved = replica::state_get(rig.store.as_ref(), BIZ, "pricing")
        .unwrap()
        .unwrap();
    assert_eq!(serde_json::from_slice::<Value>(&saved).unwrap(), k2);

    // Next pass: nothing changed in the menu; still the new kit.
    rig.cloud.menu_down.store(false, Ordering::SeqCst);
    *rig.cloud.menu_changes.lock().unwrap() = Some(menu_delta(7, 7, vec![]));
    super::authority::refresh_context(core).await.unwrap();
    super::authority::refresh_context(core).await.unwrap();
    assert_eq!(rig.status().menu_last_sync.as_deref(), Some("unchanged"));
    assert_eq!(priced(&core.reducer), priced(&want));

    // A delta folded in keeps the new kit too.
    let mut tea = parity_menu()["items"]
        .as_array()
        .unwrap()
        .iter()
        .find(|i| i["id"] == "m-tea")
        .unwrap()
        .clone();
    tea["price"] = json!(25);
    *rig.cloud.menu_changes.lock().unwrap() = Some(menu_delta(7, 8, vec![tea]));
    super::authority::refresh_context(core).await.unwrap();
    assert_eq!(rig.status().menu_last_sync.as_deref(), Some("delta"));
    let want8 = HubReducer::new().unwrap();
    want8
        .set_context(&stored_menu(&rig).to_string(), &k2.to_string())
        .unwrap();
    assert_eq!(priced(&core.reducer), priced(&want8));
    rig.finish().await;
}
