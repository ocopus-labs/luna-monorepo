//! The device signing key (TAURI-03 §5.2): a P-256 key the API knows by its
//! public half, signing every request (`deviceSigningPayload`) and pairing
//! proofs (`devicePairingPayload`).
//!
//! Kept as a **non-exportable Windows CNG key**: Windows holds the private
//! half and only ever hands back signatures. The app never sees the private
//! key, so nothing in the WebView, the app's files or the credential store
//! can leak it. Where the PC has a TPM 2.0 (`Microsoft Platform Crypto
//! Provider`) and `prefer_tpm` is on, the key is made inside the TPM;
//! otherwise in the `Microsoft Software Key Storage Provider` with export
//! disabled (DPAPI-protected under the Windows user's profile). A local
//! administrator with debugging rights can still lift a software key from
//! memory; the TPM path closes that, at a cost per signature (see
//! `PREFER_TPM` in lib.rs).
//!
//! Signatures are raw `r||s` (64 bytes, IEEE P1363), base64url without
//! padding: the format WebCrypto produces and the API verifies
//! (`verifyDeviceSignature`).

use serde::Serialize;

#[cfg(not(windows))]
use crate::error::CmdResult;

/// The device key as the web app sees it (`NativeDeviceKeyInfo`).
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct KeyInfo {
    pub algorithm: &'static str,
    /// base64 (not url) SPKI DER.
    pub public_key: String,
    /// `tee` for a TPM-held key, `software` for the CNG software provider.
    pub security: &'static str,
}

/// The fixed SPKI DER header of a P-256 public key (id-ecPublicKey,
/// prime256v1, uncompressed point).
const P256_SPKI_PREFIX: [u8; 27] = [
    0x30, 0x59, 0x30, 0x13, 0x06, 0x07, 0x2a, 0x86, 0x48, 0xce, 0x3d, 0x02, 0x01, 0x06, 0x08, 0x2a,
    0x86, 0x48, 0xce, 0x3d, 0x03, 0x01, 0x07, 0x03, 0x42, 0x00, 0x04,
];

/// `X || Y` (32 + 32 bytes) → SPKI DER.
pub fn p256_spki(x: &[u8], y: &[u8]) -> Option<Vec<u8>> {
    if x.len() != 32 || y.len() != 32 {
        return None;
    }
    let mut der = Vec::with_capacity(91);
    der.extend_from_slice(&P256_SPKI_PREFIX);
    der.extend_from_slice(x);
    der.extend_from_slice(y);
    Some(der)
}

/// The largest payload we sign, in UTF-8 bytes. `deviceSigningPayload` is a
/// few lines (method, path, timestamp, id); a pairing proof adds a public
/// key; an offline command's signing input (OFF-03b capture) may be up to
/// `OFFLINE_SYNC_LIMITS.maxCommandBytes` = 64 Ki UTF-16 units, so at most
/// three times that in UTF-8 (NAT-12 found 4 KiB refused real orders).
pub const MAX_SIGN_PAYLOAD: usize = 3 * 64 * 1024;

#[cfg(windows)]
pub use self::cng::DeviceKeys;

#[cfg(not(windows))]
pub struct DeviceKeys;

#[cfg(not(windows))]
impl DeviceKeys {
    pub fn new(_name: &str, _prefer_tpm: bool) -> Self {
        Self
    }
    pub fn load(&self) -> CmdResult<Option<KeyInfo>> {
        Err(crate::error::CmdError::keystore(
            "Only Windows is supported.",
        ))
    }
    pub fn create(&self) -> CmdResult<KeyInfo> {
        Err(crate::error::CmdError::keystore(
            "Only Windows is supported.",
        ))
    }
    pub fn clear(&self) -> CmdResult<()> {
        Err(crate::error::CmdError::keystore(
            "Only Windows is supported.",
        ))
    }
    pub fn sign(&self, _payload: &str) -> CmdResult<String> {
        Err(crate::error::CmdError::keystore(
            "Only Windows is supported.",
        ))
    }
    pub fn sign_bytes(&self, _payload: &[u8]) -> CmdResult<Vec<u8>> {
        Err(crate::error::CmdError::keystore(
            "Only Windows is supported.",
        ))
    }
}

#[cfg(windows)]
mod cng {
    use std::sync::Mutex;

    use base64::engine::general_purpose::{STANDARD, URL_SAFE_NO_PAD};
    use base64::Engine;
    use sha2::{Digest, Sha256};
    use windows::core::{HSTRING, PCWSTR};
    use windows::Win32::Foundation::{NTE_BAD_KEYSET, NTE_NO_KEY};
    use windows::Win32::Security::Cryptography::{
        NCryptCreatePersistedKey, NCryptDeleteKey, NCryptExportKey, NCryptFinalizeKey,
        NCryptFreeObject, NCryptOpenKey, NCryptOpenStorageProvider, NCryptSetProperty,
        NCryptSignHash, BCRYPT_ECCKEY_BLOB, BCRYPT_ECCPUBLIC_BLOB, BCRYPT_ECDSA_P256_ALGORITHM,
        BCRYPT_ECDSA_PUBLIC_P256_MAGIC, CERT_KEY_SPEC, MS_KEY_STORAGE_PROVIDER,
        MS_PLATFORM_CRYPTO_PROVIDER, NCRYPT_EXPORT_POLICY_PROPERTY, NCRYPT_FLAGS, NCRYPT_HANDLE,
        NCRYPT_KEY_HANDLE, NCRYPT_OVERWRITE_KEY_FLAG, NCRYPT_PROV_HANDLE, NCRYPT_SILENT_FLAG,
    };

    use super::{p256_spki, KeyInfo, MAX_SIGN_PAYLOAD};
    use crate::error::{CmdError, CmdResult};

    #[derive(Clone, Copy, PartialEq, Eq, Debug)]
    enum Provider {
        Tpm,
        Software,
    }

    impl Provider {
        fn name(self) -> PCWSTR {
            match self {
                Provider::Tpm => MS_PLATFORM_CRYPTO_PROVIDER,
                Provider::Software => MS_KEY_STORAGE_PROVIDER,
            }
        }
        fn security(self) -> &'static str {
            match self {
                Provider::Tpm => "tee",
                Provider::Software => "software",
            }
        }
    }

    struct Prov(NCRYPT_PROV_HANDLE);
    impl Drop for Prov {
        fn drop(&mut self) {
            unsafe {
                let _ = NCryptFreeObject(NCRYPT_HANDLE(self.0 .0));
            }
        }
    }

    /// An open key handle. CNG handles may be used from any thread.
    struct Key {
        handle: NCRYPT_KEY_HANDLE,
        provider: Provider,
        public_key: String,
    }
    unsafe impl Send for Key {}
    impl Drop for Key {
        fn drop(&mut self) {
            unsafe {
                let _ = NCryptFreeObject(NCRYPT_HANDLE(self.handle.0));
            }
        }
    }

    pub struct DeviceKeys {
        name: HSTRING,
        prefer_tpm: bool,
        open: Mutex<Option<Key>>,
    }

    fn keystore_error(what: &str) -> CmdError {
        CmdError::keystore(format!("Windows couldn't {what} the device key."))
    }

    fn open_provider(provider: Provider) -> Option<Prov> {
        let mut handle = NCRYPT_PROV_HANDLE::default();
        unsafe { NCryptOpenStorageProvider(&mut handle, provider.name(), 0) }
            .ok()
            .map(|_| Prov(handle))
    }

    fn public_spki(handle: NCRYPT_KEY_HANDLE) -> CmdResult<String> {
        let mut size = 0u32;
        unsafe {
            NCryptExportKey(
                handle,
                None,
                BCRYPT_ECCPUBLIC_BLOB,
                None,
                None,
                &mut size,
                NCRYPT_FLAGS(0),
            )
        }
        .map_err(|_| keystore_error("read"))?;
        let mut blob = vec![0u8; size as usize];
        unsafe {
            NCryptExportKey(
                handle,
                None,
                BCRYPT_ECCPUBLIC_BLOB,
                None,
                Some(&mut blob),
                &mut size,
                NCRYPT_FLAGS(0),
            )
        }
        .map_err(|_| keystore_error("read"))?;
        let header = std::mem::size_of::<BCRYPT_ECCKEY_BLOB>();
        if blob.len() < header {
            return Err(keystore_error("read"));
        }
        let magic = u32::from_le_bytes(blob[0..4].try_into().unwrap());
        let len = u32::from_le_bytes(blob[4..8].try_into().unwrap()) as usize;
        if magic != BCRYPT_ECDSA_PUBLIC_P256_MAGIC || blob.len() < header + 2 * len {
            return Err(keystore_error("read"));
        }
        let x = &blob[header..header + len];
        let y = &blob[header + len..header + 2 * len];
        let der = p256_spki(x, y).ok_or_else(|| keystore_error("read"))?;
        Ok(STANDARD.encode(der))
    }

    impl DeviceKeys {
        pub fn new(name: &str, prefer_tpm: bool) -> Self {
            Self {
                name: HSTRING::from(name),
                prefer_tpm,
                open: Mutex::new(None),
            }
        }

        fn providers(&self) -> &'static [Provider] {
            if self.prefer_tpm {
                &[Provider::Tpm, Provider::Software]
            } else {
                &[Provider::Software]
            }
        }

        /// Open the stored key from whichever provider holds it.
        fn open_stored(&self) -> CmdResult<Option<Key>> {
            // Look in both, so turning the TPM preference off later still
            // finds a key made in the TPM.
            for provider in [Provider::Tpm, Provider::Software] {
                let Some(prov) = open_provider(provider) else {
                    continue;
                };
                let mut handle = NCRYPT_KEY_HANDLE::default();
                match unsafe {
                    NCryptOpenKey(
                        prov.0,
                        &mut handle,
                        &self.name,
                        CERT_KEY_SPEC(0),
                        NCRYPT_SILENT_FLAG,
                    )
                } {
                    Ok(()) => {
                        let public_key = match public_spki(handle) {
                            Ok(k) => k,
                            Err(e) => {
                                unsafe {
                                    let _ = NCryptFreeObject(NCRYPT_HANDLE(handle.0));
                                }
                                return Err(e);
                            }
                        };
                        return Ok(Some(Key {
                            handle,
                            provider,
                            public_key,
                        }));
                    }
                    Err(e) if e.code() == NTE_BAD_KEYSET || e.code() == NTE_NO_KEY => continue,
                    Err(_) => continue,
                }
            }
            Ok(None)
        }

        fn create_in(&self, provider: Provider) -> CmdResult<Key> {
            let prov = open_provider(provider).ok_or_else(|| keystore_error("make"))?;
            let mut handle = NCRYPT_KEY_HANDLE::default();
            unsafe {
                NCryptCreatePersistedKey(
                    prov.0,
                    &mut handle,
                    BCRYPT_ECDSA_P256_ALGORITHM,
                    &self.name,
                    CERT_KEY_SPEC(0),
                    NCRYPT_OVERWRITE_KEY_FLAG,
                )
            }
            .map_err(|_| keystore_error("make"))?;
            let finish = (|| {
                if provider == Provider::Software {
                    // Explicitly not exportable (0 = no NCRYPT_ALLOW_EXPORT_FLAG).
                    unsafe {
                        NCryptSetProperty(
                            NCRYPT_HANDLE(handle.0),
                            NCRYPT_EXPORT_POLICY_PROPERTY,
                            &0u32.to_le_bytes(),
                            NCRYPT_FLAGS(0),
                        )
                    }
                    .map_err(|_| keystore_error("make"))?;
                }
                unsafe { NCryptFinalizeKey(handle, NCRYPT_SILENT_FLAG) }
                    .map_err(|_| keystore_error("make"))?;
                public_spki(handle)
            })();
            match finish {
                Ok(public_key) => Ok(Key {
                    handle,
                    provider,
                    public_key,
                }),
                Err(e) => {
                    unsafe {
                        let _ = NCryptFreeObject(NCRYPT_HANDLE(handle.0));
                    }
                    Err(e)
                }
            }
        }

        fn info(key: &Key) -> KeyInfo {
            KeyInfo {
                algorithm: "p256",
                public_key: key.public_key.clone(),
                security: key.provider.security(),
            }
        }

        pub fn load(&self) -> CmdResult<Option<KeyInfo>> {
            let mut open = self.open.lock().unwrap();
            if open.is_none() {
                *open = self.open_stored()?;
            }
            Ok(open.as_ref().map(Self::info))
        }

        /// Make a new key, replacing any old one.
        pub fn create(&self) -> CmdResult<KeyInfo> {
            let mut open = self.open.lock().unwrap();
            *open = None;
            self.delete_all();
            let mut last = keystore_error("make");
            for &provider in self.providers() {
                match self.create_in(provider) {
                    Ok(key) => {
                        let info = Self::info(&key);
                        *open = Some(key);
                        return Ok(info);
                    }
                    Err(e) => last = e,
                }
            }
            Err(last)
        }

        fn delete_all(&self) {
            for provider in [Provider::Tpm, Provider::Software] {
                let Some(prov) = open_provider(provider) else {
                    continue;
                };
                let mut handle = NCRYPT_KEY_HANDLE::default();
                if unsafe {
                    NCryptOpenKey(
                        prov.0,
                        &mut handle,
                        &self.name,
                        CERT_KEY_SPEC(0),
                        NCRYPT_SILENT_FLAG,
                    )
                }
                .is_ok()
                {
                    // Deleting frees the handle too.
                    unsafe {
                        let _ = NCryptDeleteKey(handle, NCRYPT_SILENT_FLAG.0);
                    }
                }
            }
        }

        pub fn clear(&self) -> CmdResult<()> {
            let mut open = self.open.lock().unwrap();
            *open = None;
            self.delete_all();
            Ok(())
        }

        /// base64url `r||s` over SHA-256(`payload`).
        pub fn sign(&self, payload: &str) -> CmdResult<String> {
            Ok(URL_SAFE_NO_PAD.encode(self.sign_bytes(payload.as_bytes())?))
        }

        /// Raw `r||s` (64 bytes) over SHA-256(`payload`): request payloads,
        /// and the LAN hub's TLS 1.3 handshake (LAN-01), where the device
        /// key is the hub's certificate key.
        pub fn sign_bytes(&self, payload: &[u8]) -> CmdResult<Vec<u8>> {
            if payload.is_empty() || payload.len() > MAX_SIGN_PAYLOAD {
                return Err(CmdError::invalid("Nothing to sign, or too much."));
            }
            let mut open = self.open.lock().unwrap();
            if open.is_none() {
                *open = self.open_stored()?;
            }
            let key = open
                .as_ref()
                .ok_or_else(|| CmdError::new("NO_DEVICE_KEY", "This device has no key yet."))?;
            let digest = Sha256::digest(payload);
            let mut size = 0u32;
            unsafe {
                NCryptSignHash(
                    key.handle,
                    None,
                    &digest,
                    None,
                    &mut size,
                    NCRYPT_SILENT_FLAG,
                )
            }
            .map_err(|_| keystore_error("sign with"))?;
            let mut sig = vec![0u8; size as usize];
            unsafe {
                NCryptSignHash(
                    key.handle,
                    None,
                    &digest,
                    Some(&mut sig),
                    &mut size,
                    NCRYPT_SILENT_FLAG,
                )
            }
            .map_err(|_| keystore_error("sign with"))?;
            sig.truncate(size as usize);
            if sig.len() != 64 {
                return Err(keystore_error("sign with"));
            }
            Ok(sig)
        }
    }

    #[cfg(test)]
    mod tests {
        use super::*;
        use p256::ecdsa::signature::Verifier;
        use p256::ecdsa::{Signature, VerifyingKey};
        use p256::pkcs8::DecodePublicKey;

        #[test]
        fn software_key_signs_what_p256_verifies_and_never_exports() {
            let keys = DeviceKeys::new("OcopusLuna-Test-DeviceKey", false);
            keys.clear().unwrap();
            assert_eq!(keys.load().unwrap(), None);
            let info = keys.create().unwrap();
            assert_eq!(info.algorithm, "p256");
            assert_eq!(info.security, "software");

            let payload = "ocopus-device-v1\nGET\n/api/v1/x\n1\nid";
            let sig = keys.sign(payload).unwrap();
            let der = STANDARD.decode(&info.public_key).unwrap();
            let verifying = VerifyingKey::from_public_key_der(&der).unwrap();
            let raw = URL_SAFE_NO_PAD.decode(sig).unwrap();
            let signature = Signature::from_slice(&raw).unwrap();
            verifying.verify(payload.as_bytes(), &signature).unwrap();

            // A fresh handle (another process) finds the same key.
            let again = DeviceKeys::new("OcopusLuna-Test-DeviceKey", false);
            assert_eq!(again.load().unwrap().unwrap().public_key, info.public_key);

            // The private half can't be exported.
            let open = again.open.lock().unwrap();
            let handle = open.as_ref().unwrap().handle;
            let mut size = 0u32;
            let private = unsafe {
                NCryptExportKey(
                    handle,
                    None,
                    windows::Win32::Security::Cryptography::BCRYPT_ECCPRIVATE_BLOB,
                    None,
                    None,
                    &mut size,
                    NCRYPT_FLAGS(0),
                )
            };
            assert!(private.is_err());
            drop(open);

            keys.clear().unwrap();
            assert_eq!(
                DeviceKeys::new("OcopusLuna-Test-DeviceKey", false)
                    .load()
                    .unwrap(),
                None
            );
        }

        #[test]
        fn refuses_oversized_payloads() {
            let keys = DeviceKeys::new("OcopusLuna-Test-Unused", false);
            assert_eq!(keys.sign("").unwrap_err().code, "INVALID_INPUT");
            assert_eq!(
                keys.sign(&"x".repeat(MAX_SIGN_PAYLOAD + 1))
                    .unwrap_err()
                    .code,
                "INVALID_INPUT"
            );
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn spki_has_the_p256_header_and_rejects_bad_coordinates() {
        let der = p256_spki(&[1; 32], &[2; 32]).unwrap();
        assert_eq!(der.len(), 91);
        assert_eq!(&der[..27], &P256_SPKI_PREFIX);
        assert!(p256_spki(&[1; 31], &[2; 32]).is_none());
    }
}
