//! What a print command may reach (tauri-offline-brief §3.10 security): the
//! LAN, not the internet. A LAN target must be a private, loopback or
//! link-local address (a hostname must resolve only to those), on an
//! unprivileged port, so the print command can't be turned into a way to
//! send bytes to arbitrary hosts or to well-known services (SSH, SMTP, HTTP)
//! on the network.

use std::net::{IpAddr, Ipv4Addr, Ipv6Addr, SocketAddr, ToSocketAddrs};

use crate::error::{CmdError, CmdResult};

/// Raw ESC/POS port printers use; any unprivileged port is accepted for the
/// odd printer server that moved it.
pub const DEFAULT_PORT: u16 = 9100;
pub const MIN_PORT: u16 = 1024;

/// Largest job we move: a long raster receipt at 80 mm is ~200 KB.
pub const MAX_JOB_BYTES: usize = 1024 * 1024;

pub fn is_lan_v4(ip: Ipv4Addr) -> bool {
    ip.is_private() || ip.is_loopback() || ip.is_link_local()
}

pub fn is_lan_v6(ip: Ipv6Addr) -> bool {
    let first = ip.segments()[0];
    ip.is_loopback()
        // fc00::/7 unique local
        || (first & 0xfe00) == 0xfc00
        // fe80::/10 link local
        || (first & 0xffc0) == 0xfe80
        || ip.to_ipv4_mapped().is_some_and(is_lan_v4)
}

pub fn is_lan(ip: IpAddr) -> bool {
    match ip {
        IpAddr::V4(v4) => is_lan_v4(v4),
        IpAddr::V6(v6) => is_lan_v6(v6),
    }
}

/// An RFC 1123 hostname (`printer`, `kitchen.local`).
pub fn valid_hostname(host: &str) -> bool {
    !host.is_empty()
        && host.len() <= 253
        && host.split('.').all(|label| {
            !label.is_empty()
                && label.len() <= 63
                && !label.starts_with('-')
                && !label.ends_with('-')
                && label.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-')
        })
        // All-numeric "hostnames" are mistyped addresses.
        && !host.bytes().all(|b| b.is_ascii_digit() || b == b'.')
}

pub fn check_port(port: u32) -> CmdResult<u16> {
    match u16::try_from(port) {
        Ok(p) if p >= MIN_PORT => Ok(p),
        _ => Err(CmdError::new(
            "PRINTER_ADDRESS",
            format!(
                "The printer port must be between {MIN_PORT} and 65535 (usually {DEFAULT_PORT})."
            ),
        )),
    }
}

/// Resolve `host:port` to one address on the LAN, or refuse. The address
/// returned is the one to connect to, so a DNS answer can't change between
/// this check and the connection.
pub fn resolve_lan(host: &str, port: u32) -> CmdResult<SocketAddr> {
    let port = check_port(port)?;
    let host = host.trim();
    let not_lan = || {
        CmdError::new(
            "PRINTER_ADDRESS",
            "Only printers on this network can be used (a 192.168.x.x, 10.x.x.x or 172.16–31.x.x address).",
        )
    };
    if let Ok(ip) = host.parse::<IpAddr>() {
        return if is_lan(ip) {
            Ok(SocketAddr::new(ip, port))
        } else {
            Err(not_lan())
        };
    }
    if !valid_hostname(host) {
        return Err(CmdError::new(
            "PRINTER_ADDRESS",
            "That isn't a printer address.",
        ));
    }
    let addrs: Vec<SocketAddr> = (host, port)
        .to_socket_addrs()
        .map_err(|_| {
            CmdError::new(
                "PRINTER_UNREACHABLE",
                "Couldn't find a printer at that name.",
            )
        })?
        .collect();
    if addrs.is_empty() || !addrs.iter().all(|a| is_lan(a.ip())) {
        return Err(not_lan());
    }
    // Prefer IPv4: most receipt printers have no IPv6.
    Ok(*addrs.iter().find(|a| a.is_ipv4()).unwrap_or(&addrs[0]))
}

/// A Windows printer name as the spooler lists it.
pub fn valid_printer_name(name: &str) -> bool {
    !name.trim().is_empty() && name.chars().count() <= 256 && !name.chars().any(char::is_control)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn lan_ranges() {
        for ok in [
            "192.168.1.50",
            "10.0.0.7",
            "172.16.4.2",
            "172.31.255.1",
            "127.0.0.1",
            "169.254.3.3",
        ] {
            assert!(is_lan(ok.parse().unwrap()), "{ok}");
        }
        for no in [
            "8.8.8.8",
            "172.32.0.1",
            "100.64.0.1",
            "1.1.1.1",
            "0.0.0.0",
            "255.255.255.255",
        ] {
            assert!(!is_lan(no.parse().unwrap()), "{no}");
        }
        for ok in ["::1", "fd12:3456::1", "fe80::1", "::ffff:192.168.0.9"] {
            assert!(is_lan(ok.parse().unwrap()), "{ok}");
        }
        for no in ["2001:4860::8888", "::ffff:8.8.8.8"] {
            assert!(!is_lan(no.parse().unwrap()), "{no}");
        }
    }

    #[test]
    fn ports() {
        assert_eq!(check_port(9100).unwrap(), 9100);
        assert!(check_port(22).is_err());
        assert!(check_port(443).is_err());
        assert!(check_port(0).is_err());
        assert!(check_port(70000).is_err());
    }

    #[test]
    fn resolves_literals_and_refuses_the_internet() {
        assert_eq!(
            resolve_lan("192.168.1.50", 9100).unwrap().to_string(),
            "192.168.1.50:9100"
        );
        assert_eq!(resolve_lan(" 127.0.0.1 ", 9100).unwrap().port(), 9100);
        assert_eq!(
            resolve_lan("8.8.8.8", 9100).unwrap_err().code,
            "PRINTER_ADDRESS"
        );
        assert_eq!(
            resolve_lan("192.168.1.50", 80).unwrap_err().code,
            "PRINTER_ADDRESS"
        );
        assert_eq!(
            resolve_lan("bad host!", 9100).unwrap_err().code,
            "PRINTER_ADDRESS"
        );
        assert!(resolve_lan("localhost", 9100).unwrap().ip().is_loopback());
    }

    #[test]
    fn hostnames_and_printer_names() {
        assert!(valid_hostname("kitchen-printer.local"));
        assert!(!valid_hostname("-bad.local"));
        assert!(!valid_hostname("1.2.3"));
        assert!(!valid_hostname(&"a".repeat(254)));
        assert!(valid_printer_name("EPSON TM-T82 Receipt"));
        assert!(!valid_printer_name("   "));
        assert!(!valid_printer_name("bad\nname"));
    }
}
