//! Pure pieces of the desktop shell, kept apart from the Tauri wiring so they
//! are unit-tested: which URLs the app opens in the browser, which deep links
//! it accepts, file names for the save dialog, and the kiosk settings file.

use serde::{Deserialize, Serialize};
use url::Url;

use crate::error::{CmdError, CmdResult};

/// The API origin this build talks to (`PUBLIC_API_BASE`), baked in at
/// compile time by scripts/desktop.mjs. `None` in a build made without it.
pub fn api_origin() -> Option<&'static str> {
    option_env!("OCOPUS_API_ORIGIN").filter(|s| !s.is_empty())
}

/// The system-browser sign-in (TAURI-07): only the API's own sign-in pages,
/// never an arbitrary URL from the page.
pub fn check_auth_url(raw: &str, api_origin: Option<&str>) -> CmdResult<Url> {
    let refuse = || CmdError::invalid("The app only opens its own sign-in page.");
    if raw.len() > 4096 {
        return Err(refuse());
    }
    let url = Url::parse(raw).map_err(|_| refuse())?;
    let api = api_origin
        .and_then(|o| Url::parse(o).ok())
        .ok_or_else(refuse)?;
    let same_origin = url.scheme() == api.scheme()
        && url.host_str() == api.host_str()
        && url.port_or_known_default() == api.port_or_known_default();
    let secure = url.scheme() == "https"
        || (url.scheme() == "http"
            && matches!(url.host_str(), Some("localhost") | Some("127.0.0.1")));
    if !same_origin || !secure || !url.username().is_empty() || url.password().is_some() {
        return Err(refuse());
    }
    Ok(url)
}

/// The app's own scheme (`ocopus://…`): pairing links and the sign-in
/// callback. Anything else is dropped before it reaches the page.
pub const DEEP_LINK_SCHEME: &str = "ocopus";

pub fn accept_deep_link(raw: &str) -> Option<String> {
    if raw.len() > 2048 {
        return None;
    }
    let url = Url::parse(raw).ok()?;
    (url.scheme() == DEEP_LINK_SCHEME).then(|| url.to_string())
}

/// A file name Windows accepts, without any path in it.
pub fn safe_file_name(raw: &str) -> String {
    let cleaned: String = raw
        .chars()
        .map(|c| {
            if c.is_control() || "<>:\"/\\|?*".contains(c) {
                '_'
            } else {
                c
            }
        })
        .collect();
    let trimmed = cleaned.trim().trim_matches('.').trim();
    let mut name: String = trimmed.chars().take(120).collect();
    let stem = name.split('.').next().unwrap_or("").to_ascii_uppercase();
    const RESERVED: [&str; 22] = [
        "CON", "PRN", "AUX", "NUL", "COM1", "COM2", "COM3", "COM4", "COM5", "COM6", "COM7", "COM8",
        "COM9", "LPT1", "LPT2", "LPT3", "LPT4", "LPT5", "LPT6", "LPT7", "LPT8", "LPT9",
    ];
    if name.is_empty() || RESERVED.contains(&stem.as_str()) {
        name = format!(
            "download{}",
            if name.is_empty() {
                String::new()
            } else {
                format!("-{name}")
            }
        );
    }
    name
}

/// Largest file the app saves (an export or report).
pub const MAX_SAVE_BYTES: usize = 50 * 1024 * 1024;

/// What `kiosk_set_lock` remembers (mirrors the Android plugin's
/// `lockPreference`): keyed by device id so a re-pair starts fresh.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LockPreference {
    pub device_id: String,
    pub enabled: bool,
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DesktopSettings {
    #[serde(default)]
    pub lock_preference: Option<LockPreference>,
}

impl DesktopSettings {
    pub fn parse(raw: &str) -> Self {
        serde_json::from_str(raw).unwrap_or_default()
    }
}

/// `KioskStatus` from `@ocopus/capacitor-device`, filled for the desktop: the
/// kiosk is the app full screen and on top with Alt+F4 blocked, applied
/// silently (so `deviceOwner` is true: the web side re-applies it at launch).
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct KioskStatus {
    pub lock_task_mode: &'static str,
    pub device_owner: bool,
    pub lock_task_permitted: bool,
    pub keep_awake: bool,
    pub boot_start: bool,
    pub can_draw_overlays: bool,
    pub ignoring_battery_optimizations: bool,
    pub admin_component: &'static str,
    pub lock_preference: Option<LockPreference>,
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn auth_urls_only_on_the_api_origin() {
        let api = Some("https://api.example.in");
        assert!(check_auth_url("https://api.example.in/api/auth/native/begin?flow=x", api).is_ok());
        assert!(check_auth_url("https://evil.example/api/auth", api).is_err());
        assert!(check_auth_url("https://api.example.in.evil.example/", api).is_err());
        assert!(check_auth_url("http://api.example.in/api/auth", api).is_err());
        assert!(check_auth_url("https://user:pw@api.example.in/", api).is_err());
        assert!(check_auth_url("javascript:alert(1)", api).is_err());
        assert!(check_auth_url("https://api.example.in/", None).is_err());
        let local = Some("http://localhost:3092");
        assert!(check_auth_url("http://localhost:3092/api/auth/x", local).is_ok());
        assert!(check_auth_url("http://localhost:3000/api/auth/x", local).is_err());
    }

    #[test]
    fn deep_links_only_on_our_scheme() {
        assert_eq!(
            accept_deep_link("ocopus://pair/ABCD2345").as_deref(),
            Some("ocopus://pair/ABCD2345")
        );
        assert!(accept_deep_link("ocopus://auth/callback?code=x").is_some());
        assert!(accept_deep_link("https://example.in/pair/x").is_none());
        assert!(accept_deep_link("file:///C:/Windows").is_none());
        assert!(accept_deep_link(&format!("ocopus://{}", "a".repeat(3000))).is_none());
    }

    #[test]
    fn file_names() {
        assert_eq!(safe_file_name("orders-2026-10.csv"), "orders-2026-10.csv");
        assert_eq!(
            safe_file_name("..\\..\\Windows\\x.exe"),
            "_.._Windows_x.exe"
        );
        assert_eq!(safe_file_name("a/b:c?.csv"), "a_b_c_.csv");
        assert_eq!(safe_file_name("CON.txt"), "download-CON.txt");
        assert_eq!(safe_file_name("  ..  "), "download");
        assert_eq!(safe_file_name(&"x".repeat(300)).len(), 120);
    }

    #[test]
    fn settings_parse_leniently() {
        assert_eq!(
            DesktopSettings::parse("not json"),
            DesktopSettings::default()
        );
        let s = DesktopSettings::parse(r#"{"lockPreference":{"deviceId":"d1","enabled":true}}"#);
        assert_eq!(s.lock_preference.unwrap().device_id, "d1");
    }
}
