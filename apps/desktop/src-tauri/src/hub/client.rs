//! A till's (or KDS's) side of the hub (offline-write-brief §10.2-§10.4).
//!
//! - **Find it**: mDNS (`_luna-hub._tcp.local.`, the record naming the
//!   hub's device id), then the last address that worked, then an address a
//!   person typed. Each candidate must pass the pinned-key TLS handshake and
//!   answer `hello` with the expected hub device id.
//! - **Use it**: every request carries the TAURI-03 device headers; batches
//!   go to `POST /hub/v1/commands` (the hub answers with the cloud's answer),
//!   and `/hub/v1/ws` streams the relayed events.

use std::net::{IpAddr, SocketAddr};
use std::sync::Arc;
use std::time::Duration;

use futures_util::{SinkExt, StreamExt};
use http_body_util::Full;
use hyper::body::Bytes;
use serde_json::Value;
use tokio_tungstenite::tungstenite::client::IntoClientRequest;
use tokio_tungstenite::tungstenite::Message;

use super::net::{self, BoxIo};
use super::signer::{now_ms, sign_request, HubSigner};
use super::trust::{HEADER_DEVICE, HEADER_SIG, HEADER_TS};
use super::{API_PREFIX, HUB_PORT};
use crate::error::{CmdError, CmdResult};

const CONNECT: Duration = Duration::from_secs(3);
const REQUEST: Duration = Duration::from_secs(35);

/// How a hub address was found.
#[derive(Debug, Clone, Copy, PartialEq, Eq, serde::Serialize)]
#[serde(rename_all = "lowercase")]
pub enum Source {
    Mdns,
    Last,
    Typed,
    /// LAN-02: the hub PC's own screens following the hub it runs.
    Local,
}

/// `192.168.1.20` or `192.168.1.20:47800` → a private socket address.
pub fn parse_address(raw: &str) -> Option<SocketAddr> {
    let raw = raw.trim();
    let addr = raw.parse::<SocketAddr>().ok().or_else(|| {
        raw.parse::<IpAddr>()
            .ok()
            .map(|ip| SocketAddr::new(ip, HUB_PORT))
    })?;
    match addr.ip() {
        IpAddr::V4(v4) if net::is_private_v4(v4) || v4.is_loopback() => Some(addr),
        _ => None,
    }
}

/// A hub this device can talk to: pinned key, verified identity.
#[derive(Clone)]
pub struct HubLink {
    pub address: SocketAddr,
    tls: Arc<rustls::ClientConfig>,
    signer: Arc<dyn HubSigner>,
}

impl HubLink {
    async fn stream(&self) -> CmdResult<BoxIo> {
        let tcp = net::tcp(self.address, CONNECT).await?;
        let tls = net::tls(
            tcp,
            Arc::clone(&self.tls),
            super::tls::hub_server_name(),
            CONNECT,
        )
        .await?;
        Ok(Box::new(tls))
    }

    async fn request(
        &self,
        method: &str,
        path: &str,
        query: &str,
        body: Option<Vec<u8>>,
    ) -> CmdResult<(u16, Vec<u8>)> {
        let io = self.stream().await?;
        let mut builder = hyper::Request::builder()
            .method(method)
            .uri(if query.is_empty() {
                path.to_owned()
            } else {
                format!("{path}?{query}")
            })
            .header("host", "luna-hub.local");
        if path != format!("{API_PREFIX}/hello") {
            let h = sign_request(self.signer.as_ref(), now_ms(), method, path)?;
            builder = builder
                .header(HEADER_DEVICE, h.device_id)
                .header(HEADER_TS, h.timestamp)
                .header(HEADER_SIG, h.signature);
        }
        let body = match body {
            Some(b) => {
                builder = builder.header("content-type", "application/json");
                Full::new(Bytes::from(b))
            }
            None => Full::new(Bytes::new()),
        };
        let request = builder
            .body(body)
            .map_err(|_| CmdError::invalid("bad hub request"))?;
        net::http1(io, request, REQUEST).await
    }

    /// Connect to `address`: the pinned handshake, then `hello` must name
    /// the expected hub and business.
    pub async fn connect(
        address: SocketAddr,
        business_id: &str,
        hub_device_id: &str,
        hub_spki: &[u8],
        signer: Arc<dyn HubSigner>,
    ) -> CmdResult<Self> {
        let link = Self {
            address,
            tls: super::tls::pinned_client_config(hub_spki)?,
            signer,
        };
        let (status, body) = link
            .request("GET", &format!("{API_PREFIX}/hello"), "", None)
            .await?;
        let hello: Value = serde_json::from_slice(&body).unwrap_or(Value::Null);
        if status != 200
            || hello["hubDeviceId"].as_str() != Some(hub_device_id)
            || hello["businessId"].as_str() != Some(business_id)
        {
            return Err(CmdError::new(
                "HUB_UNTRUSTED",
                "That isn't this business's hub.",
            ));
        }
        Ok(link)
    }

    /// Forward an outbox batch (`{ commands }`, the stored canonical bytes).
    pub async fn send_commands(&self, body: Vec<u8>) -> CmdResult<(u16, Vec<u8>)> {
        self.request("POST", &format!("{API_PREFIX}/commands"), "", Some(body))
            .await
    }

    /// The outlet replica (LAN-02: tills read it while the hub is authority).
    pub async fn state(&self) -> CmdResult<(u16, Vec<u8>)> {
        self.request("GET", &format!("{API_PREFIX}/state"), "", None)
            .await
    }

    /// LAN-02: the next outlet call label (`H12`) for the business day.
    pub async fn label(&self, day: &str) -> CmdResult<(u16, Vec<u8>)> {
        let body = serde_json::to_vec(&serde_json::json!({ "day": day }))
            .map_err(|_| CmdError::invalid("bad day"))?;
        self.request("POST", &format!("{API_PREFIX}/labels"), "", Some(body))
            .await
    }

    pub async fn changes(&self, since: i64) -> CmdResult<(u16, Vec<u8>)> {
        self.request(
            "GET",
            &format!("{API_PREFIX}/changes"),
            &format!("since={since}"),
            None,
        )
        .await
    }

    /// Follow the hub's events until the connection drops. `on_event` gets
    /// each event's JSON text.
    pub async fn subscribe(&self, on_event: &(dyn Fn(String) + Send + Sync)) -> CmdResult<()> {
        let path = format!("{API_PREFIX}/ws");
        let io = self.stream().await?;
        let mut request = format!("wss://luna-hub.local{path}")
            .into_client_request()
            .map_err(|_| CmdError::invalid("bad hub request"))?;
        let h = sign_request(self.signer.as_ref(), now_ms(), "GET", &path)?;
        let headers = request.headers_mut();
        for (name, value) in [
            (HEADER_DEVICE, h.device_id),
            (HEADER_TS, h.timestamp),
            (HEADER_SIG, h.signature),
        ] {
            if let Ok(v) = value.parse() {
                headers.insert(name, v);
            }
        }
        let lost = || CmdError::new("HUB_UNREACHABLE", "The hub connection dropped.");
        let (mut ws, _) =
            tokio::time::timeout(CONNECT, tokio_tungstenite::client_async(request, io))
                .await
                .map_err(|_| lost())?
                .map_err(|_| CmdError::new("HUB_UNTRUSTED", "The hub refused this device."))?;
        loop {
            // The hub pings every 20 s.
            let next = tokio::time::timeout(Duration::from_secs(45), ws.next())
                .await
                .map_err(|_| lost())?;
            match next {
                Some(Ok(Message::Text(t))) => on_event(t.to_string()),
                Some(Ok(Message::Ping(p))) => {
                    let _ = ws.send(Message::Pong(p)).await;
                }
                Some(Ok(Message::Close(_))) | None | Some(Err(_)) => return Err(lost()),
                _ => {}
            }
        }
    }
}

/// Try the candidates in order (mDNS, last, typed); the first that passes
/// the pin and `hello` wins.
pub async fn discover(
    candidates: &[(SocketAddr, Source)],
    business_id: &str,
    hub_device_id: &str,
    hub_spki: &[u8],
    signer: Arc<dyn HubSigner>,
) -> Option<(HubLink, Source)> {
    for (addr, source) in candidates {
        if let Ok(link) = HubLink::connect(
            *addr,
            business_id,
            hub_device_id,
            hub_spki,
            Arc::clone(&signer),
        )
        .await
        {
            return Some((link, *source));
        }
    }
    None
}

/// The candidate list: mDNS results first, then the last and typed addresses.
pub fn candidates(
    mdns: Vec<SocketAddr>,
    last: Option<&str>,
    typed: Option<&str>,
) -> Vec<(SocketAddr, Source)> {
    let mut out: Vec<(SocketAddr, Source)> = mdns.into_iter().map(|a| (a, Source::Mdns)).collect();
    for (raw, source) in [(last, Source::Last), (typed, Source::Typed)] {
        if let Some(addr) = raw.and_then(parse_address) {
            if !out.iter().any(|(a, _)| *a == addr) {
                out.push((addr, source));
            }
        }
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn typed_addresses_get_the_hub_port_and_must_be_private() {
        assert_eq!(
            parse_address("192.168.1.20"),
            Some("192.168.1.20:47800".parse().unwrap())
        );
        assert_eq!(
            parse_address(" 10.0.0.9:47801 "),
            Some("10.0.0.9:47801".parse().unwrap())
        );
        assert_eq!(parse_address("8.8.8.8"), None);
        assert_eq!(parse_address("hub.example.in"), None);
    }

    #[test]
    fn candidates_go_mdns_then_last_then_typed_without_repeats() {
        let m: SocketAddr = "192.168.1.20:47800".parse().unwrap();
        let list = candidates(vec![m], Some("192.168.1.20:47800"), Some("192.168.1.30"));
        assert_eq!(
            list,
            vec![
                (m, Source::Mdns),
                ("192.168.1.30:47800".parse().unwrap(), Source::Typed)
            ]
        );
        let list = candidates(vec![], Some("192.168.1.21"), None);
        assert_eq!(list[0].1, Source::Last);
    }
}
