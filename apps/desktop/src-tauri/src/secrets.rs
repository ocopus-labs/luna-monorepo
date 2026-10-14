//! Small secrets in the OS keystore (tauri-offline-brief §3.3 step 3): the
//! Better Auth session token, the device id and the device PIN record, as
//! Windows Credential Manager generic credentials through `keyring`. They are
//! scoped to the Windows user, encrypted with DPAPI by Windows, and never
//! touch web storage or a file the app writes.
//!
//! [`SecretStore`] is a trait so the session/PIN logic is unit-tested against
//! [`MemoryStore`] without writing real credentials.

use crate::error::{CmdError, CmdResult};

/// The keystore "service" every entry lives under (the app identifier).
pub const SERVICE: &str = "com.ocopuslabs.luna";

pub const SESSION_TOKEN: &str = "session-token";
pub const DEVICE_ID: &str = "device-id";
pub const DEVICE_PIN: &str = "device-pin";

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
