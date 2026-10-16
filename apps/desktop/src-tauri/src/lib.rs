//! The Luna desktop app (TAURI-04, tauri-offline-brief §4): a Tauri 2 shell
//! around the staff SPA (`apps/web/build-spa`).
//!
//! Everything native the page can reach is a command below, each granted to
//! the `main` window only (`capabilities/main.json`, app manifest in
//! build.rs). No shell, fs, sql or http plugin is exposed to the page; the
//! plugins used (updater, dialog, opener, autostart, deep-link, window-state,
//! single-instance) are driven from Rust, so their JS permissions are never
//! granted.

mod device_key;
mod error;
mod hub;
mod hub_commands;
mod print;
mod secrets;
mod session;
mod shell;
mod store;

use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};

use base64::engine::general_purpose::STANDARD;
use base64::Engine;
use serde::Serialize;
use tauri::{AppHandle, Emitter, Manager, State, WindowEvent};
use tauri_plugin_autostart::ManagerExt as _;
use tauri_plugin_deep_link::DeepLinkExt as _;
use tauri_plugin_dialog::DialogExt as _;
use tauri_plugin_opener::OpenerExt as _;
use tauri_plugin_updater::UpdaterExt as _;

use device_key::{DeviceKeys, KeyInfo};
use error::{CmdError, CmdResult};
use session::{ApproverResult, ClockStatus, PinStatus, Session, UnlockResult};
use shell::{DesktopSettings, KioskStatus, LockPreference};

/// The device key's name in CNG (per Windows user). A test build (the Tauri
/// WebDriver run, OFF-04) compiles in its own with `OCOPUS_DEVICE_KEY_NAME`,
/// so it never touches the real app's key on the same Windows account.
const DEVICE_KEY_NAME: &str = match option_env!("OCOPUS_DEVICE_KEY_NAME") {
    Some(s) => s,
    None => "OcopusLuna-DeviceKey-v1",
};

/// Make the device key in the TPM when the PC has one. Off: a TPM signature
/// costs tens of milliseconds and every API request is signed, so a page
/// load (several requests) would stall on the TPM. The software CNG key is
/// non-exportable; turn this on once requests stop being signed one by one
/// (an offline-grant / session-key design, BE-TAURI-04).
const PREFER_TPM: bool = false;

/// The event the page listens to for `ocopus://` links.
const DEEP_LINK_EVENT: &str = "ocopus://deep-link";

struct AppState {
    session: Session,
    keys: Arc<DeviceKeys>,
    store: Arc<store::Store>,
    /// LAN-01: the outlet hub, when this PC is it and it was started.
    hub: tokio::sync::Mutex<Option<hub::RunningHub>>,
    /// LAN-01: this till's or KDS's link to the outlet hub.
    hub_client: Mutex<Option<hub_commands::ClientHandle>>,
    kiosk_active: AtomicBool,
    keep_awake: AtomicBool,
    settings: Mutex<DesktopSettings>,
    launch_links: Mutex<Vec<String>>,
    pending_update: Mutex<Option<tauri_plugin_updater::Update>>,
}

type Shared<'a> = State<'a, Arc<AppState>>;

/// Run blocking work (credential store, CNG, Argon2, sockets, the spooler)
/// off the async runtime's threads.
async fn blocking<T: Send + 'static>(
    state: &Arc<AppState>,
    f: impl FnOnce(&AppState) -> CmdResult<T> + Send + 'static,
) -> CmdResult<T> {
    let state = Arc::clone(state);
    tauri::async_runtime::spawn_blocking(move || f(&state))
        .await
        .map_err(|_| CmdError::new("INTERNAL", "Something went wrong in the app."))?
}

// ── Session token, device id (opaque to the page) ─────────────────────────

#[derive(Serialize)]
struct TokenReply {
    token: Option<String>,
}

#[tauri::command]
async fn session_token_get(state: Shared<'_>) -> CmdResult<TokenReply> {
    blocking(&state, |s| {
        Ok(TokenReply {
            token: s.session.token()?,
        })
    })
    .await
}

#[tauri::command]
async fn session_token_set(state: Shared<'_>, token: String) -> CmdResult<()> {
    blocking(&state, move |s| s.session.set_token(&token)).await
}

#[tauri::command]
async fn session_token_clear(state: Shared<'_>) -> CmdResult<()> {
    blocking(&state, |s| s.session.clear_token()).await
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct DeviceIdReply {
    device_id: Option<String>,
}

#[tauri::command]
async fn device_id_get(state: Shared<'_>) -> CmdResult<DeviceIdReply> {
    blocking(&state, |s| {
        Ok(DeviceIdReply {
            device_id: s.session.device_id()?,
        })
    })
    .await
}

#[tauri::command]
async fn device_id_set(state: Shared<'_>, device_id: String) -> CmdResult<()> {
    blocking(&state, move |s| s.session.set_device_id(&device_id)).await
}

#[tauri::command]
async fn device_id_clear(state: Shared<'_>) -> CmdResult<()> {
    blocking(&state, |s| s.session.clear_device_id()).await
}

// ── Local store (OFF-01) ─────────────────────────────────────────────────
// Allow-listed statement ids and typed parameters only; the SQL is in
// `store.rs` (from client-core's statements.json). No generic execute.

#[derive(Serialize)]
struct RowsReply {
    rows: Vec<Vec<serde_json::Value>>,
}

#[tauri::command]
async fn store_open(state: Shared<'_>) -> CmdResult<()> {
    blocking(&state, |s| s.store.open()).await
}

/// The hub's tables (`hub.*`, LAN-01) are the Rust hub's alone: the page can
/// neither read the cached trust list nor plant replica rows that the hub
/// would then serve to every till on the LAN.
fn page_statement(id: &str) -> CmdResult<()> {
    if id.starts_with("hub.") {
        return Err(CmdError::new("STORE_BAD_CALL", "Unknown statement."));
    }
    Ok(())
}

#[tauri::command]
async fn store_run(
    state: Shared<'_>,
    id: String,
    params: Vec<serde_json::Value>,
) -> CmdResult<RowsReply> {
    page_statement(&id)?;
    blocking(&state, move |s| {
        Ok(RowsReply {
            rows: s.store.run(&id, &params)?,
        })
    })
    .await
}

#[tauri::command]
async fn store_batch(state: Shared<'_>, steps: Vec<store::Step>) -> CmdResult<()> {
    for step in &steps {
        page_statement(&step.id)?;
    }
    blocking(&state, move |s| s.store.batch(&steps)).await
}

/// Erase the local store (OFF-04, offline-write-brief §13.3). Refused with
/// `STORE_UNSYNCED` while offline commands are unsent, unless the page passes
/// `discardUnsynced` after a manager chose to lose them.
#[tauri::command]
async fn store_wipe(state: Shared<'_>, discard_unsynced: bool) -> CmdResult<()> {
    blocking(&state, move |s| s.store.wipe(discard_unsynced)).await
}

#[tauri::command]
async fn store_close(state: Shared<'_>) -> CmdResult<()> {
    blocking(&state, |s| {
        s.store.close();
        Ok(())
    })
    .await
}

// ── Device key ───────────────────────────────────────────────────────────

#[derive(Serialize)]
struct KeyReply {
    key: Option<KeyInfo>,
}

#[tauri::command]
async fn device_key_get(state: Shared<'_>) -> CmdResult<KeyReply> {
    blocking(&state, |s| {
        Ok(KeyReply {
            key: s.keys.load()?,
        })
    })
    .await
}

#[tauri::command]
async fn device_key_create(state: Shared<'_>) -> CmdResult<KeyReply> {
    blocking(&state, |s| {
        Ok(KeyReply {
            key: Some(s.keys.create()?),
        })
    })
    .await
}

#[tauri::command]
async fn device_key_clear(state: Shared<'_>) -> CmdResult<()> {
    blocking(&state, |s| s.keys.clear()).await
}

#[derive(Serialize)]
struct SignReply {
    signature: String,
}

#[tauri::command]
async fn device_sign(state: Shared<'_>, payload: String) -> CmdResult<SignReply> {
    blocking(&state, move |s| {
        Ok(SignReply {
            signature: s.keys.sign(&payload)?,
        })
    })
    .await
}

// ── Device PINs, the lock and the clock (OFF-02c) ───────────────────────

#[tauri::command]
async fn device_pin_status(state: Shared<'_>) -> CmdResult<PinStatus> {
    blocking(&state, |s| s.session.pin_status()).await
}

#[tauri::command]
async fn device_pin_set(
    state: Shared<'_>,
    user_id: String,
    pin: String,
    keep: bool,
) -> CmdResult<PinStatus> {
    blocking(&state, move |s| s.session.set_pin(&user_id, &pin, keep)).await
}

#[tauri::command]
async fn device_pin_clear(state: Shared<'_>, user_id: String) -> CmdResult<PinStatus> {
    blocking(&state, move |s| s.session.clear_pin(&user_id)).await
}

#[tauri::command]
async fn device_pin_unlock(
    state: Shared<'_>,
    user_id: String,
    pin: String,
) -> CmdResult<UnlockResult> {
    blocking(&state, move |s| s.session.unlock(&user_id, &pin)).await
}

/// OFF-07: a manager's own PIN to approve someone else's action, without
/// unlocking the app as them.
#[tauri::command]
async fn device_pin_verify(
    state: Shared<'_>,
    user_id: String,
    pin: String,
) -> CmdResult<ApproverResult> {
    blocking(&state, move |s| s.session.verify_approver(&user_id, &pin)).await
}

#[tauri::command]
async fn app_lock(state: Shared<'_>) -> CmdResult<PinStatus> {
    blocking(&state, |s| s.session.lock()).await
}

/// Who the session token belongs to (the page read the session online).
#[tauri::command]
async fn session_user_set(state: Shared<'_>, user_id: String) -> CmdResult<PinStatus> {
    blocking(&state, move |s| s.session.set_session_user(&user_id)).await
}

/// A clock tick, or a server contact when `server_ms` is the server's clock.
#[tauri::command]
async fn offline_clock(state: Shared<'_>, server_ms: Option<i64>) -> CmdResult<ClockStatus> {
    blocking(&state, move |s| s.session.clock(server_ms)).await
}

// ── LAN hub (LAN-01, offline-write-brief §10) ───────────────────────────

/// Start serving as the outlet hub (refused unless this PC is the
/// business's designated hub in `devices/keys`).
#[tauri::command]
async fn hub_serve_start(
    app: AppHandle,
    state: Shared<'_>,
    business_id: String,
) -> CmdResult<hub::HubStatus> {
    hub_commands::serve_start(app, Arc::clone(&state), business_id).await
}

#[tauri::command]
async fn hub_serve_stop(state: Shared<'_>) -> CmdResult<()> {
    hub_commands::serve_stop(Arc::clone(&state)).await
}

#[tauri::command]
async fn hub_serve_status(state: Shared<'_>) -> CmdResult<Option<hub::HubStatus>> {
    Ok(hub_commands::serve_status(Arc::clone(&state)).await)
}

/// Find and follow the outlet hub (a no-op when there is none).
#[tauri::command]
async fn hub_client_start(
    app: AppHandle,
    state: Shared<'_>,
    business_id: String,
) -> CmdResult<hub_commands::ClientStatus> {
    hub_commands::client_start(app, Arc::clone(&state), business_id).await
}

#[tauri::command]
fn hub_client_stop(state: Shared<'_>) {
    hub_commands::client_stop(&state);
}

#[tauri::command]
fn hub_client_status(state: Shared<'_>) -> hub_commands::ClientStatus {
    hub_commands::client_status(&state)
}

/// Hand an outbox batch (`{ commands }`) to the hub; the cloud's answer back.
#[tauri::command]
async fn hub_client_send(state: Shared<'_>, body: String) -> CmdResult<hub_commands::SendReply> {
    hub_commands::client_send(Arc::clone(&state), body).await
}

/// The hub address a person typed (`192.168.1.20`), or none.
#[tauri::command]
fn hub_client_set_address(
    state: Shared<'_>,
    business_id: String,
    address: Option<String>,
) -> CmdResult<()> {
    hub_commands::client_set_address(&state, &business_id, address)
}

/// LAN-02: the next outlet call label (`H12`) while the hub is authority.
#[tauri::command]
async fn hub_client_label(state: Shared<'_>, day: String) -> CmdResult<Option<String>> {
    hub_commands::client_label(Arc::clone(&state), day).await
}

/// LAN-02: the outlet replica (`since` = None) or its changes after `since`.
#[tauri::command]
async fn hub_client_read(
    state: Shared<'_>,
    since: Option<i64>,
) -> CmdResult<hub_commands::SendReply> {
    hub_commands::client_read(Arc::clone(&state), since).await
}

// ── App facts ────────────────────────────────────────────────────────────

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct AppInfo {
    platform: &'static str,
    version: String,
    identifier: String,
}

#[tauri::command]
fn app_info(app: AppHandle) -> AppInfo {
    AppInfo {
        platform: "windows",
        version: app.package_info().version.to_string(),
        identifier: app.config().identifier.clone(),
    }
}

// ── Printing ─────────────────────────────────────────────────────────────

#[tauri::command]
fn print_availability() -> print::Availability {
    print::availability()
}

#[tauri::command]
async fn print_discover(state: Shared<'_>, transport: String) -> CmdResult<Vec<print::Discovered>> {
    blocking(&state, move |_| print::discover(&transport)).await
}

#[tauri::command]
fn print_request_access(target: serde_json::Value) -> CmdResult<bool> {
    // Nothing to ask for on Windows: LAN and installed printers need no grant.
    print::parse_target(target).map(|_| true)
}

#[tauri::command]
async fn print_escpos(
    state: Shared<'_>,
    target: serde_json::Value,
    data: String,
) -> CmdResult<print::PrintResult> {
    let target = print::parse_target(target)?;
    let bytes = print::decode_job(&data)?;
    blocking(&state, move |_| print::write(&target, &bytes)).await
}

#[tauri::command]
async fn print_status(state: Shared<'_>, target: serde_json::Value) -> CmdResult<print::Status> {
    let target = print::parse_target(target)?;
    blocking(&state, move |_| print::status(&target)).await
}

#[tauri::command]
async fn print_open_drawer(state: Shared<'_>, target: serde_json::Value) -> CmdResult<()> {
    let target = print::parse_target(target)?;
    blocking(&state, move |_| print::open_drawer(&target)).await
}

// ── Files, browser, deep links ───────────────────────────────────────────

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct SaveReply {
    saved: bool,
    filename: Option<String>,
}

/// Save downloaded bytes where the person picks (an export, backup codes).
#[tauri::command]
async fn save_file(app: AppHandle, filename: String, data: String) -> CmdResult<SaveReply> {
    if data.len() > shell::MAX_SAVE_BYTES / 3 * 4 + 4 {
        return Err(CmdError::invalid("That file is too large to save."));
    }
    let bytes = STANDARD
        .decode(&data)
        .map_err(|_| CmdError::invalid("The file data is damaged."))?;
    let name = shell::safe_file_name(&filename);
    tauri::async_runtime::spawn_blocking(move || {
        let mut dialog = app.dialog().file().set_file_name(&name);
        if let Ok(dir) = app.path().download_dir() {
            dialog = dialog.set_directory(dir);
        }
        if let Some(window) = app.get_webview_window("main") {
            dialog = dialog.set_parent(&window);
        }
        let Some(picked) = dialog.blocking_save_file() else {
            return Ok(SaveReply {
                saved: false,
                filename: None,
            });
        };
        let path = picked
            .into_path()
            .map_err(|_| CmdError::invalid("That isn't a place a file can be saved."))?;
        std::fs::write(&path, &bytes)
            .map_err(|_| CmdError::new("SAVE_FAILED", "Couldn't save the file there."))?;
        Ok(SaveReply {
            saved: true,
            filename: path.file_name().map(|n| n.to_string_lossy().into_owned()),
        })
    })
    .await
    .map_err(|_| CmdError::new("INTERNAL", "Something went wrong in the app."))?
}

/// The system-browser sign-in (TAURI-07): only the API's own sign-in URL.
#[tauri::command]
fn open_auth_url(app: AppHandle, url: String) -> CmdResult<()> {
    let url = shell::check_auth_url(&url, shell::api_origin())?;
    app.opener()
        .open_url(url.as_str(), None::<&str>)
        .map_err(|_| CmdError::new("BROWSER", "Couldn't open the browser."))
}

/// The `ocopus://` link the app was launched with, once.
#[tauri::command]
fn deep_link_launch(state: Shared<'_>) -> Vec<String> {
    std::mem::take(&mut *state.launch_links.lock().unwrap())
}

// ── Autostart, kiosk ─────────────────────────────────────────────────────

#[tauri::command]
fn autostart_get(app: AppHandle) -> CmdResult<bool> {
    app.autolaunch()
        .is_enabled()
        .map_err(|_| CmdError::new("AUTOSTART", "Couldn't read the start-up setting."))
}

#[tauri::command]
fn autostart_set(app: AppHandle, enabled: bool) -> CmdResult<bool> {
    let launcher = app.autolaunch();
    let result = if enabled {
        launcher.enable()
    } else {
        launcher.disable()
    };
    result.map_err(|_| CmdError::new("AUTOSTART", "Couldn't change the start-up setting."))?;
    autostart_get(app)
}

fn settings_path(app: &AppHandle) -> Option<std::path::PathBuf> {
    app.path()
        .app_config_dir()
        .ok()
        .map(|d| d.join("desktop.json"))
}

fn save_settings(app: &AppHandle, settings: &DesktopSettings) -> CmdResult<()> {
    let path =
        settings_path(app).ok_or_else(|| CmdError::new("SETTINGS", "No settings folder."))?;
    if let Some(dir) = path.parent() {
        let _ = std::fs::create_dir_all(dir);
    }
    let raw = serde_json::to_string(settings).unwrap_or_else(|_| "{}".into());
    std::fs::write(path, raw).map_err(|_| CmdError::new("SETTINGS", "Couldn't save the setting."))
}

fn kiosk_snapshot(app: &AppHandle, state: &AppState) -> KioskStatus {
    KioskStatus {
        lock_task_mode: if state.kiosk_active.load(Ordering::SeqCst) {
            "locked"
        } else {
            "none"
        },
        device_owner: true,
        lock_task_permitted: true,
        keep_awake: state.keep_awake.load(Ordering::SeqCst),
        boot_start: app.autolaunch().is_enabled().unwrap_or(false),
        can_draw_overlays: true,
        ignoring_battery_optimizations: true,
        admin_component: "",
        lock_preference: state.settings.lock().unwrap().lock_preference.clone(),
    }
}

#[tauri::command]
fn kiosk_status(app: AppHandle, state: Shared<'_>) -> KioskStatus {
    kiosk_snapshot(&app, &state)
}

#[tauri::command]
fn kiosk_set_lock(
    app: AppHandle,
    state: Shared<'_>,
    device_id: String,
    enabled: bool,
) -> CmdResult<KioskStatus> {
    if device_id.is_empty() || device_id.len() > 64 {
        return Err(CmdError::invalid("That isn't a device id."));
    }
    let snapshot = {
        let mut settings = state.settings.lock().unwrap();
        settings.lock_preference = Some(LockPreference { device_id, enabled });
        settings.clone()
    };
    save_settings(&app, &snapshot)?;
    Ok(kiosk_snapshot(&app, &state))
}

fn apply_kiosk(app: &AppHandle, on: bool) -> CmdResult<()> {
    let window = app
        .get_webview_window("main")
        .ok_or_else(|| CmdError::new("KIOSK", "The app window is gone."))?;
    let fail = |_| CmdError::new("KIOSK", "Windows didn't change the window.");
    window.set_decorations(!on).map_err(fail)?;
    window.set_always_on_top(on).map_err(fail)?;
    window.set_fullscreen(on).map_err(fail)?;
    if on {
        let _ = window.set_focus();
    }
    Ok(())
}

/// Full screen, on top, no title bar, and closing blocked (Alt+F4 too) until a
/// manager's PIN lets it out (`KioskExitDialog`, checked by the API).
#[tauri::command]
fn kiosk_start(app: AppHandle, state: Shared<'_>) -> CmdResult<KioskStatus> {
    apply_kiosk(&app, true)?;
    state.kiosk_active.store(true, Ordering::SeqCst);
    Ok(kiosk_snapshot(&app, &state))
}

#[tauri::command]
fn kiosk_stop(app: AppHandle, state: Shared<'_>) -> CmdResult<KioskStatus> {
    apply_kiosk(&app, false)?;
    state.kiosk_active.store(false, Ordering::SeqCst);
    Ok(kiosk_snapshot(&app, &state))
}

#[cfg(windows)]
fn set_execution_state(on: bool) {
    use windows::Win32::System::Power::{
        SetThreadExecutionState, ES_CONTINUOUS, ES_DISPLAY_REQUIRED, ES_SYSTEM_REQUIRED,
    };
    let flags = if on {
        ES_CONTINUOUS | ES_DISPLAY_REQUIRED | ES_SYSTEM_REQUIRED
    } else {
        ES_CONTINUOUS
    };
    unsafe {
        SetThreadExecutionState(flags);
    }
}

#[cfg(not(windows))]
fn set_execution_state(_on: bool) {}

/// Keep the display on (kitchen screens, counters). Set on the main thread,
/// which lives as long as the app (the flag is per thread).
#[tauri::command]
fn kiosk_set_keep_awake(app: AppHandle, state: Shared<'_>, enabled: bool) -> CmdResult<()> {
    app.run_on_main_thread(move || set_execution_state(enabled))
        .map_err(|_| CmdError::new("KIOSK", "Couldn't keep the screen on."))?;
    state.keep_awake.store(enabled, Ordering::SeqCst);
    Ok(())
}

// ── Updates (tauri-offline-brief §3.12) ──────────────────────────────────

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct UpdateInfo {
    version: String,
    current_version: String,
    notes: Option<String>,
    date: Option<String>,
}

/// Ask the update feed (BE-TAURI-05). Nothing is downloaded yet.
#[tauri::command]
async fn update_check(app: AppHandle, state: Shared<'_>) -> CmdResult<Option<UpdateInfo>> {
    let unavailable = |_| CmdError::new("UPDATE_CHECK", "Couldn't check for updates.");
    let update = app
        .updater()
        .map_err(unavailable)?
        .check()
        .await
        .map_err(unavailable)?;
    let info = update.as_ref().map(|u| UpdateInfo {
        version: u.version.clone(),
        current_version: u.current_version.clone(),
        notes: u.body.clone(),
        date: u.date.map(|d| d.to_string()),
    });
    *state.pending_update.lock().unwrap() = update;
    Ok(info)
}

/// Download, verify the Ed25519 signature (mandatory; a bad or missing one
/// fails here), install and restart. Only when the person asks ("Restart to
/// update"), never mid-service by itself.
#[tauri::command]
async fn update_install(app: AppHandle, state: Shared<'_>) -> CmdResult<()> {
    let update = state
        .pending_update
        .lock()
        .unwrap()
        .take()
        .ok_or_else(|| CmdError::new("UPDATE_NONE", "There's no update to install."))?;
    update
        .download_and_install(|_, _| {}, || {})
        .await
        .map_err(|_| CmdError::new("UPDATE_INSTALL", "The update couldn't be installed."))?;
    app.restart();
}

fn focus_main(app: &AppHandle) {
    if let Some(window) = app.get_webview_window("main") {
        let _ = window.unminimize();
        let _ = window.show();
        let _ = window.set_focus();
    }
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        // First: a second launch focuses this one and forwards its deep link
        // (the `deep-link` feature hands argv to the deep-link plugin).
        .plugin(tauri_plugin_single_instance::init(|app, _argv, _cwd| {
            focus_main(app);
        }))
        .plugin(tauri_plugin_deep_link::init())
        .plugin(
            tauri_plugin_window_state::Builder::default()
                .with_state_flags(
                    tauri_plugin_window_state::StateFlags::SIZE
                        | tauri_plugin_window_state::StateFlags::POSITION
                        | tauri_plugin_window_state::StateFlags::MAXIMIZED,
                )
                .build(),
        )
        .plugin(tauri_plugin_autostart::init(
            tauri_plugin_autostart::MacosLauncher::LaunchAgent,
            Some(vec!["--autostart"]),
        ))
        .plugin(tauri_plugin_updater::Builder::new().build())
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_opener::init())
        .setup(|app| {
            let handle = app.handle().clone();
            let settings = settings_path(&handle)
                .and_then(|p| std::fs::read_to_string(p).ok())
                .map(|raw| DesktopSettings::parse(&raw))
                .unwrap_or_default();
            let state = Arc::new(AppState {
                session: Session::new(Box::new(secrets::KeyringStore::new(secrets::SERVICE))),
                keys: Arc::new(DeviceKeys::new(DEVICE_KEY_NAME, PREFER_TPM)),
                // The local store (OFF-01): SQLCipher in the local app data
                // folder, its key beside the session token in Credential Manager.
                store: Arc::new(store::Store::new(
                    handle
                        .path()
                        .app_local_data_dir()
                        .ok()
                        .map(|d| d.join("ocopus-store").join("local.db")),
                    Box::new(secrets::KeyringStore::new(secrets::SERVICE)),
                )),
                hub: tokio::sync::Mutex::new(None),
                hub_client: Mutex::new(None),
                kiosk_active: AtomicBool::new(false),
                keep_awake: AtomicBool::new(false),
                settings: Mutex::new(settings),
                launch_links: Mutex::new(Vec::new()),
                pending_update: Mutex::new(None),
            });
            app.manage(Arc::clone(&state));

            // Dev runs aren't installed, so register the scheme for this exe.
            #[cfg(debug_assertions)]
            let _ = app.deep_link().register_all();

            if let Ok(Some(urls)) = app.deep_link().get_current() {
                *state.launch_links.lock().unwrap() = urls
                    .iter()
                    .filter_map(|u| shell::accept_deep_link(u.as_str()))
                    .collect();
            }
            let emitter = handle.clone();
            app.deep_link().on_open_url(move |event| {
                let links: Vec<String> = event
                    .urls()
                    .iter()
                    .filter_map(|u| shell::accept_deep_link(u.as_str()))
                    .collect();
                if links.is_empty() {
                    return;
                }
                focus_main(&emitter);
                let _ = emitter.emit_to("main", DEEP_LINK_EVENT, links);
            });
            Ok(())
        })
        .on_window_event(|window, event| {
            if let WindowEvent::CloseRequested { api, .. } = event {
                let held = window
                    .try_state::<Arc<AppState>>()
                    .is_some_and(|s| s.kiosk_active.load(Ordering::SeqCst));
                if held {
                    api.prevent_close();
                }
            }
        })
        .invoke_handler(tauri::generate_handler![
            session_token_get,
            session_token_set,
            session_token_clear,
            device_id_get,
            device_id_set,
            device_id_clear,
            device_key_get,
            device_key_create,
            device_key_clear,
            device_sign,
            device_pin_status,
            device_pin_set,
            device_pin_clear,
            device_pin_unlock,
            device_pin_verify,
            app_lock,
            session_user_set,
            offline_clock,
            app_info,
            print_availability,
            print_discover,
            print_request_access,
            print_escpos,
            print_status,
            print_open_drawer,
            save_file,
            open_auth_url,
            deep_link_launch,
            autostart_get,
            autostart_set,
            kiosk_status,
            kiosk_set_lock,
            kiosk_start,
            kiosk_stop,
            kiosk_set_keep_awake,
            update_check,
            update_install,
            store_open,
            store_run,
            store_batch,
            store_close,
            store_wipe,
            hub_serve_start,
            hub_serve_stop,
            hub_serve_status,
            hub_client_start,
            hub_client_stop,
            hub_client_status,
            hub_client_send,
            hub_client_set_address,
            hub_client_label,
            hub_client_read,
        ])
        .run(tauri::generate_context!())
        .expect("error while running the Luna desktop app");
}
