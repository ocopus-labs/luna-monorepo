//! Small secrets in the OS keystore (tauri-offline-brief §3.3 step 3): the
//! Better Auth session token, the device id, the signed-in person's id, the
//! per-person device PIN records (Argon2id hashes, OFF-02c) and the clock
//! high-water mark, as
//! Windows Credential Manager generic credentials through `keyring`. They are
//! scoped to the Windows user, encrypted with DPAPI by Windows, and never
//! touch web storage or a file the app writes.
//!
//! [`SecretStore`] is a trait so the session/PIN logic is unit-tested against
//! [`MemoryStore`] without writing real credentials.

use crate::error::{CmdError, CmdResult};

/// The keystore "service" every entry lives under (the app identifier). A
/// test build (the Tauri WebDriver run, OFF-04) compiles in its own with
/// `OCOPUS_KEYRING_SERVICE`, so it never reads or overwrites the real app's
/// session, device id or store key on the same Windows account.
pub const SERVICE: &str = match option_env!("OCOPUS_KEYRING_SERVICE") {
    Some(s) => s,
    None => "com.ocopuslabs.luna",
};

pub const SESSION_TOKEN: &str = "session-token";
pub const DEVICE_ID: &str = "device-id";
/// TAURI-04's single PIN for "this sign-in"; dropped on start (OFF-02c).
pub const LEGACY_DEVICE_PIN: &str = "device-pin";
/// The user id the session token belongs to (told by the page after sign-in).
pub const SESSION_USER: &str = "session-user";
/// `device-pin.<userId>`: one person's PIN record.
pub const PIN_PREFIX: &str = "device-pin.";
/// `device-pin-index.<n>`: who has a PIN here, in chunks (blobs cap at 2 560 bytes).
pub const PIN_INDEX: &str = "device-pin-index";
/// The clock high-water mark (offline-write-brief §6.4).
pub const OFFLINE_CLOCK: &str = "offline-clock";

pub trait SecretStore: Send + Sync {
    fn get(&self, name: &str) -> CmdResult<Option<String>>;
    fn set(&self, name: &str, value: &str) -> CmdResult<()>;
    fn delete(&self, name: &str) -> CmdResult<()>;
}

/// Windows Credential Manager (DPAPI-protected, per Windows user).
pub struct KeyringStore {
    service: String,
}

impl KeyringStore {
    pub fn new(service: impl Into<String>) -> Self {
        Self {
            service: service.into(),
        }
    }
}

#[cfg(windows)]
impl KeyringStore {
    fn entry(&self, name: &str) -> CmdResult<keyring::Entry> {
        keyring::Entry::new(&self.service, name)
            .map_err(|_| CmdError::keystore("The Windows credential store isn't available."))
    }
}

#[cfg(windows)]
impl SecretStore for KeyringStore {
    fn get(&self, name: &str) -> CmdResult<Option<String>> {
        match self.entry(name)?.get_password() {
            Ok(v) => Ok(Some(v)),
            Err(keyring::Error::NoEntry) => Ok(None),
            Err(_) => Err(CmdError::keystore(
                "Couldn't read from the Windows credential store.",
            )),
        }
    }

    fn set(&self, name: &str, value: &str) -> CmdResult<()> {
        self.entry(name)?
            .set_password(value)
            .map_err(|_| CmdError::keystore("Couldn't save to the Windows credential store."))
    }

    fn delete(&self, name: &str) -> CmdResult<()> {
        match self.entry(name)?.delete_credential() {
            Ok(()) | Err(keyring::Error::NoEntry) => Ok(()),
            Err(_) => Err(CmdError::keystore(
                "Couldn't remove from the Windows credential store.",
            )),
        }
    }
}

#[cfg(not(windows))]
impl SecretStore for KeyringStore {
    fn get(&self, _name: &str) -> CmdResult<Option<String>> {
        let _ = &self.service;
        Err(CmdError::keystore("Only Windows is supported."))
    }
    fn set(&self, _name: &str, _value: &str) -> CmdResult<()> {
        Err(CmdError::keystore("Only Windows is supported."))
    }
    fn delete(&self, _name: &str) -> CmdResult<()> {
        Err(CmdError::keystore("Only Windows is supported."))
    }
}

/// In memory: tests only.
#[cfg(test)]
#[derive(Default)]
pub struct MemoryStore {
    values: std::sync::Mutex<std::collections::HashMap<String, String>>,
}

#[cfg(test)]
impl SecretStore for MemoryStore {
    fn get(&self, name: &str) -> CmdResult<Option<String>> {
        Ok(self.values.lock().unwrap().get(name).cloned())
    }
    fn set(&self, name: &str, value: &str) -> CmdResult<()> {
        self.values
            .lock()
            .unwrap()
            .insert(name.to_owned(), value.to_owned());
        Ok(())
    }
    fn delete(&self, name: &str) -> CmdResult<()> {
        self.values.lock().unwrap().remove(name);
        Ok(())
    }
}
