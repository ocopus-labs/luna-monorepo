//! The hub's live link to the cloud: the `/orders` Socket.IO namespace,
//! spoken directly over one WebSocket (Engine.IO v4, Socket.IO v5), with the
//! same device auth the apps send (`{ token, deviceId, timestamp,
//! signature }` over `deviceSigningPayload(GET /socket.io)`).
//!
//! Only what the hub needs: connect to the namespace, join `business:<id>`,
//! answer pings, and hand each relayed event (`order:*`, `item:status`, …)
//! to the hub, which fans it out to the LAN and refreshes its replica. A
//! full Socket.IO client crate would bring its own TLS and HTTP stack.

use std::sync::Arc;
use std::time::Duration;

use futures_util::{SinkExt, StreamExt};
use serde_json::{json, Value};
use tokio_tungstenite::tungstenite::client::IntoClientRequest;
use tokio_tungstenite::tungstenite::Message;

use super::cloud::CloudAuth;
use super::net::{self, BoxIo};
use super::signer::{now_ms, signing_payload};
use crate::error::{CmdError, CmdResult};

pub const NAMESPACE: &str = "/orders";

/// One Engine.IO / Socket.IO frame the hub cares about.
#[derive(Debug, PartialEq)]
pub enum Frame {
    /// Engine.IO open (`0{…}`).
    Open,
    /// Engine.IO ping (`2`): answer `3`.
    Ping,
    /// Namespace connected (`40/orders,{…}`).
    Connected,
    /// Namespace refused (`44/orders,{…}`).
    Refused(String),
    /// An event (`42/orders,["name",data]`).
    Event(String, Value),
    /// An ack (`43/orders,<id>[…]`).
    Ack(u64, Value),
    Other,
}

/// Parse one text frame.
pub fn parse(text: &str) -> Frame {
    let mut chars = text.chars();
    match chars.next() {
        Some('0') => return Frame::Open,
        Some('2') => return Frame::Ping,
        Some('4') => {}
        _ => return Frame::Other,
    }
    let rest = &text[1..];
    let Some(kind) = rest.chars().next() else {
        return Frame::Other;
    };
    let mut body = &rest[1..];
    // Our namespace only.
    if let Some(after) = body.strip_prefix(NAMESPACE) {
        body = after.strip_prefix(',').unwrap_or(after);
    } else if body.starts_with('/') {
        return Frame::Other;
    }
    let digits: String = body.chars().take_while(|c| c.is_ascii_digit()).collect();
    let ack_id = digits.parse::<u64>().ok();
    let json_part = &body[digits.len()..];
    let value: Value = serde_json::from_str(json_part).unwrap_or(Value::Null);
    match kind {
        '0' => Frame::Connected,
        '4' => Frame::Refused(
            value["message"]
                .as_str()
                .unwrap_or("refused")
                .chars()
                .take(120)
                .collect(),
        ),
        '2' => match value {
            Value::Array(mut items) if !items.is_empty() => {
                let name = items.remove(0).as_str().unwrap_or_default().to_owned();
                let data = if items.is_empty() {
                    Value::Null
                } else {
                    items.remove(0)
                };
                Frame::Event(name, data)
            }
            _ => Frame::Other,
        },
        '3' => Frame::Ack(ack_id.unwrap_or(0), value),
        _ => Frame::Other,
    }
}

/// The namespace connect frame with the device auth.
pub fn connect_frame(auth: &dyn CloudAuth, now: i64) -> CmdResult<String> {
    let token = auth
        .bearer()?
        .ok_or_else(|| CmdError::new("HUB_CLOUD_SIGNED_OUT", "Sign in on the hub PC again."))?;
    let signer = auth.signer();
    let payload = signing_payload(signer.device_id(), now, "GET", "/socket.io");
    let sig = signer.sign_p256(payload.as_bytes())?;
    use base64::Engine;
    let body = json!({
        "token": token,
        "deviceId": signer.device_id(),
        "timestamp": now.to_string(),
        "signature": base64::engine::general_purpose::URL_SAFE_NO_PAD.encode(sig),
    });
    Ok(format!("40{NAMESPACE},{body}"))
}

pub fn join_frame(business_id: &str) -> String {
    format!("42{NAMESPACE},{}", json!(["join:business", business_id]))
}

/// `https://api.x` → (`wss://api.x/socket.io/?EIO=4&transport=websocket`, tls?, host, port).
fn socket_url(origin: &str) -> CmdResult<(url::Url, bool)> {
    let mut url = url::Url::parse(origin).map_err(|_| CmdError::invalid("bad API origin"))?;
    let tls = match url.scheme() {
        "https" => true,
        "http" => false,
        _ => return Err(CmdError::invalid("bad API origin")),
    };
    url.set_scheme(if tls { "wss" } else { "ws" })
        .map_err(|_| CmdError::invalid("bad API origin"))?;
    url.set_path("/socket.io/");
    url.set_query(Some("EIO=4&transport=websocket"));
    Ok((url, tls))
}

async fn open_stream(url: &url::Url, tls: bool) -> CmdResult<BoxIo> {
    let host = url
        .host_str()
        .ok_or_else(|| CmdError::invalid("bad API origin"))?;
    let port = url
        .port_or_known_default()
        .unwrap_or(if tls { 443 } else { 80 });
    let addr = tokio::net::lookup_host((host, port))
        .await
        .map_err(|_| super::cloud::unreachable())?
        .next()
        .ok_or_else(super::cloud::unreachable)?;
    let tcp = net::tcp(addr, Duration::from_secs(5))
        .await
        .map_err(|_| super::cloud::unreachable())?;
    if !tls {
        return Ok(Box::new(tcp));
    }
    use rustls_platform_verifier::BuilderVerifierExt;
    let config = rustls::ClientConfig::builder_with_provider(super::tls::provider())
        .with_safe_default_protocol_versions()
        .and_then(|b| b.with_platform_verifier())
        .map_err(|_| super::cloud::unreachable())?
        .with_no_client_auth();
    let name = rustls::pki_types::ServerName::try_from(host.to_owned())
        .map_err(|_| CmdError::invalid("bad API origin"))?;
    let stream = net::tls(tcp, Arc::new(config), name, Duration::from_secs(10))
        .await
        .map_err(|_| super::cloud::unreachable())?;
    Ok(Box::new(stream))
}

/// Run one connection until it drops: connect, join, then hand every event
/// to `on_event`. `on_up` runs once the join is acknowledged.
pub async fn run_once(
    origin: &str,
    business_id: &str,
    auth: &dyn CloudAuth,
    client_header: &str,
    on_up: &(dyn Fn() + Send + Sync),
    on_event: &(dyn Fn(&str, Value) + Send + Sync),
) -> CmdResult<()> {
    let (url, tls) = socket_url(origin)?;
    let io = open_stream(&url, tls).await?;
    let mut request = url
        .as_str()
        .into_client_request()
        .map_err(|_| CmdError::invalid("bad API origin"))?;
    if let Ok(v) = client_header.parse() {
        request.headers_mut().insert("x-ocopus-client", v);
    }
    let (mut ws, _) = tokio::time::timeout(
        Duration::from_secs(10),
        tokio_tungstenite::client_async(request, io),
    )
    .await
    .map_err(|_| super::cloud::unreachable())?
    .map_err(|_| super::cloud::unreachable())?;

    let mut joined = false;
    // The server pings every ~25 s; no frame for 60 s = a dead link.
    loop {
        let next = tokio::time::timeout(Duration::from_secs(60), ws.next())
            .await
            .map_err(|_| super::cloud::unreachable())?;
        let Some(msg) = next else {
            return Err(super::cloud::unreachable());
        };
        let msg = msg.map_err(|_| super::cloud::unreachable())?;
        let text = match msg {
            Message::Text(t) => t.to_string(),
            Message::Close(_) => return Err(super::cloud::unreachable()),
            _ => continue,
        };
        match parse(&text) {
            Frame::Open => {
                let frame = connect_frame(auth, now_ms())?;
                ws.send(Message::text(frame))
                    .await
                    .map_err(|_| super::cloud::unreachable())?;
            }
            Frame::Ping => {
                ws.send(Message::text("3"))
                    .await
                    .map_err(|_| super::cloud::unreachable())?;
            }
            Frame::Connected => {
                ws.send(Message::text(join_frame(business_id)))
                    .await
                    .map_err(|_| super::cloud::unreachable())?;
            }
            Frame::Refused(_) => {
                return Err(CmdError::new(
                    "HUB_CLOUD_REFUSED",
                    "The cloud refused the hub's live connection.",
                ))
            }
            // NestJS answers a join with an event: `joined`, or `error`
            // with a code (`wsError`) when the hub may not join.
            Frame::Event(name, _) if name == "joined" => {
                if !joined {
                    joined = true;
                    on_up();
                }
            }
            Frame::Event(name, _) if name == "error" && !joined => {
                return Err(CmdError::new(
                    "HUB_CLOUD_REFUSED",
                    "The cloud refused the hub's live connection.",
                ));
            }
            Frame::Event(name, data) => on_event(&name, data),
            _ => {}
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_the_frames_the_hub_uses() {
        assert_eq!(parse(r#"0{"sid":"x","pingInterval":25000}"#), Frame::Open);
        assert_eq!(parse("2"), Frame::Ping);
        assert_eq!(parse(r#"40/orders,{"sid":"y"}"#), Frame::Connected);
        assert_eq!(
            parse(r#"44/orders,{"message":"nope"}"#),
            Frame::Refused("nope".into())
        );
        assert_eq!(
            parse(r#"42/orders,["order:created",{"id":"o1"}]"#),
            Frame::Event("order:created".into(), json!({"id":"o1"}))
        );
        assert_eq!(
            parse(r#"43/orders,1[{"ok":true}]"#),
            Frame::Ack(1, json!([{"ok":true}]))
        );
        // Another namespace's traffic is ignored.
        assert_eq!(parse(r#"42/waitlist,["x",{}]"#), Frame::Other);
        assert_eq!(join_frame("b1"), r#"42/orders,["join:business","b1"]"#);
    }

    #[test]
    fn builds_the_socket_url_from_the_api_origin() {
        let (u, tls) = socket_url("https://api.example.in").unwrap();
        assert!(tls);
        assert_eq!(
            u.as_str(),
            "wss://api.example.in/socket.io/?EIO=4&transport=websocket"
        );
        let (u, tls) = socket_url("http://127.0.0.1:3917").unwrap();
        assert!(!tls);
        assert_eq!(
            u.as_str(),
            "ws://127.0.0.1:3917/socket.io/?EIO=4&transport=websocket"
        );
    }
}
