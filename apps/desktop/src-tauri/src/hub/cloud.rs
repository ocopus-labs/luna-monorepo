//! The hub's (and a till's) calls to the cloud API, made from Rust with the
//! device's own session: the bearer token plus the TAURI-03 signature over
//! each request (`deviceSigningPayload`), exactly as the web app's bearer
//! transport sends them. Nothing here is reachable from the page.

use std::sync::atomic::{AtomicI64, Ordering};
use std::sync::Arc;
use std::time::Duration;

use serde::Deserialize;
use serde_json::Value;

use super::signer::{now_ms, sign_request, HubSigner};
use super::trust::{KeysResponse, HEADER_DEVICE, HEADER_SIG, HEADER_TS};
use crate::error::{CmdError, CmdResult};

/// CAT-9: the wire level this hub speaks (`@ocopus/domain` `APP_WIRE_VERSION`;
/// `catalog-variants.test.ts` keeps them equal). 2 = item variants: the API
/// serves variant items to it (unmasked) and accepts its relayed batches for
/// businesses that sell by variant.
pub const APP_WIRE_VERSION: &str = "2";
const APP_VERSION_HEADER: &str = "x-ocopus-app-version";

/// Who the requests are made as.
pub trait CloudAuth: Send + Sync + 'static {
    /// The device's bearer token (None when nobody is signed in).
    fn bearer(&self) -> CmdResult<Option<String>>;
    fn signer(&self) -> Arc<dyn HubSigner>;
    /// `x-ocopus-client: desktop/<version>`.
    fn client_header(&self) -> String;
}

/// One `pos/changes` page (`ChangeFeedResponseDto`).
#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ChangesPage {
    pub cursor: String,
    pub more: bool,
    pub changes: Vec<ChangeEntry>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ChangeEntry {
    pub entity: String,
    pub entity_id: String,
    pub op: String,
    pub version: i64,
    #[serde(default)]
    pub data: Option<Value>,
}

pub enum Changes {
    Page(ChangesPage),
    /// 410 `CHANGES_CURSOR_EXPIRED`: start again from `minCursor`.
    Expired,
}

pub fn unreachable() -> CmdError {
    CmdError::new("HUB_CLOUD_UNREACHABLE", "The cloud can't be reached.")
}

fn refused(status: u16) -> CmdError {
    match status {
        401 => CmdError::new("HUB_CLOUD_SIGNED_OUT", "Sign in on the hub PC again."),
        403 => CmdError::new("HUB_CLOUD_REFUSED", "The cloud refused the hub."),
        _ => CmdError::new("HUB_CLOUD_FAILED", format!("The cloud answered {status}.")),
    }
}

/// LAN-02: whether the cloud answers the hub. Any HTTP answer from the API
/// (whatever its status) means the cloud is reachable; a connection that
/// fails or times out, or a gateway error in front of it, means it isn't.
/// Starts as "down since now" until something answers, so a hub that starts
/// with the internet already down takes over 40 s later.
pub struct Reach {
    /// Unix ms of the first failure in the current outage; 0 = reachable.
    down_since: AtomicI64,
}

impl Reach {
    fn new() -> Self {
        Self {
            down_since: AtomicI64::new(now_ms().max(1)),
        }
    }

    pub fn ok(&self) {
        self.down_since.store(0, Ordering::SeqCst);
    }

    pub fn fail(&self) {
        let _ = self.down_since.compare_exchange(
            0,
            now_ms().max(1),
            Ordering::SeqCst,
            Ordering::SeqCst,
        );
    }

    /// When the current outage began, or None while the cloud answers.
    pub fn down_since(&self) -> Option<i64> {
        match self.down_since.load(Ordering::SeqCst) {
            0 => None,
            t => Some(t),
        }
    }
}

#[derive(Clone)]
pub struct CloudClient {
    origin: String,
    auth: Arc<dyn CloudAuth>,
    http: reqwest::Client,
    reach: Arc<Reach>,
}

impl CloudClient {
    /// `origin` = the API origin (`https://api.example.in`), no trailing slash.
    pub fn new(origin: &str, auth: Arc<dyn CloudAuth>) -> CmdResult<Self> {
        // reqwest's rustls backend needs a process-wide provider (the updater
        // installs the same one; whichever runs first wins, both are ring).
        let _ = rustls::crypto::ring::default_provider().install_default();
        let http = reqwest::Client::builder()
            .connect_timeout(Duration::from_secs(5))
            .timeout(Duration::from_secs(30))
            .build()
            .map_err(|_| CmdError::new("HUB_CLOUD_FAILED", "No HTTP client."))?;
        Ok(Self {
            origin: origin.trim_end_matches('/').to_owned(),
            auth,
            http,
            reach: Arc::new(Reach::new()),
        })
    }

    /// Whether the cloud answers (LAN-02 authority).
    pub fn reach(&self) -> &Reach {
        &self.reach
    }

    pub fn origin(&self) -> &str {
        &self.origin
    }

    pub fn signer(&self) -> Arc<dyn HubSigner> {
        self.auth.signer()
    }

    pub fn auth(&self) -> Arc<dyn CloudAuth> {
        Arc::clone(&self.auth)
    }

    async fn send(
        &self,
        method: reqwest::Method,
        path: &str,
        query: &[(&str, &str)],
        body: Option<Vec<u8>>,
    ) -> CmdResult<(u16, Vec<u8>)> {
        let token = self.auth.bearer()?;
        let signer = self.auth.signer();
        let headers = sign_request(signer.as_ref(), now_ms(), method.as_str(), path)?;
        let mut req = self
            .http
            .request(method, format!("{}{}", self.origin, path))
            .query(query)
            .header(HEADER_DEVICE, headers.device_id)
            .header(HEADER_TS, headers.timestamp)
            .header(HEADER_SIG, headers.signature)
            .header("x-ocopus-client", self.auth.client_header())
            .header(APP_VERSION_HEADER, APP_WIRE_VERSION);
        if let Some(token) = token {
            req = req.bearer_auth(token);
        }
        if let Some(body) = body {
            req = req.header("content-type", "application/json").body(body);
        }
        let res = match req.send().await {
            Ok(r) => r,
            Err(_) => {
                self.reach.fail();
                return Err(unreachable());
            }
        };
        let status = res.status().as_u16();
        let bytes = match res.bytes().await {
            Ok(b) => b,
            Err(_) => {
                self.reach.fail();
                return Err(unreachable());
            }
        };
        // An answer from a gateway in front of the API (502/503/504) is not
        // the API answering.
        if matches!(status, 502..=504) {
            self.reach.fail();
        } else {
            self.reach.ok();
        }
        Ok((status, bytes.to_vec()))
    }

    async fn get_json<T: for<'de> Deserialize<'de>>(
        &self,
        path: &str,
        query: &[(&str, &str)],
    ) -> CmdResult<T> {
        let (status, body) = self.send(reqwest::Method::GET, path, query, None).await?;
        if !(200..300).contains(&status) {
            return Err(refused(status));
        }
        serde_json::from_slice(&body)
            .map_err(|_| CmdError::new("HUB_CLOUD_FAILED", "The cloud's answer was unreadable."))
    }

    /// `GET /business/:id/devices/keys` (LAN-01).
    pub async fn device_keys(&self, business_id: &str) -> CmdResult<KeysResponse> {
        self.get_json(&format!("/api/v1/business/{business_id}/devices/keys"), &[])
            .await
    }

    /// `GET /business/:id/sync-state` → `changes.minCursor`.
    pub async fn min_cursor(&self, business_id: &str) -> CmdResult<String> {
        let state: Value = self
            .get_json(&format!("/api/v1/business/{business_id}/sync-state"), &[])
            .await?;
        state["changes"]["minCursor"]
            .as_str()
            .map(str::to_owned)
            .ok_or_else(|| CmdError::new("HUB_CLOUD_FAILED", "No change-feed cursor."))
    }

    /// `GET /business/:id/pos/changes?since=…&view=staff`: the hub's replica
    /// never holds more than STAFF may see (every LAN till reads it).
    pub async fn changes(&self, business_id: &str, since: &str) -> CmdResult<Changes> {
        let path = format!("/api/v1/business/{business_id}/pos/changes");
        let (status, body) = self
            .send(
                reqwest::Method::GET,
                &path,
                &[("since", since), ("limit", "500"), ("view", "staff")],
                None,
            )
            .await?;
        if status == 410 {
            return Ok(Changes::Expired);
        }
        if !(200..300).contains(&status) {
            return Err(refused(status));
        }
        serde_json::from_slice(&body)
            .map(Changes::Page)
            .map_err(|_| CmdError::new("HUB_CLOUD_FAILED", "The change feed was unreadable."))
    }

    /// `POST /business/:id/sync/commands` with the bytes as given (the tills'
    /// signed commands are forwarded verbatim inside the envelope). Returns
    /// the cloud's status and body.
    pub async fn post_sync(&self, business_id: &str, body: Vec<u8>) -> CmdResult<(u16, Vec<u8>)> {
        self.send(
            reqwest::Method::POST,
            &format!("/api/v1/business/{business_id}/sync/commands"),
            &[],
            Some(body),
        )
        .await
    }

    /// LAN-02: is the API there? `GET /health/live` (no session needed).
    pub async fn probe(&self) -> bool {
        matches!(
            self.send(reqwest::Method::GET, "/health/live", &[], None).await,
            Ok((s, _)) if (200..500).contains(&s)
        )
    }

    /// LAN-02: the POS menu (`GET /business/:id/menu`), raw JSON text.
    pub async fn menu(&self, business_id: &str) -> CmdResult<String> {
        self.get_text(&format!("/api/v1/business/{business_id}/menu"))
            .await
    }

    /// LAN-02: the offline pricing kit (`GET /business/:id/sync/pricing`), raw JSON text.
    pub async fn pricing_kit(&self, business_id: &str) -> CmdResult<String> {
        self.get_text(&format!("/api/v1/business/{business_id}/sync/pricing"))
            .await
    }

    /// RX-18 (CAT-10b): what changed in the menu since the revision the hub
    /// holds (`GET /business/:id/menu/changes?since=`), raw JSON text.
    pub async fn menu_changes(&self, business_id: &str, since: i64) -> CmdResult<String> {
        let since = since.to_string();
        self.get_text_query(
            &format!("/api/v1/business/{business_id}/menu/changes"),
            &[("since", since.as_str())],
        )
        .await
    }

    async fn get_text(&self, path: &str) -> CmdResult<String> {
        self.get_text_query(path, &[]).await
    }

    async fn get_text_query(&self, path: &str, query: &[(&str, &str)]) -> CmdResult<String> {
        let (status, body) = self.send(reqwest::Method::GET, path, query, None).await?;
        if !(200..300).contains(&status) {
            return Err(refused(status));
        }
        String::from_utf8(body)
            .map_err(|_| CmdError::new("HUB_CLOUD_FAILED", "The cloud's answer was unreadable."))
    }

    /// `POST /devices/:id/heartbeat` with the hub's status (LAN-01).
    pub async fn heartbeat(&self, hub_status: Value) -> CmdResult<()> {
        let id = self.auth.signer().device_id().to_owned();
        let body = serde_json::to_vec(&serde_json::json!({ "hub": hub_status }))
            .map_err(|_| CmdError::invalid("bad status"))?;
        let (status, _) = self
            .send(
                reqwest::Method::POST,
                &format!("/api/v1/devices/{id}/heartbeat"),
                &[],
                Some(body),
            )
            .await?;
        if (200..300).contains(&status) {
            Ok(())
        } else {
            Err(refused(status))
        }
    }
}

/// The relayed envelope: the tills' commands verbatim (each keeps its own
/// capture signature), plus `via` = the hub's device id (offline-write-brief
/// §10.4). Built by splicing so no command is ever re-serialised: a command's
/// signature covers its canonical bytes, and the server re-derives them, but
/// passing them through untouched keeps the hub out of the trust path.
pub fn via_envelope(
    commands_json: &[&serde_json::value::RawValue],
    hub_device_id: &str,
) -> Vec<u8> {
    let mut out = Vec::with_capacity(
        commands_json
            .iter()
            .map(|c| c.get().len() + 1)
            .sum::<usize>()
            + 64,
    );
    out.extend_from_slice(b"{\"via\":");
    out.extend_from_slice(
        serde_json::to_string(hub_device_id)
            .unwrap_or_else(|_| "\"\"".into())
            .as_bytes(),
    );
    out.extend_from_slice(b",\"commands\":[");
    for (i, c) in commands_json.iter().enumerate() {
        if i > 0 {
            out.push(b',');
        }
        out.extend_from_slice(c.get().as_bytes());
    }
    out.extend_from_slice(b"]}");
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_envelope_keeps_each_command_byte_for_byte() {
        let a: Box<serde_json::value::RawValue> =
            serde_json::from_str(r#"{"id":"c1","z":1,"a":{"k":"v"},"sig":"S1"}"#).unwrap();
        let b: Box<serde_json::value::RawValue> =
            serde_json::from_str(r#"{"id":"c2","sig":"S2"}"#).unwrap();
        let out = via_envelope(&[&a, &b], "hub-1");
        assert_eq!(
            String::from_utf8(out).unwrap(),
            r#"{"via":"hub-1","commands":[{"id":"c1","z":1,"a":{"k":"v"},"sig":"S1"},{"id":"c2","sig":"S2"}]}"#
        );
    }
}
