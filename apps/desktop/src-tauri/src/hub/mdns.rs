//! Discovery (offline-write-brief §10.2): the hub advertises
//! `_luna-hub._tcp.local.` with `mdns-sd`; tills browse for it, then fall
//! back to the last hub address and to an address a person typed.
//!
//! The record names only the hub's device id (TXT `did`) and the port, so a
//! till can pick its own business's hub out of several on one network. It
//! proves nothing: the pinned TLS key does (a spoofed record only leads to a
//! handshake that fails the pin).

use std::collections::HashMap;
use std::net::{IpAddr, Ipv4Addr, SocketAddr};
use std::time::{Duration, Instant};

use mdns_sd::{IfKind, ServiceDaemon, ServiceEvent, ServiceInfo};

use crate::error::{CmdError, CmdResult};

pub const SERVICE_TYPE: &str = "_luna-hub._tcp.local.";

/// The instance name: `luna-hub-<first 8 of the device id>`.
pub fn instance_name(device_id: &str) -> String {
    let short: String = device_id
        .chars()
        .filter(|c| c.is_ascii_alphanumeric())
        .take(8)
        .collect();
    format!("luna-hub-{short}")
}

/// The record the hub advertises.
pub fn service_info(device_id: &str, port: u16, addresses: &[Ipv4Addr]) -> CmdResult<ServiceInfo> {
    let name = instance_name(device_id);
    let host = format!("{name}.local.");
    let ips: Vec<IpAddr> = addresses.iter().copied().map(IpAddr::V4).collect();
    let ip_list = ips
        .iter()
        .map(ToString::to_string)
        .collect::<Vec<_>>()
        .join(",");
    let mut props = HashMap::new();
    props.insert("did".to_owned(), device_id.to_owned());
    props.insert("v".to_owned(), "1".to_owned());
    ServiceInfo::new(SERVICE_TYPE, &name, &host, ip_list.as_str(), port, props)
        .map_err(|_| CmdError::new("HUB_MDNS", "Couldn't build the hub's mDNS record."))
}

/// A live advertisement; dropped = withdrawn.
pub struct Advert {
    daemon: ServiceDaemon,
    fullname: String,
}

impl Advert {
    pub fn start(device_id: &str, port: u16, addresses: &[Ipv4Addr]) -> CmdResult<Self> {
        if addresses.is_empty() {
            return Err(CmdError::new(
                "HUB_MDNS",
                "No private network to advertise on.",
            ));
        }
        let daemon =
            ServiceDaemon::new().map_err(|_| CmdError::new("HUB_MDNS", "mDNS isn't available."))?;
        // Private interfaces only, IPv4 (the hub binds nothing else).
        let _ = daemon.disable_interface(IfKind::All);
        for ip in addresses {
            let _ = daemon.enable_interface(IfKind::Addr(IpAddr::V4(*ip)));
        }
        let info = service_info(device_id, port, addresses)?;
        let fullname = info.get_fullname().to_owned();
        daemon
            .register(info)
            .map_err(|_| CmdError::new("HUB_MDNS", "Couldn't advertise the hub."))?;
        Ok(Self { daemon, fullname })
    }
}

impl Drop for Advert {
    fn drop(&mut self) {
        let _ = self.daemon.unregister(&self.fullname);
        let _ = self.daemon.shutdown();
    }
}

/// Browse for `hub_device_id`'s record for up to `wait`. Blocking: run it on
/// a blocking thread.
pub fn browse(hub_device_id: &str, wait: Duration) -> Vec<SocketAddr> {
    let Ok(daemon) = ServiceDaemon::new() else {
        return Vec::new();
    };
    let _ = daemon.disable_interface(IfKind::IPv6);
    let Ok(rx) = daemon.browse(SERVICE_TYPE) else {
        let _ = daemon.shutdown();
        return Vec::new();
    };
    let deadline = Instant::now() + wait;
    let mut found = Vec::new();
    while let Some(left) = deadline.checked_duration_since(Instant::now()) {
        match rx.recv_timeout(left) {
            Ok(ServiceEvent::ServiceResolved(info)) => {
                if info.get_property_val_str("did") != Some(hub_device_id) {
                    continue;
                }
                let port = info.get_port();
                found.extend(
                    info.get_addresses_v4()
                        .into_iter()
                        .filter(|ip| crate::hub::net::is_private_v4(**ip))
                        .map(|ip| SocketAddr::new(IpAddr::V4(*ip), port)),
                );
                if !found.is_empty() {
                    break;
                }
            }
            Ok(_) => {}
            Err(_) => break,
        }
    }
    let _ = daemon.stop_browse(SERVICE_TYPE);
    let _ = daemon.shutdown();
    found.sort();
    found.dedup();
    found
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_record_names_the_hub_and_its_port() {
        let info = service_info(
            "0f2c5a9e-1111-2222-3333-444455556666",
            47800,
            &[Ipv4Addr::new(192, 168, 1, 20)],
        )
        .unwrap();
        assert_eq!(info.get_type(), SERVICE_TYPE);
        assert_eq!(
            info.get_fullname(),
            "luna-hub-0f2c5a9e._luna-hub._tcp.local."
        );
        assert_eq!(info.get_port(), 47800);
        assert_eq!(
            info.get_property_val_str("did"),
            Some("0f2c5a9e-1111-2222-3333-444455556666")
        );
        assert_eq!(info.get_property_val_str("v"), Some("1"));
        assert!(info
            .get_addresses_v4()
            .contains(&Ipv4Addr::new(192, 168, 1, 20)));
        assert_eq!(info.get_hostname(), "luna-hub-0f2c5a9e.local.");
    }

    #[test]
    fn refuses_to_advertise_without_a_private_network() {
        assert_eq!(
            Advert::start("hub-1", 47800, &[]).err().unwrap().code,
            "HUB_MDNS"
        );
    }

    /// A real advertisement found by a real browse on this machine's private
    /// network. Opt-in (`cargo test -- --ignored`): binding UDP 5353 on a
    /// private interface can raise a Windows Firewall prompt.
    #[test]
    #[ignore]
    fn advertises_and_is_found_on_the_lan() {
        let addrs = crate::hub::net::private_addresses();
        if addrs.is_empty() {
            return;
        }
        let _advert = Advert::start("hub-mdns-test-1", 47801, &addrs).unwrap();
        let found = browse("hub-mdns-test-1", Duration::from_secs(5));
        assert!(found.iter().any(|a| a.port() == 47801));
    }
}
