//! The device key as the hub sees it: a P-256 key that signs request
//! payloads (TAURI-03 headers) and the TLS handshake.
//!
//! In the app this is the non-exportable CNG key ([`crate::device_key`]),
//! so the hub's TLS key **is** the device's registered key: tills pin the
//! exact public key the cloud registered for the hub, with nothing else to
//! distribute, rotate or bind. Tests use an in-memory P-256 key.

use std::fmt;
use std::sync::Arc;

use base64::engine::general_purpose::{STANDARD, URL_SAFE_NO_PAD};
use base64::Engine;

use crate::error::{CmdError, CmdResult};

/// A P-256 signing key with a registered device id.
pub trait HubSigner: Send + Sync + 'static {
    /// The registered device id (TAURI-03).
    fn device_id(&self) -> &str;
    /// The public key as SPKI DER (what the cloud registered, base64-decoded).
    fn spki_der(&self) -> &[u8];
    /// Raw `r||s` (64 bytes) over SHA-256(`message`).
    fn sign_p256(&self, message: &[u8]) -> CmdResult<Vec<u8>>;
}

/// `deviceSigningPayload` (`@ocopus/domain` devices.ts), byte for byte.
pub fn signing_payload(device_id: &str, timestamp: i64, method: &str, path: &str) -> String {
    format!(
        "ocopus-device-v1\n{device_id}\n{timestamp}\n{}\n{path}",
        method.to_ascii_uppercase()
    )
}

/// The TAURI-03 request headers for one request.
pub struct SignedHeaders {
    pub device_id: String,
    pub timestamp: String,
    pub signature: String,
}

pub fn sign_request(
    signer: &dyn HubSigner,
    timestamp: i64,
    method: &str,
    path: &str,
) -> CmdResult<SignedHeaders> {
    let payload = signing_payload(signer.device_id(), timestamp, method, path);
    let raw = signer.sign_p256(payload.as_bytes())?;
    Ok(SignedHeaders {
        device_id: signer.device_id().to_owned(),
        timestamp: timestamp.to_string(),
        signature: URL_SAFE_NO_PAD.encode(raw),
    })
}

/// The base64 SPKI of a signer (as `devices/keys` lists it).
#[cfg(test)]
pub fn spki_base64(signer: &dyn HubSigner) -> String {
    STANDARD.encode(signer.spki_der())
}

pub fn now_ms() -> i64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_millis() as i64)
        .unwrap_or(0)
}

/// The app's CNG device key with its registered id.
pub struct DeviceKeySigner {
    keys: Arc<crate::device_key::DeviceKeys>,
    device_id: String,
    spki: Vec<u8>,
}

impl DeviceKeySigner {
    /// `None` when the device has no key yet (not paired).
    pub fn load(
        keys: Arc<crate::device_key::DeviceKeys>,
        device_id: String,
    ) -> CmdResult<Option<Self>> {
        let Some(info) = keys.load()? else {
            return Ok(None);
        };
        let spki = STANDARD
            .decode(info.public_key)
            .map_err(|_| CmdError::keystore("The device key couldn't be read."))?;
        Ok(Some(Self {
            keys,
            device_id,
            spki,
        }))
    }
}

impl HubSigner for DeviceKeySigner {
    fn device_id(&self) -> &str {
        &self.device_id
    }
    fn spki_der(&self) -> &[u8] {
        &self.spki
    }
    fn sign_p256(&self, message: &[u8]) -> CmdResult<Vec<u8>> {
        self.keys.sign_bytes(message)
    }
}

impl fmt::Debug for DeviceKeySigner {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.debug_struct("DeviceKeySigner")
            .field("device_id", &self.device_id)
            .finish_non_exhaustive()
    }
}

/// An in-memory P-256 key (tests only).
#[cfg(test)]
pub mod test_key {
    use super::*;
    use p256::ecdsa::signature::Signer as _;
    use p256::ecdsa::{Signature, SigningKey};
    use p256::pkcs8::EncodePublicKey;

    pub struct TestSigner {
        id: String,
        key: SigningKey,
        spki: Vec<u8>,
    }

    impl TestSigner {
        /// A deterministic key from a seed byte (1..=200).
        pub fn new(id: &str, seed: u8) -> Self {
            let mut bytes = [seed; 32];
            bytes[0] = 0x11;
            let key = SigningKey::from_slice(&bytes).expect("valid scalar");
            let spki = key
                .verifying_key()
                .to_public_key_der()
                .expect("spki")
                .as_bytes()
                .to_vec();
            Self {
                id: id.to_owned(),
                key,
                spki,
            }
        }
    }

    impl HubSigner for TestSigner {
        fn device_id(&self) -> &str {
            &self.id
        }
        fn spki_der(&self) -> &[u8] {
            &self.spki
        }
        fn sign_p256(&self, message: &[u8]) -> CmdResult<Vec<u8>> {
            let sig: Signature = self.key.sign(message);
            Ok(sig.to_bytes().to_vec())
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_payload_matches_the_domain_function() {
        // deviceSigningPayload({ deviceId: 'd1', timestamp: 5, method: 'get', path: '/hub/v1/state' })
        assert_eq!(
            signing_payload("d1", 5, "get", "/hub/v1/state"),
            "ocopus-device-v1\nd1\n5\nGET\n/hub/v1/state"
        );
    }
}
