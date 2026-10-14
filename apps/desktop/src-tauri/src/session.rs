//! The device-bound session on this PC (tauri-offline-brief §3.3): the bearer
//! token, the registered device id, and the device PIN that locks the app.
//!
//! - The token is handed to the web app only through `session_token_get`,
//!   a command granted to the `main` window alone, and **not at all while the
//!   app is locked**: the lock is enforced here, not just drawn over the page.
//! - The device PIN (§3.3 step 7) is 4–6 digits, kept only as an Argon2id hash
//!   in the credential store, and verified here. Five wrong tries in a row
//!   end the session on this device (token and PIN are deleted), so the next
//!   person has to sign in with their password.
//! - A PIN belongs to the sign-in it was set in: a new sign-in (a different
//!   token) or a sign-out removes it.
//!
//! The offline grant the PIN will also unlock (§3.3 step 6) arrives with
//! BE-TAURI-04; today the PIN guards an app left open on a counter.

use std::sync::atomic::{AtomicBool, Ordering};

use argon2::password_hash::{
    rand_core::OsRng, PasswordHash, PasswordHasher, PasswordVerifier, SaltString,
};
use argon2::Argon2;
use serde::{Deserialize, Serialize};

use crate::error::{CmdError, CmdResult};
use crate::secrets::{SecretStore, DEVICE_ID, DEVICE_PIN, SESSION_TOKEN};

/// Wrong PINs in a row before the session on this device ends.
pub const MAX_PIN_ATTEMPTS: u8 = 5;

#[derive(Debug, Serialize, Deserialize)]
struct PinRecord {
    v: u8,
    /// PHC string: `$argon2id$v=19$m=19456,t=2,p=1$<salt>$<hash>`.
    hash: String,
    failures: u8,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PinStatus {
    /// A PIN is set for the current sign-in.
    pub set: bool,
    /// The app is locked: the token stays in the store until the PIN is entered.
    pub locked: bool,
    /// Tries left before the session ends.
    pub remaining: u8,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct UnlockResult {
    pub unlocked: bool,
    pub remaining: u8,
    /// Too many wrong PINs: the session on this device was ended.
    pub signed_out: bool,
}

pub struct Session {
    store: Box<dyn SecretStore>,
    locked: AtomicBool,
}

/// The characters a Better Auth bearer token can have (`token` or `token.sig`).
fn valid_token(token: &str) -> bool {
    (16..=1024).contains(&token.len())
        && token
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b"-._~+/=".contains(&b))
}

fn valid_device_id(id: &str) -> bool {
    (8..=64).contains(&id.len()) && id.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-')
}

pub fn valid_pin(pin: &str) -> bool {
    (4..=6).contains(&pin.len()) && pin.bytes().all(|b| b.is_ascii_digit())
}

impl Session {
    /// Starts locked when this sign-in has a PIN (the app was closed or the
    /// PC restarted while signed in).
    pub fn new(store: Box<dyn SecretStore>) -> Self {
        let session = Self {
            store,
            locked: AtomicBool::new(false),
        };
        let locked = matches!(session.pin_record(), Ok(Some(_)))
            && matches!(session.store.get(SESSION_TOKEN), Ok(Some(_)));
        session.locked.store(locked, Ordering::SeqCst);
        session
    }

    fn pin_record(&self) -> CmdResult<Option<PinRecord>> {
        Ok(self
            .store
            .get(DEVICE_PIN)?
            .and_then(|raw| serde_json::from_str::<PinRecord>(&raw).ok()))
    }

    fn save_pin(&self, record: &PinRecord) -> CmdResult<()> {
        let raw = serde_json::to_string(record)
            .map_err(|_| CmdError::keystore("Couldn't save the PIN."))?;
        self.store.set(DEVICE_PIN, &raw)
    }

    pub fn is_locked(&self) -> bool {
        self.locked.load(Ordering::SeqCst)
    }

    // ── Token ────────────────────────────────────────────────────────────

    pub fn token(&self) -> CmdResult<Option<String>> {
        if self.is_locked() {
            return Err(CmdError::new("LOCKED", "Enter your PIN to carry on."));
        }
        self.store.get(SESSION_TOKEN)
    }

    pub fn set_token(&self, token: &str) -> CmdResult<()> {
        if !valid_token(token) {
            return Err(CmdError::invalid("That isn't a session token."));
        }
        let previous = self.store.get(SESSION_TOKEN)?;
        if previous.as_deref() != Some(token) {
            // A new sign-in: the old one's PIN doesn't carry over.
            self.store.delete(DEVICE_PIN)?;
        }
        self.store.set(SESSION_TOKEN, token)?;
        self.locked.store(false, Ordering::SeqCst);
        Ok(())
    }

    pub fn clear_token(&self) -> CmdResult<()> {
        self.store.delete(SESSION_TOKEN)?;
        self.store.delete(DEVICE_PIN)?;
        self.locked.store(false, Ordering::SeqCst);
        Ok(())
    }

    // ── Device id ────────────────────────────────────────────────────────

    pub fn device_id(&self) -> CmdResult<Option<String>> {
        self.store.get(DEVICE_ID)
    }

    pub fn set_device_id(&self, id: &str) -> CmdResult<()> {
        if !valid_device_id(id) {
            return Err(CmdError::invalid("That isn't a device id."));
        }
        self.store.set(DEVICE_ID, id)
    }

    pub fn clear_device_id(&self) -> CmdResult<()> {
        self.store.delete(DEVICE_ID)
    }

    // ── Device PIN ───────────────────────────────────────────────────────

    pub fn pin_status(&self) -> CmdResult<PinStatus> {
        let record = self.pin_record()?;
        Ok(PinStatus {
            set: record.is_some(),
            locked: self.is_locked(),
            remaining: record
                .map(|r| MAX_PIN_ATTEMPTS.saturating_sub(r.failures))
                .unwrap_or(MAX_PIN_ATTEMPTS),
        })
    }

    /// Set or change the PIN. Only while signed in and unlocked.
    pub fn set_pin(&self, pin: &str) -> CmdResult<PinStatus> {
        if self.is_locked() {
            return Err(CmdError::new("LOCKED", "Enter your PIN to carry on."));
        }
        if self.store.get(SESSION_TOKEN)?.is_none() {
            return Err(CmdError::new("SIGNED_OUT", "Sign in before setting a PIN."));
        }
        if !valid_pin(pin) {
            return Err(CmdError::invalid("A PIN is 4 to 6 digits."));
        }
        let salt = SaltString::generate(&mut OsRng);
        let hash = Argon2::default()
            .hash_password(pin.as_bytes(), &salt)
            .map_err(|_| CmdError::keystore("Couldn't save the PIN."))?
            .to_string();
        self.save_pin(&PinRecord {
            v: 1,
            hash,
            failures: 0,
        })?;
        self.pin_status()
    }

    /// Remove the PIN. Only while unlocked (the person is already in).
    pub fn clear_pin(&self) -> CmdResult<PinStatus> {
        if self.is_locked() {
            return Err(CmdError::new("LOCKED", "Enter your PIN to carry on."));
        }
        self.store.delete(DEVICE_PIN)?;
        self.pin_status()
    }

    /// Lock now (the "Lock" button, or the app starting). No-op without a PIN.
    pub fn lock(&self) -> CmdResult<PinStatus> {
        if self.pin_record()?.is_some() && self.store.get(SESSION_TOKEN)?.is_some() {
            self.locked.store(true, Ordering::SeqCst);
        }
        self.pin_status()
    }

    pub fn unlock(&self, pin: &str) -> CmdResult<UnlockResult> {
        let Some(mut record) = self.pin_record()? else {
            self.locked.store(false, Ordering::SeqCst);
            return Ok(UnlockResult {
                unlocked: true,
                remaining: MAX_PIN_ATTEMPTS,
                signed_out: false,
            });
        };
        let ok = valid_pin(pin)
            && PasswordHash::new(&record.hash)
                .map(|parsed| {
                    Argon2::default()
                        .verify_password(pin.as_bytes(), &parsed)
                        .is_ok()
                })
                .unwrap_or(false);
        if ok {
            if record.failures != 0 {
                record.failures = 0;
                self.save_pin(&record)?;
            }
            self.locked.store(false, Ordering::SeqCst);
            return Ok(UnlockResult {
                unlocked: true,
                remaining: MAX_PIN_ATTEMPTS,
                signed_out: false,
            });
        }
        record.failures = record.failures.saturating_add(1);
        if record.failures >= MAX_PIN_ATTEMPTS {
            self.clear_token()?;
            return Ok(UnlockResult {
                unlocked: false,
                remaining: 0,
                signed_out: true,
            });
        }
        self.save_pin(&record)?;
        Ok(UnlockResult {
            unlocked: false,
            remaining: MAX_PIN_ATTEMPTS - record.failures,
            signed_out: false,
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::secrets::MemoryStore;

    const TOKEN: &str = "abcdefghijklmnopqrstuvwxyz012345";

    fn signed_in() -> Session {
        let s = Session::new(Box::new(MemoryStore::default()));
        s.set_token(TOKEN).unwrap();
        s
    }

    #[test]
    fn validates_tokens_ids_and_pins() {
        assert!(valid_token(TOKEN));
        assert!(valid_token("abcdefghijklmnop.QRSTUV-_~+/="));
        assert!(!valid_token("short"));
        assert!(!valid_token("has a space in it 1234567890"));
        assert!(!valid_token(&"a".repeat(1025)));
        assert!(valid_device_id("3f2a1b4c-0000-4000-8000-123456789abc"));
        assert!(!valid_device_id("../../etc"));
        assert!(valid_pin("1234") && valid_pin("123456"));
        assert!(!valid_pin("123") && !valid_pin("1234567") && !valid_pin("12a4"));
    }

    #[test]
    fn token_round_trip_and_sign_out_clears_the_pin() {
        let s = signed_in();
        assert_eq!(s.token().unwrap().as_deref(), Some(TOKEN));
        s.set_pin("2468").unwrap();
        s.clear_token().unwrap();
        assert_eq!(s.token().unwrap(), None);
        assert!(!s.pin_status().unwrap().set);
    }

    #[test]
    fn a_new_sign_in_drops_the_old_pin_but_a_refresh_keeps_it() {
        let s = signed_in();
        s.set_pin("2468").unwrap();
        s.set_token(TOKEN).unwrap();
        assert!(s.pin_status().unwrap().set);
        s.set_token("zyxwvutsrqponmlkjihgfedcba543210").unwrap();
        assert!(!s.pin_status().unwrap().set);
    }

    #[test]
    fn locked_hides_the_token_until_the_right_pin() {
        let s = signed_in();
        s.set_pin("2468").unwrap();
        assert!(s.lock().unwrap().locked);
        assert_eq!(s.token().unwrap_err().code, "LOCKED");
        assert_eq!(s.set_pin("1111").unwrap_err().code, "LOCKED");
        let wrong = s.unlock("1357").unwrap();
        assert!(!wrong.unlocked && wrong.remaining == 4 && !wrong.signed_out);
        let right = s.unlock("2468").unwrap();
        assert!(right.unlocked);
        assert_eq!(s.token().unwrap().as_deref(), Some(TOKEN));
        // The count resets after a right PIN.
        assert_eq!(s.pin_status().unwrap().remaining, MAX_PIN_ATTEMPTS);
    }

    #[test]
    fn five_wrong_pins_end_the_session() {
        let s = signed_in();
        s.set_pin("2468").unwrap();
        s.lock().unwrap();
        for left in (1..MAX_PIN_ATTEMPTS).rev() {
            assert_eq!(s.unlock("0000").unwrap().remaining, left);
        }
        let last = s.unlock("0000").unwrap();
        assert!(last.signed_out && !last.unlocked);
        assert!(!s.is_locked());
        assert_eq!(s.token().unwrap(), None);
        assert!(!s.pin_status().unwrap().set);
    }

    #[test]
    fn starts_locked_when_the_sign_in_has_a_pin() {
        let store = MemoryStore::default();
        let s = Session::new(Box::new(store));
        s.set_token(TOKEN).unwrap();
        s.set_pin("2468").unwrap();
        // Re-open over the same values.
        let Session { store, .. } = s;
        let reopened = Session::new(store);
        assert!(reopened.is_locked());
    }

    #[test]
    fn lock_without_a_pin_does_nothing() {
        let s = signed_in();
        assert!(!s.lock().unwrap().locked);
        let s = Session::new(Box::new(MemoryStore::default()));
        assert_eq!(s.set_pin("2468").unwrap_err().code, "SIGNED_OUT");
    }

    #[test]
    fn the_pin_is_stored_hashed() {
        let store = MemoryStore::default();
        let s = Session::new(Box::new(store));
        s.set_token(TOKEN).unwrap();
        s.set_pin("246810").unwrap();
        let raw = s.store.get(DEVICE_PIN).unwrap().unwrap();
        assert!(raw.contains("$argon2id$"));
        assert!(!raw.contains("246810"));
    }
}
