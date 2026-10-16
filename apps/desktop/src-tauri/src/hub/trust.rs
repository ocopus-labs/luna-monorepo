//! Trust on the LAN (offline-write-brief §10.3): the outlet's device list
//! from `GET /business/:id/devices/keys`, cached by the hub and the tills.
//!
//! - The hub accepts a request only when it carries the TAURI-03 device
//!   headers of a registered, **non-revoked** device of this business, over
//!   `deviceSigningPayload` for that exact method and path, within ±5 minutes.
//! - A till pins the hub's registered public key from the same list.
//!
//! There is no pairing step on the LAN: the cloud registry is the authority,
//! so a device paired while the cloud is down can't join until it returns.

use std::collections::HashMap;

use base64::engine::general_purpose::{STANDARD, URL_SAFE_NO_PAD};
use base64::Engine;
use p256::ecdsa::signature::Verifier as _;
use serde::{Deserialize, Serialize};

use super::signer::signing_payload;

/// The TAURI-03 request headers (`DEVICE_HEADERS` in @ocopus/domain).
pub const HEADER_DEVICE: &str = "x-ocopus-device";
pub const HEADER_TS: &str = "x-ocopus-device-ts";
pub const HEADER_SIG: &str = "x-ocopus-device-sig";

/// How far a signature's timestamp may be from the hub's clock.
pub const SIGNATURE_SKEW_MS: i64 = 5 * 60_000;

/// One row of `devices/keys` (`DeviceKeyDto`).
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct TrustedDevice {
    pub id: String,
    #[serde(default)]
    pub name: String,
    #[serde(default)]
    pub mode: Option<String>,
    #[serde(default)]
    pub platform: String,
    pub public_key: String,
    pub key_algorithm: String,
    pub is_hub: bool,
    pub revoked: bool,
}

/// `DeviceKeysResponseDto`.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct KeysResponse {
    pub devices: Vec<TrustedDevice>,
    pub hub_device_id: Option<String>,
    #[serde(default)]
    pub fetched_at: String,
}

enum Key {
    P256(p256::ecdsa::VerifyingKey),
    Ed25519(ed25519_dalek::VerifyingKey),
}

struct Entry {
    device: TrustedDevice,
    key: Option<Key>,
}

/// Why a LAN request was refused (never says which part failed beyond this).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Refusal {
    /// Headers missing or malformed, a stale timestamp or a bad signature.
    Signature,
    /// Not a device of this business (or no longer listed).
    Unknown,
    /// Removed in Settings › Devices.
    Revoked,
}

impl Refusal {
    pub fn code(self) -> &'static str {
        match self {
            Refusal::Signature => "DEVICE_SIGNATURE_INVALID",
            Refusal::Unknown => "HUB_DEVICE_UNKNOWN",
            Refusal::Revoked => "DEVICE_REVOKED",
        }
    }
}

/// The ed25519 SPKI DER header (OID 1.3.101.112).
const ED25519_SPKI_PREFIX: [u8; 12] = [
    0x30, 0x2a, 0x30, 0x05, 0x06, 0x03, 0x2b, 0x65, 0x70, 0x03, 0x21, 0x00,
];

fn parse_key(algorithm: &str, spki_b64: &str) -> Option<Key> {
    let der = STANDARD.decode(spki_b64.trim()).ok()?;
    match algorithm {
        "p256" => {
            use p256::pkcs8::DecodePublicKey;
            p256::ecdsa::VerifyingKey::from_public_key_der(&der)
                .ok()
                .map(Key::P256)
        }
        "ed25519" => {
            if der.len() != 44 || der[..12] != ED25519_SPKI_PREFIX {
                return None;
            }
            let raw: [u8; 32] = der[12..].try_into().ok()?;
            ed25519_dalek::VerifyingKey::from_bytes(&raw)
                .ok()
                .map(Key::Ed25519)
        }
        _ => None,
    }
}

fn verify(key: &Key, payload: &[u8], sig_b64url: &str) -> bool {
    let Ok(sig) = URL_SAFE_NO_PAD.decode(sig_b64url.trim_end_matches('=')) else {
        return false;
    };
    match key {
        Key::P256(k) => {
            // Raw r||s (WebCrypto, CNG, Keystore after conversion) or DER.
            let parsed = if sig.len() == 64 {
                p256::ecdsa::Signature::from_slice(&sig).ok()
            } else {
                p256::ecdsa::Signature::from_der(&sig).ok()
            };
            parsed.is_some_and(|s| k.verify(payload, &s).is_ok())
        }
        Key::Ed25519(k) => ed25519_dalek::Signature::from_slice(&sig)
            .ok()
            .is_some_and(|s| k.verify_strict(payload, &s).is_ok()),
    }
}

/// The outlet trust list for one business.
#[derive(Default)]
pub struct TrustList {
    entries: HashMap<String, Entry>,
    hub_device_id: Option<String>,
}

impl TrustList {
    pub fn new(business_id: &str, keys: &KeysResponse) -> Self {
        let entries = keys
            .devices
            .iter()
            .map(|d| {
                (
                    d.id.clone(),
                    Entry {
                        key: parse_key(&d.key_algorithm, &d.public_key),
                        device: d.clone(),
                    },
                )
            })
            .collect();
        // Only a listed, non-revoked device flagged hub counts as the hub.
        let hub_device_id = keys
            .devices
            .iter()
            .find(|d| d.is_hub && !d.revoked)
            .map(|d| d.id.clone());
        let _ = business_id;
        Self {
            entries,
            hub_device_id,
        }
    }

    pub fn hub_device_id(&self) -> Option<&str> {
        self.hub_device_id.as_deref()
    }

    /// The hub's registered SPKI DER, for a till to pin.
    pub fn hub_spki(&self) -> Option<Vec<u8>> {
        let hub = self.hub_device_id.as_deref()?;
        let entry = self.entries.get(hub)?;
        if entry.device.key_algorithm != "p256" {
            return None;
        }
        STANDARD.decode(&entry.device.public_key).ok()
    }

    /// An active device of this business (a relayed command's capturer).
    pub fn is_active(&self, id: &str) -> bool {
        self.entries
            .get(id)
            .is_some_and(|e| !e.device.revoked && e.key.is_some())
    }

    /// LAN-02: a command's capture signature (`sig` over the command's
    /// signing input) with its device's registered key, for an active device.
    pub fn verify_payload(&self, device_id: &str, payload: &[u8], sig_b64url: &str) -> bool {
        let Some(entry) = self.entries.get(device_id) else {
            return false;
        };
        if entry.device.revoked || sig_b64url.is_empty() || sig_b64url.len() > 200 {
            return false;
        }
        entry
            .key
            .as_ref()
            .is_some_and(|k| verify(k, payload, sig_b64url))
    }

    /// Check one signed LAN request. `path` is the request path without the
    /// query string. Returns the caller's device id.
    pub fn verify_request(
        &self,
        device_id: Option<&str>,
        timestamp: Option<&str>,
        signature: Option<&str>,
        method: &str,
        path: &str,
        now_ms: i64,
    ) -> Result<String, Refusal> {
        let (Some(id), Some(ts), Some(sig)) = (device_id, timestamp, signature) else {
            return Err(Refusal::Signature);
        };
        if id.is_empty() || id.len() > 64 || ts.len() > 16 || sig.len() > 200 {
            return Err(Refusal::Signature);
        }
        let ts_ms: i64 = ts.parse().map_err(|_| Refusal::Signature)?;
        if (now_ms - ts_ms).abs() > SIGNATURE_SKEW_MS {
            return Err(Refusal::Signature);
        }
        let entry = self.entries.get(id).ok_or(Refusal::Unknown)?;
        if entry.device.revoked {
            return Err(Refusal::Revoked);
        }
        let key = entry.key.as_ref().ok_or(Refusal::Unknown)?;
        let payload = signing_payload(id, ts_ms, method, path);
        if !verify(key, payload.as_bytes(), sig) {
            return Err(Refusal::Signature);
        }
        Ok(id.to_owned())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::hub::signer::test_key::TestSigner;
    use crate::hub::signer::{sign_request, spki_base64, HubSigner};

    fn device(signer: &TestSigner, hub: bool, revoked: bool) -> TrustedDevice {
        TrustedDevice {
            id: signer.device_id().to_owned(),
            name: "x".into(),
            mode: Some("counter".into()),
            platform: "windows".into(),
            public_key: spki_base64(signer),
            key_algorithm: "p256".into(),
            is_hub: hub,
            revoked,
        }
    }

    #[test]
    fn accepts_a_registered_device_and_refuses_the_rest() {
        let hub = TestSigner::new("hub-1", 3);
        let till = TestSigner::new("till-1", 4);
        let gone = TestSigner::new("gone-1", 5);
        let stranger = TestSigner::new("stranger", 6);
        let list = TrustList::new(
            "biz",
            &KeysResponse {
                devices: vec![
                    device(&hub, true, false),
                    device(&till, false, false),
                    device(&gone, false, true),
                ],
                hub_device_id: Some("hub-1".into()),
                fetched_at: String::new(),
            },
        );
        assert_eq!(list.hub_device_id(), Some("hub-1"));
        assert_eq!(list.hub_spki().unwrap(), hub.spki_der());
        let now = 1_000_000_000;
        let check = |s: &TestSigner, method: &str, path: &str, ts: i64| {
            let h = sign_request(s, ts, method, path).unwrap();
            list.verify_request(
                Some(&h.device_id),
                Some(&h.timestamp),
                Some(&h.signature),
                method,
                path,
                now,
            )
        };
        assert_eq!(
            check(&till, "POST", "/hub/v1/commands", now),
            Ok("till-1".into())
        );
        assert_eq!(
            check(&gone, "POST", "/hub/v1/commands", now),
            Err(Refusal::Revoked)
        );
        assert_eq!(
            check(&stranger, "GET", "/hub/v1/state", now),
            Err(Refusal::Unknown)
        );
        // Too old, and signed for another path.
        assert_eq!(
            check(&till, "GET", "/hub/v1/state", now - SIGNATURE_SKEW_MS - 1),
            Err(Refusal::Signature)
        );
        let h = sign_request(&till, now, "GET", "/hub/v1/state").unwrap();
        assert_eq!(
            list.verify_request(
                Some(&h.device_id),
                Some(&h.timestamp),
                Some(&h.signature),
                "GET",
                "/hub/v1/changes",
                now
            ),
            Err(Refusal::Signature)
        );
        // Another device's signature under this id.
        let forged = sign_request(&stranger, now, "GET", "/hub/v1/state").unwrap();
        assert_eq!(
            list.verify_request(
                Some("till-1"),
                Some(&forged.timestamp),
                Some(&forged.signature),
                "GET",
                "/hub/v1/state",
                now
            ),
            Err(Refusal::Signature)
        );
        assert_eq!(
            list.verify_request(None, None, None, "GET", "/hub/v1/state", now),
            Err(Refusal::Signature)
        );
    }

    #[test]
    fn a_revoked_hub_is_no_hub() {
        let hub = TestSigner::new("hub-1", 3);
        let list = TrustList::new(
            "biz",
            &KeysResponse {
                devices: vec![device(&hub, true, true)],
                hub_device_id: None,
                fetched_at: String::new(),
            },
        );
        assert_eq!(list.hub_device_id(), None);
        assert!(list.hub_spki().is_none());
    }

    #[test]
    fn verifies_ed25519_devices_too() {
        use ed25519_dalek::Signer as _;
        let sk = ed25519_dalek::SigningKey::from_bytes(&[9u8; 32]);
        let mut spki = ED25519_SPKI_PREFIX.to_vec();
        spki.extend_from_slice(sk.verifying_key().as_bytes());
        let list = TrustList::new(
            "biz",
            &KeysResponse {
                devices: vec![TrustedDevice {
                    id: "android-1".into(),
                    name: String::new(),
                    mode: None,
                    platform: "android".into(),
                    public_key: STANDARD.encode(&spki),
                    key_algorithm: "ed25519".into(),
                    is_hub: false,
                    revoked: false,
                }],
                hub_device_id: None,
                fetched_at: String::new(),
            },
        );
        let payload = signing_payload("android-1", 10, "GET", "/hub/v1/state");
        let sig = URL_SAFE_NO_PAD.encode(sk.sign(payload.as_bytes()).to_bytes());
        assert_eq!(
            list.verify_request(
                Some("android-1"),
                Some("10"),
                Some(&sig),
                "GET",
                "/hub/v1/state",
                10
            ),
            Ok("android-1".into())
        );
    }
}
