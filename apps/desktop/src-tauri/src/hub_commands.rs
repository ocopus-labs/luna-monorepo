//! The LAN hub's Tauri commands (LAN-01, offline-write-brief §10): the hub
//! side (`hub_serve_*`, on the PC a manager made the hub) and the till/KDS
//! side (`hub_client_*`). The page only starts, stops and reads status, and
//! hands an outbox batch to `hub_client_send`; the session token, the device
//! key, TLS and the LAN sockets stay in Rust. The browser build never has
//! these (no Tauri), so the browser never talks to the hub.

use std::net::SocketAddr;
use std::sync::{Arc, Mutex};
use std::time::Duration;

use serde::Serialize;
use tauri::{AppHandle, Emitter};
use tokio::sync::watch;

use crate::error::{CmdError, CmdResult};
use crate::hub::client::{self, HubLink, Source};
use crate::hub::cloud::{CloudAuth, CloudClient};
use crate::hub::signer::{now_ms, DeviceKeySigner, HubSigner};
use crate::hub::trust::{KeysResponse, TrustList};
use crate::hub::{self, replica, HubOptions, HubStatus};
use crate::AppState;

/// The events the page listens to.
pub const HUB_EVENT: &str = "ocopus://hub-event";
pub const HUB_STATUS_EVENT: &str = "ocopus://hub-status";

/// The app's session as the hub's cloud identity.
struct AppCloudAuth {
    state: Arc<AppState>,
    signer: Arc<dyn HubSigner>,
    version: String,
}

impl CloudAuth for AppCloudAuth {
    fn bearer(&self) -> CmdResult<Option<String>> {
        self.state.session.token_background()
    }
    fn signer(&self) -> Arc<dyn HubSigner> {
        Arc::clone(&self.signer)
    }
    fn client_header(&self) -> String {
        format!("desktop/{}", self.version)
    }
}

fn valid_business_id(id: &str) -> bool {
    (8..=64).contains(&id.len()) && id.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-')
}

fn cloud_for(state: &Arc<AppState>, app: &AppHandle) -> CmdResult<CloudClient> {
    let origin = crate::shell::api_origin()
        .ok_or_else(|| CmdError::new("HUB_NO_API", "This build has no API address."))?;
    let device_id = state
        .session
        .device_id()?
        .ok_or_else(|| CmdError::new("HUB_NOT_PAIRED", "Pair this PC first."))?;
    let signer = DeviceKeySigner::load(Arc::clone(&state.keys), device_id)?
        .ok_or_else(|| CmdError::new("HUB_NOT_PAIRED", "Pair this PC first."))?;
    let auth = AppCloudAuth {
        state: Arc::clone(state),
        signer: Arc::new(signer),
        version: app.package_info().version.to_string(),
    };
    CloudClient::new(origin, Arc::new(auth))
}

// ── The hub (this PC is the outlet hub) ─────────────────────────────────

pub async fn serve_start(
    app: AppHandle,
    state: Arc<AppState>,
    business_id: String,
) -> CmdResult<HubStatus> {
    if !valid_business_id(&business_id) {
        return Err(CmdError::invalid("That isn't a business id."));
    }
    let mut guard = state.hub.lock().await;
    if let Some(running) = guard.as_ref() {
        if running.core.business_id == business_id && running.status().running {
            let status = running.status();
            let addr = running.addresses.first().copied();
            let signer = running.core.signer.clone();
            drop(guard);
            if let Some(addr) = addr {
                follow_local(&app, &state, &business_id, addr, signer);
            }
            return Ok(status);
        }
    }
    if let Some(old) = guard.take() {
        old.stop().await;
    }
    let cloud = cloud_for(&state, &app)?;
    let signer = cloud.signer();
    let store: Arc<dyn replica::HubStore> = state.store.clone();
    let running = hub::start(
        signer,
        cloud,
        store,
        HubOptions {
            business_id: business_id.clone(),
            bind: hub::Bind::Private(hub::HUB_PORT),
            mdns: true,
            report_status: true,
            cloud_socket: true,
            timing: Default::default(),
        },
    )
    .await?;
    let status = running.status();
    let addr = running.addresses.first().copied();
    let signer = running.core.signer.clone();
    *guard = Some(running);
    drop(guard);
    // LAN-02: this PC's own screens use the hub it runs, like any till.
    if let Some(addr) = addr {
        follow_local(&app, &state, &business_id, addr, signer);
    }
    Ok(status)
}

/// LAN-02: the hub PC's own till and kitchen screens follow the hub it runs
/// (over one of its own private addresses, with its own pinned key), so
/// while the hub is authority they send to it and read its replica too.
fn follow_local(
    app: &AppHandle,
    state: &Arc<AppState>,
    business_id: &str,
    addr: SocketAddr,
    signer: Arc<dyn HubSigner>,
) {
    {
        let guard = state.hub_client.lock().unwrap();
        if guard
            .as_ref()
            .is_some_and(|h| h.local && h.business_id == business_id)
        {
            return;
        }
    }
    let me = signer.device_id().to_owned();
    let (stop_tx, stop_rx) = watch::channel(false);
    let status = Arc::new(Mutex::new(ClientStatus::idle(
        "searching",
        Some(me.clone()),
    )));
    let link: Arc<tokio::sync::RwLock<Option<HubLink>>> = Arc::new(tokio::sync::RwLock::new(None));
    *state.hub_client.lock().unwrap() = Some(ClientHandle {
        business_id: business_id.to_owned(),
        link: Arc::clone(&link),
        status: Arc::clone(&status),
        stop: stop_tx,
        local: true,
    });
    let app = app.clone();
    let business_id = business_id.to_owned();
    tauri::async_runtime::spawn(async move {
        let mut stop = stop_rx;
        loop {
            if *stop.borrow() {
                return;
            }
            let spki = signer.spki_der().to_vec();
            if let Ok(hub_link) =
                HubLink::connect(addr, &business_id, &me, &spki, Arc::clone(&signer)).await
            {
                *link.write().await = Some(hub_link.clone());
                set_status(
                    &app,
                    &status,
                    ClientStatus {
                        state: "connected",
                        hub_device_id: Some(me.clone()),
                        address: Some(addr.to_string()),
                        source: Some(Source::Local),
                    },
                );
                let emitter = app.clone();
                let on_event = move |text: String| {
                    let payload: serde_json::Value =
                        serde_json::from_str(&text).unwrap_or(serde_json::Value::Null);
                    let _ = emitter.emit_to("main", HUB_EVENT, payload);
                };
                tokio::select! {
                    _ = hub_link.subscribe(&on_event) => {}
                    _ = stop.changed() => return,
                }
                *link.write().await = None;
                set_status(
                    &app,
                    &status,
                    ClientStatus::idle("searching", Some(me.clone())),
                );
            }
            tokio::select! {
                _ = tokio::time::sleep(Duration::from_secs(2)) => {}
                _ = stop.changed() => return,
            }
        }
    });
}

pub async fn serve_stop(state: Arc<AppState>) -> CmdResult<()> {
    if let Some(running) = state.hub.lock().await.take() {
        running.stop().await;
    }
    Ok(())
}

pub async fn serve_status(state: Arc<AppState>) -> Option<HubStatus> {
    state.hub.lock().await.as_ref().map(|r| r.status())
}

// ── A till or KDS using the hub ─────────────────────────────────────────

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct ClientStatus {
    /// `none` (no hub designated), `self` (this PC is the hub), `searching`,
    /// `connected`.
    pub state: &'static str,
    pub hub_device_id: Option<String>,
    pub address: Option<String>,
    pub source: Option<Source>,
}

impl ClientStatus {
    fn idle(state: &'static str, hub: Option<String>) -> Self {
        Self {
            state,
            hub_device_id: hub,
            address: None,
            source: None,
        }
    }
}

pub struct ClientHandle {
    business_id: String,
    link: Arc<tokio::sync::RwLock<Option<HubLink>>>,
    status: Arc<Mutex<ClientStatus>>,
    stop: watch::Sender<bool>,
    /// LAN-02: the hub PC following its own hub.
    local: bool,
}

impl Drop for ClientHandle {
    fn drop(&mut self) {
        let _ = self.stop.send(true);
    }
}

async fn trust_for(
    cloud: &CloudClient,
    state: &Arc<AppState>,
    business_id: &str,
) -> CmdResult<TrustList> {
    let store = state.store.as_ref();
    let keys = match cloud.device_keys(business_id).await {
        Ok(keys) => {
            if let Ok(raw) = serde_json::to_vec(&keys) {
                let _ = replica::link_put_trust(store, business_id, &raw, now_ms());
            }
            keys
        }
        Err(e) => replica::link(store, business_id)?
            .trust
            .and_then(|raw| serde_json::from_slice::<KeysResponse>(&raw).ok())
            .ok_or(e)?,
    };
    Ok(TrustList::new(business_id, &keys))
}

fn set_status(app: &AppHandle, slot: &Mutex<ClientStatus>, next: ClientStatus) {
    let changed = {
        let mut cur = slot.lock().unwrap();
        let changed = *cur != next;
        *cur = next.clone();
        changed
    };
    if changed {
        let _ = app.emit_to("main", HUB_STATUS_EVENT, next);
    }
}

pub async fn client_start(
    app: AppHandle,
    state: Arc<AppState>,
    business_id: String,
) -> CmdResult<ClientStatus> {
    if !valid_business_id(&business_id) {
        return Err(CmdError::invalid("That isn't a business id."));
    }
    {
        let guard = state.hub_client.lock().unwrap();
        if let Some(h) = guard.as_ref() {
            if h.business_id == business_id {
                return Ok(h.status.lock().unwrap().clone());
            }
        }
    }
    let cloud = cloud_for(&state, &app)?;
    let me = cloud.signer().device_id().to_owned();
    let trust = trust_for(&cloud, &state, &business_id).await?;
    let Some(hub_id) = trust.hub_device_id().map(str::to_owned) else {
        // No hub: a no-op (the till talks to the cloud as before).
        *state.hub_client.lock().unwrap() = None;
        return Ok(ClientStatus::idle("none", None));
    };
    if hub_id == me {
        // The hub PC: its screens follow the hub it runs (`follow_local`,
        // started with the hub); keep that link if it's there.
        let mut guard = state.hub_client.lock().unwrap();
        if !guard
            .as_ref()
            .is_some_and(|h| h.local && h.business_id == business_id)
        {
            *guard = None;
        }
        return Ok(ClientStatus::idle("self", Some(hub_id)));
    }
    let Some(spki) = trust.hub_spki() else {
        return Err(CmdError::new(
            "HUB_UNTRUSTED",
            "The hub's key can't be pinned.",
        ));
    };

    let (stop_tx, stop_rx) = watch::channel(false);
    let status = Arc::new(Mutex::new(ClientStatus::idle(
        "searching",
        Some(hub_id.clone()),
    )));
    let link: Arc<tokio::sync::RwLock<Option<HubLink>>> = Arc::new(tokio::sync::RwLock::new(None));
    let handle = ClientHandle {
        business_id: business_id.clone(),
        link: Arc::clone(&link),
        status: Arc::clone(&status),
        stop: stop_tx,
        local: false,
    };
    let initial = status.lock().unwrap().clone();
    *state.hub_client.lock().unwrap() = Some(handle);

    let signer = cloud.signer();
    tauri::async_runtime::spawn(async move {
        let mut stop = stop_rx;
        let mut backoff = Duration::from_secs(2);
        let (mut hub_id, mut spki) = (hub_id, spki);
        let mut first = true;
        loop {
            if *stop.borrow() {
                return;
            }
            // A manager may have moved or cleared the hub since: re-read the
            // trust list before each search (the cached copy when offline).
            if !first {
                if let Ok(fresh) = trust_for(&cloud, &state, &business_id).await {
                    match (fresh.hub_device_id(), fresh.hub_spki()) {
                        (Some(id), Some(key)) if id != me => {
                            if id != hub_id {
                                hub_id = id.to_owned();
                                spki = key;
                                backoff = Duration::from_secs(2);
                            }
                        }
                        _ => {
                            // No hub any more (or this PC became it).
                            set_status(&app, &status, ClientStatus::idle("none", None));
                            tokio::select! {
                                _ = tokio::time::sleep(Duration::from_secs(60)) => {}
                                _ = stop.changed() => return,
                            }
                            continue;
                        }
                    }
                }
            }
            first = false;
            set_status(
                &app,
                &status,
                ClientStatus::idle("searching", Some(hub_id.clone())),
            );
            let stored = replica::link(state.store.as_ref(), &business_id).unwrap_or_default();
            let hub_for_mdns = hub_id.clone();
            let mdns = tauri::async_runtime::spawn_blocking(move || {
                hub::mdns::browse(&hub_for_mdns, Duration::from_millis(1500))
            })
            .await
            .unwrap_or_default();
            let list = client::candidates(
                mdns,
                stored.last_address.as_deref(),
                stored.typed_address.as_deref(),
            );
            let found =
                client::discover(&list, &business_id, &hub_id, &spki, Arc::clone(&signer)).await;
            if let Some((hub_link, source)) = found {
                backoff = Duration::from_secs(2);
                let address: SocketAddr = hub_link.address;
                let _ = replica::link_put_last(
                    state.store.as_ref(),
                    &business_id,
                    &address.to_string(),
                    now_ms(),
                );
                *link.write().await = Some(hub_link.clone());
                set_status(
                    &app,
                    &status,
                    ClientStatus {
                        state: "connected",
                        hub_device_id: Some(hub_id.clone()),
                        address: Some(address.to_string()),
                        source: Some(source),
                    },
                );
                let emitter = app.clone();
                let on_event = move |text: String| {
                    let payload: serde_json::Value =
                        serde_json::from_str(&text).unwrap_or(serde_json::Value::Null);
                    let _ = emitter.emit_to("main", HUB_EVENT, payload);
                };
                tokio::select! {
                    _ = hub_link.subscribe(&on_event) => {}
                    _ = stop.changed() => return,
                }
                *link.write().await = None;
                set_status(
                    &app,
                    &status,
                    ClientStatus::idle("searching", Some(hub_id.clone())),
                );
            }
            tokio::select! {
                _ = tokio::time::sleep(backoff) => {}
                _ = stop.changed() => return,
            }
            backoff = (backoff * 2).min(Duration::from_secs(30));
        }
    });
    Ok(initial)
}

pub fn client_stop(state: &AppState) {
    *state.hub_client.lock().unwrap() = None;
}

pub fn client_status(state: &AppState) -> ClientStatus {
    state
        .hub_client
        .lock()
        .unwrap()
        .as_ref()
        .map(|h| h.status.lock().unwrap().clone())
        .unwrap_or_else(|| ClientStatus::idle("none", None))
}

#[derive(Serialize)]
pub struct SendReply {
    pub status: u16,
    pub body: String,
}

/// The largest batch a till hands the hub (the API's 1 MB plus envelope).
const MAX_SEND: usize = 1_200_000;

pub async fn client_send(state: Arc<AppState>, body: String) -> CmdResult<SendReply> {
    if body.is_empty() || body.len() > MAX_SEND {
        return Err(CmdError::invalid("Nothing to send, or too much."));
    }
    let link = {
        let guard = state.hub_client.lock().unwrap();
        guard.as_ref().map(|h| Arc::clone(&h.link))
    }
    .ok_or_else(|| CmdError::new("HUB_UNREACHABLE", "No hub connection."))?;
    let current = link.read().await.clone();
    let hub_link = current.ok_or_else(|| CmdError::new("HUB_UNREACHABLE", "No hub connection."))?;
    let (status, bytes) = hub_link.send_commands(body.into_bytes()).await?;
    Ok(SendReply {
        status,
        body: String::from_utf8_lossy(&bytes).into_owned(),
    })
}

async fn current_link(state: &AppState) -> CmdResult<HubLink> {
    let link = {
        let guard = state.hub_client.lock().unwrap();
        guard.as_ref().map(|h| Arc::clone(&h.link))
    }
    .ok_or_else(|| CmdError::new("HUB_UNREACHABLE", "No hub connection."))?;
    let current = link.read().await.clone();
    current.ok_or_else(|| CmdError::new("HUB_UNREACHABLE", "No hub connection."))
}

/// LAN-02: the next outlet call label from the hub (`H12`), or None when the
/// hub isn't authority (the till then uses its own device label).
pub async fn client_label(state: Arc<AppState>, day: String) -> CmdResult<Option<String>> {
    let hub_link = current_link(&state).await?;
    let (status, body) = hub_link.label(&day).await?;
    if status != 200 {
        return Ok(None);
    }
    let v: serde_json::Value = serde_json::from_slice(&body).unwrap_or_default();
    Ok(v["callLabel"]
        .as_str()
        .filter(|l| {
            l.len() >= 2
                && l.len() <= 5
                && l.starts_with('H')
                && l[1..].bytes().all(|b| b.is_ascii_digit())
        })
        .map(str::to_owned))
}

/// LAN-02: read the outlet replica (`since` = None: the whole state; else
/// the rows changed after that hub seq). The hub's JSON answer, as text.
pub async fn client_read(state: Arc<AppState>, since: Option<i64>) -> CmdResult<SendReply> {
    let hub_link = current_link(&state).await?;
    let (status, bytes) = match since {
        None => hub_link.state().await?,
        Some(s) => hub_link.changes(s.max(0)).await?,
    };
    Ok(SendReply {
        status,
        body: String::from_utf8_lossy(&bytes).into_owned(),
    })
}

pub fn client_set_address(
    state: &AppState,
    business_id: &str,
    address: Option<String>,
) -> CmdResult<()> {
    if !valid_business_id(business_id) {
        return Err(CmdError::invalid("That isn't a business id."));
    }
    let typed = match address.as_deref().map(str::trim).filter(|a| !a.is_empty()) {
        Some(raw) => Some(
            client::parse_address(raw)
                .ok_or_else(|| {
                    CmdError::invalid("Type the hub PC's local address, like 192.168.1.20.")
                })?
                .to_string(),
        ),
        None => None,
    };
    replica::link_put_typed(
        state.store.as_ref(),
        business_id,
        typed.as_deref(),
        now_ms(),
    )
}
