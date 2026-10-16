//! Network plumbing shared by the hub and its clients: which addresses the
//! hub binds (private interfaces only), a boxed byte stream so plain and TLS
//! connections share one code path, and HTTP/1 requests over such a stream.

use std::net::{IpAddr, Ipv4Addr};
use std::sync::Arc;
use std::time::Duration;

use http_body_util::{BodyExt, Full, Limited};
use hyper::body::Bytes;
use tokio::io::{AsyncRead, AsyncWrite};
use tokio::net::TcpStream;

use crate::error::{CmdError, CmdResult};

/// Any connected byte stream (TCP, or TLS over TCP).
pub trait Io: AsyncRead + AsyncWrite + Unpin + Send {}
impl<T: AsyncRead + AsyncWrite + Unpin + Send> Io for T {}
pub type BoxIo = Box<dyn Io>;

/// RFC 1918 private ranges and IPv4 link-local (a hub cabled straight to a
/// switch with no DHCP). Never a public address: the hub is LAN-only.
pub fn is_private_v4(ip: Ipv4Addr) -> bool {
    ip.is_private() || ip.is_link_local()
}

/// The addresses the hub binds: every up, non-loopback interface with a
/// private IPv4 address.
pub fn private_addresses() -> Vec<Ipv4Addr> {
    let mut out: Vec<Ipv4Addr> = if_addrs::get_if_addrs()
        .unwrap_or_default()
        .into_iter()
        .filter(|i| !i.is_loopback())
        .filter_map(|i| match i.ip() {
            IpAddr::V4(v4) if is_private_v4(v4) => Some(v4),
            _ => None,
        })
        .collect();
    out.sort();
    out.dedup();
    out
}

/// Connect with a timeout.
pub async fn tcp(addr: std::net::SocketAddr, timeout: Duration) -> CmdResult<TcpStream> {
    let stream = tokio::time::timeout(timeout, TcpStream::connect(addr))
        .await
        .map_err(|_| CmdError::new("HUB_UNREACHABLE", "The hub didn't answer."))?
        .map_err(|_| CmdError::new("HUB_UNREACHABLE", "The hub didn't answer."))?;
    let _ = stream.set_nodelay(true);
    Ok(stream)
}

/// TLS over a connected stream with the given client config.
pub async fn tls(
    stream: TcpStream,
    config: Arc<rustls::ClientConfig>,
    name: rustls::pki_types::ServerName<'static>,
    timeout: Duration,
) -> CmdResult<tokio_rustls::client::TlsStream<TcpStream>> {
    let connector = tokio_rustls::TlsConnector::from(config);
    tokio::time::timeout(timeout, connector.connect(name, stream))
        .await
        .map_err(|_| CmdError::new("HUB_UNREACHABLE", "The hub didn't finish the handshake."))?
        .map_err(|_| CmdError::new("HUB_UNTRUSTED", "That isn't this business's hub."))
}

/// The largest response body read from a hub or the cloud socket handshake.
pub const MAX_RESPONSE: usize = 8 * 1024 * 1024;

/// One HTTP/1.1 request over a fresh stream. Returns status and body.
pub async fn http1(
    io: BoxIo,
    request: hyper::Request<Full<Bytes>>,
    timeout: Duration,
) -> CmdResult<(u16, Vec<u8>)> {
    let fail = || CmdError::new("HUB_UNREACHABLE", "The hub stopped answering.");
    let work = async {
        let (mut sender, conn) =
            hyper::client::conn::http1::handshake(hyper_util::rt::TokioIo::new(io))
                .await
                .map_err(|_| fail())?;
        tokio::spawn(async move {
            let _ = conn.await;
        });
        let res = sender.send_request(request).await.map_err(|_| fail())?;
        let status = res.status().as_u16();
        let body = Limited::new(res.into_body(), MAX_RESPONSE)
            .collect()
            .await
            .map_err(|_| fail())?
            .to_bytes();
        Ok::<_, CmdError>((status, body.to_vec()))
    };
    tokio::time::timeout(timeout, work)
        .await
        .map_err(|_| fail())?
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_private_addresses_count() {
        assert!(is_private_v4(Ipv4Addr::new(192, 168, 1, 20)));
        assert!(is_private_v4(Ipv4Addr::new(10, 0, 0, 5)));
        assert!(is_private_v4(Ipv4Addr::new(172, 16, 4, 1)));
        assert!(is_private_v4(Ipv4Addr::new(169, 254, 3, 9)));
        assert!(!is_private_v4(Ipv4Addr::new(8, 8, 8, 8)));
        assert!(!is_private_v4(Ipv4Addr::new(172, 32, 0, 1)));
        assert!(!is_private_v4(Ipv4Addr::new(100, 64, 0, 1)));
        // Whatever this machine has, none of it is public.
        assert!(private_addresses().into_iter().all(is_private_v4));
    }
}
