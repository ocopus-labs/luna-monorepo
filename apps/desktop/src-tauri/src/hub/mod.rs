//! The outlet LAN hub (LAN-01, offline-write-brief §10, tauri-offline-brief
//! §3.9): one wired Windows app per business, designated by a manager in
//! Settings › Devices, always on.
//!
//! Online (this item) it:
//! - **relays tills' outbox commands** to the cloud at once, each keeping its
//!   own capture signature, inside a `via: <hub device id>` envelope; the
//!   server dedupes by command id, so a command sent directly and via the
//!   hub applies once (`server::commands`);
//! - **relays cloud order/KDS events** from its own `/orders` socket to LAN
//!   clients over WebSocket (`socketio`, `server::relay`);
//! - **keeps the outlet replica warm** from `GET …/pos/changes?view=staff`
//!   in its SQLCipher store, served as `/hub/v1/state` and `/changes`.
//!
//! Trust comes from the cloud registry (`devices/keys`): the hub accepts
//! only signed requests from active devices of the business, and tills pin
//! the hub's registered key (its TLS key is its CNG device key, `tls`).
//! Authority and failover (the 40 s takeover, drain and handback) are
//! LAN-02; the durable hub outbox they need is already here (`replica`).

pub mod client;
pub mod cloud;
pub mod mdns;
pub mod net;
pub mod replica;
pub mod server;
pub mod signer;
pub mod socketio;
pub mod tls;
pub mod trust;

#[cfg(test)]
mod it;
#[cfg(test)]
mod it_real;

use std::collections::HashSet;
use std::net::{Ipv4Addr, SocketAddr};
use std::sync::atomic::{AtomicBool, AtomicI64, AtomicU64, AtomicUsize, Ordering};
use std::sync::{Arc, Mutex, RwLock};
use std::time::Duration;

use serde::Serialize;
use serde_json::json;
use tokio::net::TcpListener;
use tokio::sync::{broadcast, watch, Notify};
use tokio::task::JoinHandle;

use self::cloud::{Changes, CloudClient};
use self::replica::HubStore;
use self::signer::{now_ms, HubSigner};
use self::trust::{KeysResponse, TrustList};
use crate::error::{CmdError, CmdResult};

/// The hub's port (`HUB_PORT` in @ocopus/domain).
pub const HUB_PORT: u16 = 47800;
/// Every hub route lives under this prefix (`HUB_API_PREFIX`).
pub const API_PREFIX: &str = "/hub/v1";
/// Most commands per relayed batch (the API's limit).
pub const MAX_BATCH: usize = 50;
/// The cloud socket events relayed to the LAN (`HUB_RELAYED_EVENTS`).
pub const RELAYED_EVENTS: &[&str] = &[
    "order:created",
    "order:updated",
    "item:status",
    "order:completed",
    "table:updated",
    "catalog:stock_state",
];

const KEYS_REFRESH: Duration = Duration::from_secs(60);
const STATUS_REPORT: Duration = Duration::from_secs(60);
const REPLICA_POLL: Duration = Duration::from_secs(30);
/// How long forwarded/released relay records stay on the hub PC.
const OUTBOX_KEEP_MS: i64 = 24 * 3_600_000;

/// Everything the hub's handlers and loops share.
pub struct HubCore {
    pub business_id: String,
    pub signer: Arc<dyn HubSigner>,
    pub cloud: CloudClient,
    store: Arc<dyn HubStore>,
    pub trust: RwLock<TrustList>,
    /// Still the designated hub (per the last `devices/keys`).
    pub designated: AtomicBool,
    /// Serialised `HubEvent`s for LAN clients.
    pub events: broadcast::Sender<String>,
    pub clients: AtomicUsize,
    pub relayed: AtomicU64,
    pub cloud_up: AtomicBool,
    pub mdns_up: AtomicBool,
    pub hub_seq: AtomicI64,
    pub replica_at: Mutex<Option<i64>>,
    /// Where it listens (`192.168.1.20:47800`).
    pub addresses: Mutex<Vec<String>>,
    pub replica_kick: Notify,
    /// One catch-up at a time: a second waits and starts from the cursor
    /// the first stored (never the same page twice).
    catching_up: tokio::sync::Mutex<()>,
    pub shutdown: watch::Receiver<bool>,
}

impl HubCore {
    /// A store call (SQLCipher; milliseconds).
    pub fn with_store<T>(&self, f: impl FnOnce(&dyn HubStore) -> CmdResult<T>) -> CmdResult<T> {
        f(self.store.as_ref())
    }

    fn broadcast(&self, event: String) {
        let _ = self.events.send(event);
    }

    pub fn status(&self) -> HubStatus {
        HubStatus {
            running: !*self.shutdown.borrow(),
            designated: self.designated.load(Ordering::SeqCst),
            clients: self.clients.load(Ordering::SeqCst),
            relayed: self.relayed.load(Ordering::SeqCst),
            cloud: self.cloud_up.load(Ordering::SeqCst),
            mdns: self.mdns_up.load(Ordering::SeqCst),
            hub_seq: self.hub_seq.load(Ordering::SeqCst),
            replica_at: *self.replica_at.lock().unwrap(),
            addresses: self.addresses.lock().unwrap().clone(),
        }
    }
}

/// What the page (Settings › Devices on the hub PC) and the heartbeat show.
#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct HubStatus {
    pub running: bool,
    pub designated: bool,
    pub clients: usize,
    pub relayed: u64,
    pub cloud: bool,
    pub mdns: bool,
    pub hub_seq: i64,
    /// Unix ms the replica last caught up.
    pub replica_at: Option<i64>,
    pub addresses: Vec<String>,
}

fn iso(ms: i64) -> String {
    // RFC 3339 in UTC without a date crate: days from the epoch (civil).
    let secs = ms.div_euclid(1000);
    let millis = ms.rem_euclid(1000);
    let days = secs.div_euclid(86_400);
    let rem = secs.rem_euclid(86_400);
    let (h, m, s) = (rem / 3600, (rem % 3600) / 60, rem % 60);
    let z = days + 719_468;
    let era = z.div_euclid(146_097);
    let doe = z.rem_euclid(146_097);
    let yoe = (doe - doe / 1460 + doe / 36_524 - doe / 146_096) / 365;
    let y = yoe + era * 400;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let d = doy - (153 * mp + 2) / 5 + 1;
    let mo = if mp < 10 { mp + 3 } else { mp - 9 };
    let y = if mo <= 2 { y + 1 } else { y };
    format!("{y:04}-{mo:02}-{d:02}T{h:02}:{m:02}:{s:02}.{millis:03}Z")
}

impl HubStatus {
    /// The heartbeat's `hub` field (`HubStatusReportDto`).
    pub fn report(&self) -> serde_json::Value {
        json!({
            "running": self.running,
            "clients": self.clients.min(1000),
            "replicaAt": self.replica_at.map(iso),
            "mdns": self.mdns,
            "relayed": self.relayed.min(2_000_000_000),
        })
    }
}

/// Where the hub listens.
#[derive(Debug, Clone, Copy)]
pub enum Bind {
    /// Every private IPv4 interface on this port (the app).
    Private(u16),
    /// 127.0.0.1 only, port 0 = any (tests).
    #[cfg_attr(not(test), allow(dead_code))]
    Loopback(u16),
}

pub struct HubOptions {
    pub business_id: String,
    pub bind: Bind,
    pub mdns: bool,
    pub report_status: bool,
    /// Follow the cloud socket (off in tests that drive events directly).
    pub cloud_socket: bool,
}

/// A running hub. Dropping it without `stop` leaves the tasks to end when
/// the shutdown signal goes (it is sent on drop).
pub struct RunningHub {
    pub core: Arc<HubCore>,
    shutdown: watch::Sender<bool>,
    #[cfg_attr(not(test), allow(dead_code))]
    pub addresses: Vec<SocketAddr>,
    _mdns: Option<mdns::Advert>,
    tasks: Vec<JoinHandle<()>>,
}

impl RunningHub {
    pub fn status(&self) -> HubStatus {
        self.core.status()
    }

    pub async fn stop(mut self) {
        let _ = self.shutdown.send(true);
        for t in self.tasks.drain(..) {
            let _ = tokio::time::timeout(Duration::from_secs(2), t).await;
        }
    }
}

impl Drop for RunningHub {
    fn drop(&mut self) {
        let _ = self.shutdown.send(true);
    }
}

/// The trust list: fresh from the cloud (and cached), else the cached copy.
async fn load_trust(
    cloud: &CloudClient,
    store: &dyn HubStore,
    business_id: &str,
) -> CmdResult<KeysResponse> {
    match cloud.device_keys(business_id).await {
        Ok(keys) => {
            if let Ok(raw) = serde_json::to_vec(&keys) {
                let _ = replica::link_put_trust(store, business_id, &raw, now_ms());
            }
            Ok(keys)
        }
        Err(e) => {
            let cached = replica::link(store, business_id)?
                .trust
                .and_then(|raw| serde_json::from_slice::<KeysResponse>(&raw).ok());
            cached.ok_or(e)
        }
    }
}

async fn bind_all(bind: Bind) -> CmdResult<Vec<(TcpListener, SocketAddr)>> {
    let addrs: Vec<SocketAddr> = match bind {
        Bind::Loopback(port) => vec![SocketAddr::from((Ipv4Addr::LOCALHOST, port))],
        Bind::Private(port) => net::private_addresses()
            .into_iter()
            .map(|ip| SocketAddr::from((ip, port)))
            .collect(),
    };
    if addrs.is_empty() {
        return Err(CmdError::new(
            "HUB_NO_NETWORK",
            "This PC isn't on a private network, so the hub can't start.",
        ));
    }
    let mut out = Vec::new();
    for addr in addrs {
        if let Ok(listener) = TcpListener::bind(addr).await {
            let local = listener.local_addr().unwrap_or(addr);
            out.push((listener, local));
        }
    }
    if out.is_empty() {
        return Err(CmdError::new(
            "HUB_PORT_BUSY",
            "Port 47800 is in use on this PC, so the hub can't start.",
        ));
    }
    Ok(out)
}

/// Catch the replica up with the change feed (every page until `more` is
/// false). A 410 clears it and starts again from the oldest kept change.
pub async fn catch_up(core: &HubCore) -> CmdResult<usize> {
    let _one = core.catching_up.lock().await;
    let store = Arc::clone(&core.store);
    let business = core.business_id.clone();
    let mut cursor = match replica::meta(store.as_ref(), &business)?.and_then(|m| m.cursor) {
        Some(c) => c,
        None => core.cloud.min_cursor(&business).await?,
    };
    let mut applied = 0usize;
    for _ in 0..200 {
        match core.cloud.changes(&business, &cursor).await? {
            Changes::Page(page) => {
                let seq = replica::apply_changes(store.as_ref(), &business, &page, now_ms())?;
                core.hub_seq.store(seq, Ordering::SeqCst);
                applied += page.changes.len();
                if !page.changes.is_empty() {
                    core.broadcast(json!({ "type": "replica", "hubSeq": seq }).to_string());
                }
                cursor = page.cursor;
                if !page.more {
                    break;
                }
            }
            Changes::Expired => {
                replica::clear(store.as_ref(), &business)?;
                cursor = core.cloud.min_cursor(&business).await?;
            }
        }
    }
    *core.replica_at.lock().unwrap() = Some(now_ms());
    Ok(applied)
}

/// Start the hub for `business_id`. Refused unless this device is the
/// business's designated hub in `devices/keys`.
pub async fn start(
    signer: Arc<dyn HubSigner>,
    cloud: CloudClient,
    store: Arc<dyn HubStore>,
    opts: HubOptions,
) -> CmdResult<RunningHub> {
    let keys = load_trust(&cloud, store.as_ref(), &opts.business_id).await?;
    let trust = TrustList::new(&opts.business_id, &keys);
    if trust.hub_device_id() != Some(signer.device_id()) {
        return Err(CmdError::new(
            "HUB_NOT_DESIGNATED",
            "This PC isn't the hub. A manager makes it the hub in Settings › Devices.",
        ));
    }
    let tls = tls::server_config(Arc::clone(&signer))?;
    let listeners = bind_all(opts.bind).await?;
    let (shutdown_tx, shutdown_rx) = watch::channel(false);
    let (events, _) = broadcast::channel(512);
    let hub_seq = replica::meta(store.as_ref(), &opts.business_id)?.map_or(0, |m| m.hub_seq);
    let core = Arc::new(HubCore {
        business_id: opts.business_id.clone(),
        signer: Arc::clone(&signer),
        cloud,
        store,
        trust: RwLock::new(trust),
        designated: AtomicBool::new(true),
        events,
        clients: AtomicUsize::new(0),
        relayed: AtomicU64::new(0),
        cloud_up: AtomicBool::new(false),
        mdns_up: AtomicBool::new(false),
        hub_seq: AtomicI64::new(hub_seq),
        replica_at: Mutex::new(None),
        addresses: Mutex::new(listeners.iter().map(|(_, a)| a.to_string()).collect()),
        replica_kick: Notify::new(),
        catching_up: tokio::sync::Mutex::new(()),
        shutdown: shutdown_rx.clone(),
    });

    let app = server::router(Arc::clone(&core));
    let mut tasks = Vec::new();
    let mut addresses = Vec::new();
    let mut bound: HashSet<SocketAddr> = HashSet::new();
    for (listener, addr) in listeners {
        addresses.push(addr);
        bound.insert(addr);
        tasks.push(tokio::spawn(server::serve(
            listener,
            Arc::clone(&tls),
            app.clone(),
            shutdown_rx.clone(),
        )));
    }

    let advert = if opts.mdns {
        let ips: Vec<Ipv4Addr> = addresses
            .iter()
            .filter_map(|a| match a.ip() {
                std::net::IpAddr::V4(v4) if net::is_private_v4(v4) => Some(v4),
                _ => None,
            })
            .collect();
        let port = addresses.first().map_or(HUB_PORT, SocketAddr::port);
        match mdns::Advert::start(signer.device_id(), port, &ips) {
            Ok(a) => {
                core.mdns_up.store(true, Ordering::SeqCst);
                Some(a)
            }
            Err(_) => None,
        }
    } else {
        None
    };

    // The replica: on every kick (socket event, relayed batch) and every 30 s.
    {
        let core = Arc::clone(&core);
        let mut stop = shutdown_rx.clone();
        tasks.push(tokio::spawn(async move {
            let mut last_purge = 0i64;
            loop {
                let _ = catch_up(&core).await;
                // Relayed commands' bytes go after a day (hourly sweep).
                let now = now_ms();
                if now - last_purge > 3_600_000 {
                    last_purge = now;
                    let _ = core.with_store(|s| replica::outbox_purge(s, now - OUTBOX_KEEP_MS));
                }
                tokio::select! {
                    _ = core.replica_kick.notified() => {
                        // Coalesce a burst of events into one read.
                        tokio::time::sleep(Duration::from_millis(300)).await;
                    }
                    _ = tokio::time::sleep(REPLICA_POLL) => {}
                    _ = stop.changed() => return,
                }
            }
        }));
    }

    // The trust list (and whether this is still the hub), every minute; new
    // private addresses get a listener too.
    {
        let core = Arc::clone(&core);
        let mut stop = shutdown_rx.clone();
        let tls = Arc::clone(&tls);
        let app = app.clone();
        let bind = opts.bind;
        tasks.push(tokio::spawn(async move {
            let mut bound = bound;
            loop {
                tokio::select! {
                    _ = tokio::time::sleep(KEYS_REFRESH) => {}
                    _ = stop.changed() => return,
                }
                if let Ok(keys) =
                    load_trust(&core.cloud, core.store.as_ref(), &core.business_id).await
                {
                    let list = TrustList::new(&core.business_id, &keys);
                    let still = list.hub_device_id() == Some(core.signer.device_id());
                    core.designated.store(still, Ordering::SeqCst);
                    *core.trust.write().unwrap() = list;
                }
                if let Bind::Private(port) = bind {
                    for ip in net::private_addresses() {
                        let addr = SocketAddr::from((ip, port));
                        if bound.contains(&addr) {
                            continue;
                        }
                        if let Ok(listener) = TcpListener::bind(addr).await {
                            bound.insert(addr);
                            core.addresses.lock().unwrap().push(addr.to_string());
                            tokio::spawn(server::serve(
                                listener,
                                Arc::clone(&tls),
                                app.clone(),
                                stop.clone(),
                            ));
                        }
                    }
                }
            }
        }));
    }

    // The cloud's live events, relayed to the LAN.
    if opts.cloud_socket {
        let core = Arc::clone(&core);
        let mut stop = shutdown_rx.clone();
        tasks.push(tokio::spawn(async move {
            let mut backoff = Duration::from_secs(1);
            loop {
                let auth = core.cloud.auth();
                let header = auth.client_header();
                let up = {
                    let core = Arc::clone(&core);
                    move || {
                        core.cloud_up.store(true, Ordering::SeqCst);
                        core.broadcast(json!({ "type": "link", "cloud": "up" }).to_string());
                        core.replica_kick.notify_one();
                    }
                };
                let on_event = {
                    let core = Arc::clone(&core);
                    move |name: &str, data: serde_json::Value| {
                        if RELAYED_EVENTS.contains(&name) {
                            core.broadcast(server::cloud_event(name, data));
                            core.replica_kick.notify_one();
                        }
                    }
                };
                let origin = core.cloud.origin().to_owned();
                let run = socketio::run_once(
                    &origin,
                    &core.business_id,
                    auth.as_ref(),
                    &header,
                    &up,
                    &on_event,
                );
                let result = tokio::select! {
                    r = run => r,
                    _ = stop.changed() => return,
                };
                if core.cloud_up.swap(false, Ordering::SeqCst) {
                    core.broadcast(json!({ "type": "link", "cloud": "down" }).to_string());
                    backoff = Duration::from_secs(1);
                }
                let _ = result;
                tokio::select! {
                    _ = tokio::time::sleep(backoff) => {}
                    _ = stop.changed() => return,
                }
                backoff = (backoff * 2).min(Duration::from_secs(30));
            }
        }));
    }

    // The status the manager sees in Settings › Devices.
    if opts.report_status {
        let core = Arc::clone(&core);
        let mut stop = shutdown_rx.clone();
        tasks.push(tokio::spawn(async move {
            loop {
                let _ = core.cloud.heartbeat(core.status().report()).await;
                tokio::select! {
                    _ = tokio::time::sleep(STATUS_REPORT) => {}
                    _ = stop.changed() => return,
                }
            }
        }));
    }

    Ok(RunningHub {
        core,
        shutdown: shutdown_tx,
        addresses,
        _mdns: advert,
        tasks,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn formats_report_times_as_iso() {
        assert_eq!(iso(0), "1970-01-01T00:00:00.000Z");
        assert_eq!(iso(1_792_000_000_123), "2026-10-14T17:46:40.123Z");
    }
}
