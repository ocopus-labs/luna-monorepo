/// Every app command. Declaring them in the app manifest turns each into a
/// permission (`allow-<command>`) that `capabilities/main.json` must grant:
/// without it Tauri would let any window call any command. Keep this list,
/// `generate_handler!` in lib.rs and the capability in step.
const COMMANDS: &[&str] = &[
    "session_token_get",
    "session_token_set",
    "session_token_clear",
    "device_id_get",
    "device_id_set",
    "device_id_clear",
    "device_key_get",
    "device_key_create",
    "device_key_clear",
    "device_sign",
    "device_pin_status",
    "device_pin_set",
    "device_pin_clear",
    "device_pin_unlock",
    "device_pin_verify",
    "app_lock",
    "session_user_set",
    "offline_clock",
    "app_info",
    "print_availability",
    "print_discover",
    "print_request_access",
    "print_escpos",
    "print_status",
    "print_open_drawer",
    "save_file",
    "open_auth_url",
    "deep_link_launch",
    "autostart_get",
    "autostart_set",
    "kiosk_status",
    "kiosk_set_lock",
    "kiosk_start",
    "kiosk_stop",
    "kiosk_set_keep_awake",
    "update_check",
    "update_install",
    "store_open",
    "store_run",
    "store_batch",
    "store_close",
    "store_wipe",
    "hub_serve_start",
    "hub_serve_stop",
    "hub_serve_status",
    "hub_client_start",
    "hub_client_stop",
    "hub_client_status",
    "hub_client_send",
    "hub_client_set_address",
    "hub_client_label",
    "hub_client_read",
];

fn main() {
    // The API origin baked in by scripts/desktop.mjs (from PUBLIC_API_BASE):
    // the only origin `open_auth_url` opens. Rebuild when it changes.
    println!("cargo:rerun-if-env-changed=OCOPUS_API_ORIGIN");
    // A test build's own keystore service and CNG key name (OFF-04 WebDriver run).
    println!("cargo:rerun-if-env-changed=OCOPUS_KEYRING_SERVICE");
    println!("cargo:rerun-if-env-changed=OCOPUS_DEVICE_KEY_NAME");
    tauri_build::try_build(
        tauri_build::Attributes::new()
            .app_manifest(tauri_build::AppManifest::new().commands(COMMANDS)),
    )
    .expect("tauri build script failed");
}
