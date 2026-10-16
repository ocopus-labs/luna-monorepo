//! The device-bound session on this PC (tauri-offline-brief §3.3,
//! offline-write-brief §6.4–6.5): the bearer token, the registered device id,
//! the per-person device PINs that lock the app and unlock it offline, and the
//! clock high-water mark.
//!
//! - The token is handed to the web app only through `session_token_get`,
//!   a command granted to the `main` window alone, and **not at all while the
//!   app is locked**, nor while someone other than the signed-in person has
//!   unlocked it (an offline user switch on a shared till: they may work
//!   offline, but never online as the person who signed in). The lock is
//!   enforced here, not just drawn over the page.
//! - Each person sets their own PIN on this device while signed in online
//!   (OFF-02c). It is exactly 6 digits, kept only as an Argon2id hash
//!   (m = 64 MiB, t = 3) in Windows Credential Manager, checked here, and
//!   never returned to the page: the page only learns "right", "wrong, N
//!   left" or "locked until". Five wrong tries lock that person's PIN for
//!   15 minutes (measured against the high-water mark, so winding the clock
//!   back doesn't shorten it); five more after that lock it until they sign
//!   in online (§6.5), so moving the clock forward buys at most ten guesses.
//! - Nobody changes or removes another person's PIN: while someone has
//!   unlocked the app offline, only their own PIN can be changed.
//! - Signing out removes the signed-in person's PIN unless they chose to
//!   keep it on this device (§13.3, default: removed).
//! - The clock high-water mark (§6.4): the latest device time seen, plus the
//!   last server offset. A device clock that goes back past the tolerance
//!   sets `back` until the next server contact, and the web app refuses
//!   offline writes while it is set.

use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Mutex;
use std::time::{SystemTime, UNIX_EPOCH};

use argon2::password_hash::{
    rand_core::OsRng, PasswordHash, PasswordHasher, PasswordVerifier, SaltString,
};
use argon2::{Algorithm, Argon2, Params, Version};
use serde::{Deserialize, Serialize};

use crate::error::{CmdError, CmdResult};
use crate::secrets::{
    SecretStore, DEVICE_ID, LEGACY_DEVICE_PIN, OFFLINE_CLOCK, PIN_INDEX, PIN_PREFIX, SESSION_TOKEN,
    SESSION_USER,
};

/// Wrong PINs in a row before that person's PIN is locked.
pub const MAX_PIN_ATTEMPTS: u8 = 5;
/// How long a PIN stays locked after too many wrong tries.
pub const PIN_LOCK_MS: i64 = 15 * 60_000;
/// Lockouts in a row before the PIN needs an online sign-in.
pub const MAX_LOCKOUTS: u8 = 2;
/// How far the clock may step back before offline writes stop.
pub const CLOCK_TOLERANCE_MS: i64 = 5 * 60_000;
/// People per device who may hold a PIN (`OFFLINE_MAX_PIN_USERS_PER_DEVICE`).
pub const MAX_PIN_USERS: usize = 50;
/// User ids per Credential Manager entry of the PIN index (UTF-16 blobs cap at 2 560 bytes).
const INDEX_CHUNK: usize = 20;
/// The high-water mark is written back at most this often while it only moves forward.
const CLOCK_PERSIST_STEP_MS: i64 = 60_000;

/// Argon2id m = 64 MiB, t = 3, p = 1 (offline-write-brief §6.5).
fn production_params() -> Params {
    Params::new(64 * 1024, 3, 1, None).expect("valid Argon2 params")
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct PinRecord {
    v: u8,
    /// PHC string: `$argon2id$v=19$m=65536,t=3,p=1$<salt>$<hash>`.
    hash: String,
    failures: u8,
    /// Device-clock ms; set after five wrong tries.
    #[serde(default)]
    locked_until: Option<i64>,
    /// Lockouts since the last right PIN. The second one needs an online
    /// sign-in (moving the clock forward can't buy more offline guesses).
    #[serde(default)]
    lockouts: u8,
    /// Kept after its owner signs out (they chose so when they set it).
    #[serde(default)]
    keep: bool,
    #[serde(default)]
    set_at: i64,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ClockState {
    pub v: u8,
    pub high_water: i64,
    pub skew_ms: i64,
    pub back: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ClockStatus {
    /// Device clock ms.
    pub high_water: i64,
    /// `server − device` at the last server contact.
    pub skew_ms: i64,
    /// The clock went back: no offline writes until the next server contact.
    pub back: bool,
    /// Best estimate of the server clock: `max(device, highWater) + skew`.
    pub now: i64,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PinUser {
    pub user_id: String,
    pub keep: bool,
    /// Tries left before the PIN locks (0 while locked).
    pub remaining: u8,
    /// Server-clock ms while locked.
    pub locked_until: Option<i64>,
    /// Locked until they sign in online with their password.
    pub needs_online: bool,
    pub set_at: i64,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PinStatus {
    /// The app is locked: no token until someone unlocks with their PIN.
    pub locked: bool,
    /// Who unlocked it last (null: nobody since start / sign-in).
    pub active_user: Option<String>,
    /// The person signed in online on this device (told by the page).
    pub session_user: Option<String>,
    /// The signed-in person has a PIN here (the app starts locked).
    pub set: bool,
    pub users: Vec<PinUser>,
    pub clock: ClockStatus,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct UnlockResult {
    pub unlocked: bool,
    pub remaining: u8,
    /// Server-clock ms while that PIN is locked.
    pub locked_until: Option<i64>,
    /// Locked until that person signs in online with their password.
    pub needs_online: bool,
}

/// A manager's PIN check for an approval (OFF-07). The PIN never comes back.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ApproverResult {
    pub verified: bool,
    pub remaining: u8,
    /// Server-clock ms while that PIN is locked.
    pub locked_until: Option<i64>,
    /// Locked until that person signs in online with their password.
    pub needs_online: bool,
}

type Clock = Box<dyn Fn() -> i64 + Send + Sync>;

pub struct Session {
    store: Box<dyn SecretStore>,
    locked: AtomicBool,
    active: Mutex<Option<String>>,
    clock_state: Mutex<Option<ClockState>>,
    now: Clock,
    params: Params,
}

fn system_now() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as i64)
        .unwrap_or(0)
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

/// Better Auth user ids: short, URL-safe.
pub fn valid_user_id(id: &str) -> bool {
    (1..=64).contains(&id.len())
        && id
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_')
}

/// Exactly 6 digits (`OFFLINE_PIN_PATTERN`).
pub fn valid_pin(pin: &str) -> bool {
    pin.len() == 6 && pin.bytes().all(|b| b.is_ascii_digit())
}

/// One repeated digit or a run up or down (`isWeakPin` in `@ocopus/domain`).
pub fn weak_pin(pin: &str) -> bool {
    let d: Vec<i32> = pin.bytes().map(|b| (b - b'0') as i32).collect();
    if d.len() < 2 {
        return false;
    }
    let steps: Vec<i32> = d.windows(2).map(|w| (w[1] - w[0] + 10) % 10).collect();
    steps.iter().all(|&s| s == 0) || steps.iter().all(|&s| s == 1) || steps.iter().all(|&s| s == 9)
}

fn locked_err() -> CmdError {
    CmdError::new("LOCKED", "Enter your PIN to carry on.")
}

impl Session {
    pub fn new(store: Box<dyn SecretStore>) -> Self {
        Self::with(store, Box::new(system_now), production_params())
    }

    /// Starts locked when the signed-in person has a PIN here (the app was
    /// closed or the PC restarted while signed in).
    pub fn with(store: Box<dyn SecretStore>, now: Clock, params: Params) -> Self {
        let session = Self {
            store,
            locked: AtomicBool::new(false),
            active: Mutex::new(None),
            clock_state: Mutex::new(None),
            now,
            params,
        };
        // The TAURI-04 single PIN belonged to "this sign-in" with no person:
        // it can't become anyone's offline PIN, so it goes (pre-launch).
        let _ = session.store.delete(LEGACY_DEVICE_PIN);
        let stored = session
            .store
            .get(OFFLINE_CLOCK)
            .ok()
            .flatten()
            .and_then(|raw| serde_json::from_str::<ClockState>(&raw).ok())
            .filter(|c| c.v == 1);
        *session.clock_state.lock().unwrap() = stored;
        let locked = session.session_user_has_pin()
            && matches!(session.store.get(SESSION_TOKEN), Ok(Some(_)));
        session.locked.store(locked, Ordering::SeqCst);
        session
    }

    fn hasher(&self) -> Argon2<'static> {
        Argon2::new(Algorithm::Argon2id, Version::V0x13, self.params.clone())
    }

    pub fn is_locked(&self) -> bool {
        self.locked.load(Ordering::SeqCst)
    }

    fn session_user(&self) -> CmdResult<Option<String>> {
        self.store.get(SESSION_USER)
    }

    fn active_user(&self) -> Option<String> {
        self.active.lock().unwrap().clone()
    }

    fn session_user_has_pin(&self) -> bool {
        matches!(self.session_user(), Ok(Some(u)) if matches!(self.pin_record(&u), Ok(Some(_))))
    }

    // ── Clock high-water mark ────────────────────────────────────────────

    fn save_clock(&self, state: &ClockState) -> CmdResult<()> {
        let raw = serde_json::to_string(state)
            .map_err(|_| CmdError::keystore("Couldn't save the clock."))?;
        self.store.set(OFFLINE_CLOCK, &raw)
    }

    fn status_of(state: &ClockState, device_now: i64) -> ClockStatus {
        ClockStatus {
            high_water: state.high_water,
            skew_ms: state.skew_ms,
            back: state.back,
            now: device_now.max(state.high_water) + state.skew_ms,
        }
    }

    /// A tick (`advanceOfflineClock`), or a server contact
    /// (`observeServerTime`) when the page passes the server's clock.
    pub fn clock(&self, server_ms: Option<i64>) -> CmdResult<ClockStatus> {
        let device_now = (self.now)();
        let mut guard = self.clock_state.lock().unwrap();
        let previous = guard.clone();
        let next = match (server_ms, previous.as_ref()) {
            (Some(server), _) => ClockState {
                v: 1,
                high_water: device_now,
                skew_ms: server - device_now,
                back: false,
            },
            (None, None) => ClockState {
                v: 1,
                high_water: device_now,
                skew_ms: 0,
                back: false,
            },
            (None, Some(s)) if device_now < s.high_water - CLOCK_TOLERANCE_MS => ClockState {
                back: true,
                ..s.clone()
            },
            (None, Some(s)) => ClockState {
                high_water: s.high_water.max(device_now),
                ..s.clone()
            },
        };
        let persist = match previous.as_ref() {
            None => true,
            Some(p) => {
                server_ms.is_some()
                    || p.back != next.back
                    || next.high_water - p.high_water >= CLOCK_PERSIST_STEP_MS
            }
        };
        if persist {
            self.save_clock(&next)?;
            *guard = Some(next.clone());
        } else if let Some(p) = guard.as_mut() {
            // Keep the in-memory mark exact; the stored one trails by < 1 min.
            p.high_water = next.high_water;
        }
        Ok(Self::status_of(&next, device_now))
    }

    /// Device time that never runs backwards (for PIN locks).
    fn steady_now(&self) -> i64 {
        let device_now = (self.now)();
        let hw = self
            .clock_state
            .lock()
            .unwrap()
            .as_ref()
            .map(|c| c.high_water)
            .unwrap_or(device_now);
        device_now.max(hw)
    }

    fn skew(&self) -> i64 {
        self.clock_state
            .lock()
            .unwrap()
            .as_ref()
            .map(|c| c.skew_ms)
            .unwrap_or(0)
    }

    // ── PIN records ──────────────────────────────────────────────────────

    fn pin_key(user_id: &str) -> String {
        format!("{PIN_PREFIX}{user_id}")
    }

    fn pin_record(&self, user_id: &str) -> CmdResult<Option<PinRecord>> {
        Ok(self
            .store
            .get(&Self::pin_key(user_id))?
            .and_then(|raw| serde_json::from_str::<PinRecord>(&raw).ok())
            .filter(|r| r.v == 2))
    }

    fn save_pin(&self, user_id: &str, record: &PinRecord) -> CmdResult<()> {
        let raw = serde_json::to_string(record)
            .map_err(|_| CmdError::keystore("Couldn't save the PIN."))?;
        self.store.set(&Self::pin_key(user_id), &raw)
    }

    fn index(&self) -> CmdResult<Vec<String>> {
        let mut ids = Vec::new();
        for chunk in 0..MAX_PIN_USERS.div_ceil(INDEX_CHUNK) {
            match self.store.get(&format!("{PIN_INDEX}.{chunk}"))? {
                Some(raw) => ids.extend(
                    raw.split(',')
                        .filter(|s| valid_user_id(s))
                        .map(str::to_owned),
                ),
                None => break,
            }
        }
        Ok(ids)
    }

    fn save_index(&self, ids: &[String]) -> CmdResult<()> {
        let chunks: Vec<&[String]> = ids.chunks(INDEX_CHUNK).collect();
        for slot in 0..MAX_PIN_USERS.div_ceil(INDEX_CHUNK) {
            let key = format!("{PIN_INDEX}.{slot}");
            match chunks.get(slot) {
                Some(c) => self.store.set(&key, &c.join(","))?,
                None => self.store.delete(&key)?,
            }
        }
        Ok(())
    }

    fn remove_pin(&self, user_id: &str) -> CmdResult<()> {
        self.store.delete(&Self::pin_key(user_id))?;
        let ids: Vec<String> = self.index()?.into_iter().filter(|u| u != user_id).collect();
        self.save_index(&ids)
    }

    // ── Token ────────────────────────────────────────────────────────────

    pub fn token(&self) -> CmdResult<Option<String>> {
        if self.is_locked() {
            return Err(locked_err());
        }
        if let (Some(active), Some(session)) = (self.active_user(), self.session_user()?) {
            if active != session {
                return Err(CmdError::new(
                    "OTHER_USER",
                    "Someone else is using the app offline. Sign in to go online.",
                ));
            }
        }
        self.store.get(SESSION_TOKEN)
    }

    /// The token for native background work that never reaches the page:
    /// the LAN hub's cloud calls (LAN-01). Not gated by the app lock or the
    /// offline user (like the Android background drain's credentials,
    /// NAT-12): the hub forwards commands each device already captured and
    /// signed (each checked against its own actor), reads the change feed
    /// as STAFF (`view=staff`) and reports its own status. It must keep
    /// running while the hub PC sits locked between shifts.
    pub fn token_background(&self) -> CmdResult<Option<String>> {
        self.store.get(SESSION_TOKEN)
    }

    pub fn set_token(&self, token: &str) -> CmdResult<()> {
        if !valid_token(token) {
            return Err(CmdError::invalid("That isn't a session token."));
        }
        let previous = self.store.get(SESSION_TOKEN)?;
        if previous.as_deref() != Some(token) {
            // A new sign-in: the previous person's PIN goes unless they kept
            // it (as on sign-out), and who it is now arrives with
            // `session_user_set`.
            if let Some(user) = self.session_user()? {
                if matches!(self.pin_record(&user)?, Some(r) if !r.keep) {
                    self.remove_pin(&user)?;
                }
            }
            self.store.delete(SESSION_USER)?;
            *self.active.lock().unwrap() = None;
        }
        self.store.set(SESSION_TOKEN, token)?;
        self.locked.store(false, Ordering::SeqCst);
        Ok(())
    }

    /// Sign-out: the token goes, and the signed-in person's PIN too unless
    /// they chose to keep it here.
    pub fn clear_token(&self) -> CmdResult<()> {
        if let Some(user) = self.session_user()? {
            if matches!(self.pin_record(&user)?, Some(r) if !r.keep) {
                self.remove_pin(&user)?;
            }
        }
        self.store.delete(SESSION_TOKEN)?;
        self.store.delete(SESSION_USER)?;
        *self.active.lock().unwrap() = None;
        self.locked.store(false, Ordering::SeqCst);
        Ok(())
    }

    /// The person the current token belongs to (the page read the session).
    /// Set once per sign-in, only while the token is usable: nobody can
    /// rename the owner of a token (an offline user can't claim it).
    pub fn set_session_user(&self, user_id: &str) -> CmdResult<PinStatus> {
        if !valid_user_id(user_id) {
            return Err(CmdError::invalid("That isn't a user id."));
        }
        if self.is_locked() {
            return Err(locked_err());
        }
        if self.store.get(SESSION_TOKEN)?.is_none() {
            return Err(CmdError::new("SIGNED_OUT", "Sign in first."));
        }
        // Once told, the owner of a token never changes (a new sign-in clears it).
        if let Some(current) = self.session_user()? {
            if current != user_id {
                return Err(CmdError::new(
                    "OTHER_USER",
                    "This sign-in belongs to someone else. Sign in again.",
                ));
            }
        }
        if let Some(active) = self.active_user() {
            if active != user_id {
                return Err(CmdError::new(
                    "OTHER_USER",
                    "Someone else is using the app offline. Sign in to go online.",
                ));
            }
        }
        self.store.set(SESSION_USER, user_id)?;
        // They signed in online with their password: an online-only PIN lock ends.
        if let Some(mut r) = self.pin_record(user_id)? {
            if r.lockouts >= MAX_LOCKOUTS || r.locked_until.is_some() {
                r.lockouts = 0;
                r.failures = 0;
                r.locked_until = None;
                self.save_pin(user_id, &r)?;
            }
        }
        self.pin_status()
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

    /// Unpairing: the device id goes, and every PIN on it with it.
    pub fn clear_device_id(&self) -> CmdResult<()> {
        for user in self.index()? {
            self.store.delete(&Self::pin_key(&user))?;
        }
        self.save_index(&[])?;
        *self.active.lock().unwrap() = None;
        self.locked.store(false, Ordering::SeqCst);
        self.store.delete(DEVICE_ID)
    }

    // ── Device PINs ──────────────────────────────────────────────────────

    pub fn pin_status(&self) -> CmdResult<PinStatus> {
        let clock = self.clock(None)?;
        let now = self.steady_now();
        let skew = self.skew();
        let mut users = Vec::new();
        for id in self.index()? {
            if let Some(r) = self.pin_record(&id)? {
                let needs_online = r.lockouts >= MAX_LOCKOUTS;
                let locked_until = r.locked_until.filter(|&t| t > now);
                users.push(PinUser {
                    user_id: id,
                    keep: r.keep,
                    remaining: if locked_until.is_some() || needs_online {
                        0
                    } else {
                        MAX_PIN_ATTEMPTS.saturating_sub(r.failures)
                    },
                    locked_until: locked_until.map(|t| t + skew),
                    needs_online,
                    set_at: r.set_at,
                });
            }
        }
        let session_user = self.session_user()?;
        let set = session_user
            .as_ref()
            .is_some_and(|s| users.iter().any(|u| &u.user_id == s));
        Ok(PinStatus {
            locked: self.is_locked(),
            active_user: self.active_user(),
            session_user,
            set,
            users,
            clock,
        })
    }

    /// Set or change the signed-in person's own PIN, online and unlocked.
    pub fn set_pin(&self, user_id: &str, pin: &str, keep: bool) -> CmdResult<PinStatus> {
        if self.is_locked() {
            return Err(locked_err());
        }
        if self.store.get(SESSION_TOKEN)?.is_none() {
            return Err(CmdError::new("SIGNED_OUT", "Sign in before setting a PIN."));
        }
        if self.session_user()?.as_deref() != Some(user_id) {
            return Err(CmdError::new(
                "NOT_SIGNED_IN_USER",
                "Only the person signed in can set their PIN.",
            ));
        }
        // Someone else unlocked the app offline: they can't replace the
        // signed-in person's PIN (and so get their token).
        if self.active_user().is_some_and(|a| a != user_id) {
            return Err(CmdError::new(
                "NOT_SIGNED_IN_USER",
                "Only that person can change their PIN.",
            ));
        }
        if !valid_pin(pin) {
            return Err(CmdError::invalid("A PIN is 6 digits."));
        }
        if weak_pin(pin) {
            return Err(CmdError::invalid(
                "That PIN is too easy to guess. Avoid repeats and runs like 123456.",
            ));
        }
        let mut ids = self.index()?;
        if !ids.iter().any(|u| u == user_id) {
            if ids.len() >= MAX_PIN_USERS {
                return Err(CmdError::new(
                    "PIN_USERS_FULL",
                    "This device already has the most PINs it can hold.",
                ));
            }
            ids.push(user_id.to_owned());
        }
        let salt = SaltString::generate(&mut OsRng);
        let hash = self
            .hasher()
            .hash_password(pin.as_bytes(), &salt)
            .map_err(|_| CmdError::keystore("Couldn't save the PIN."))?
            .to_string();
        self.save_pin(
            user_id,
            &PinRecord {
                v: 2,
                hash,
                failures: 0,
                locked_until: None,
                lockouts: 0,
                keep,
                set_at: (self.now)(),
            },
        )?;
        self.save_index(&ids)?;
        *self.active.lock().unwrap() = Some(user_id.to_owned());
        self.pin_status()
    }

    /// Remove a PIN: the person's own (signed in or unlocked), while unlocked.
    pub fn clear_pin(&self, user_id: &str) -> CmdResult<PinStatus> {
        if self.is_locked() {
            return Err(locked_err());
        }
        let own = match self.active_user() {
            // Unlocked with a PIN: only that person's own.
            Some(active) => active == user_id,
            None => self.session_user()?.as_deref() == Some(user_id),
        };
        if !own {
            return Err(CmdError::new(
                "NOT_SIGNED_IN_USER",
                "Only that person can remove their PIN.",
            ));
        }
        self.remove_pin(user_id)?;
        self.pin_status()
    }

    /// Lock now (the "Lock" / "Switch person" button). No-op with no PIN on
    /// the device or nobody signed in.
    pub fn lock(&self) -> CmdResult<PinStatus> {
        if !self.index()?.is_empty() && self.store.get(SESSION_TOKEN)?.is_some() {
            self.locked.store(true, Ordering::SeqCst);
            *self.active.lock().unwrap() = None;
        }
        self.pin_status()
    }

    pub fn unlock(&self, user_id: &str, pin: &str) -> CmdResult<UnlockResult> {
        let result = self.check_pin(user_id, pin)?;
        if result.unlocked {
            *self.active.lock().unwrap() = Some(user_id.to_owned());
            self.locked.store(false, Ordering::SeqCst);
        }
        Ok(result)
    }

    /// OFF-07 (offline-write-brief §9): a manager's own PIN to approve
    /// someone else's action on this device, without unlocking the app as
    /// them (the person using it stays who they are). The same record, the
    /// same 5 wrong → 15 min lock on the high-water clock and the same
    /// second-lockout rule as `unlock`, so approving is no extra way to
    /// guess. Refused while the app is locked: an approval happens inside
    /// someone's unlocked session.
    pub fn verify_approver(&self, user_id: &str, pin: &str) -> CmdResult<ApproverResult> {
        if self.is_locked() {
            return Err(locked_err());
        }
        let r = self.check_pin(user_id, pin)?;
        Ok(ApproverResult {
            verified: r.unlocked,
            remaining: r.remaining,
            locked_until: r.locked_until,
            needs_online: r.needs_online,
        })
    }

    /// The PIN check shared by `unlock` and `verify_approver`; counts failures.
    fn check_pin(&self, user_id: &str, pin: &str) -> CmdResult<UnlockResult> {
        if !valid_user_id(user_id) {
            return Err(CmdError::invalid("That isn't a user id."));
        }
        let Some(mut record) = self.pin_record(user_id)? else {
            return Err(CmdError::new(
                "NO_PIN",
                "There's no PIN for that person here.",
            ));
        };
        self.clock(None)?;
        let now = self.steady_now();
        let skew = self.skew();
        if record.lockouts >= MAX_LOCKOUTS {
            return Ok(UnlockResult {
                unlocked: false,
                remaining: 0,
                locked_until: None,
                needs_online: true,
            });
        }
        if let Some(until) = record.locked_until {
            if until > now {
                return Ok(UnlockResult {
                    unlocked: false,
                    remaining: 0,
                    locked_until: Some(until + skew),
                    needs_online: false,
                });
            }
            record.locked_until = None;
            record.failures = 0;
        }
        let ok = valid_pin(pin)
            && PasswordHash::new(&record.hash)
                .map(|parsed| {
                    Argon2::default()
                        .verify_password(pin.as_bytes(), &parsed)
                        .is_ok()
                })
                .unwrap_or(false);
        if ok {
            record.failures = 0;
            record.locked_until = None;
            record.lockouts = 0;
            self.save_pin(user_id, &record)?;
            return Ok(UnlockResult {
                unlocked: true,
                remaining: MAX_PIN_ATTEMPTS,
                locked_until: None,
                needs_online: false,
            });
        }
        record.failures = record.failures.saturating_add(1);
        let result = if record.failures >= MAX_PIN_ATTEMPTS {
            let until = now + PIN_LOCK_MS;
            record.failures = 0;
            record.lockouts = record.lockouts.saturating_add(1);
            let needs_online = record.lockouts >= MAX_LOCKOUTS;
            record.locked_until = if needs_online { None } else { Some(until) };
            UnlockResult {
                unlocked: false,
                remaining: 0,
                locked_until: (!needs_online).then_some(until + skew),
                needs_online,
            }
        } else {
            UnlockResult {
                unlocked: false,
                remaining: MAX_PIN_ATTEMPTS - record.failures,
                locked_until: None,
                needs_online: false,
            }
        };
        self.save_pin(user_id, &record)?;
        Ok(result)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::secrets::MemoryStore;
    use std::sync::atomic::AtomicI64;
    use std::sync::Arc;

    const TOKEN: &str = "abcdefghijklmnopqrstuvwxyz012345";
    const ASHA: &str = "user_asha";
    const RAVI: &str = "user_ravi";
    const T0: i64 = 1_792_000_000_000;
    const H: i64 = 3_600_000;

    /// Cheap Argon2 for the tests (the production cost is checked once).
    fn fast() -> Params {
        Params::new(256, 1, 1, None).unwrap()
    }

    struct Rig {
        clock: Arc<AtomicI64>,
    }

    impl Rig {
        fn session(&self, store: Box<dyn SecretStore>) -> Session {
            let c = Arc::clone(&self.clock);
            Session::with(store, Box::new(move || c.load(Ordering::SeqCst)), fast())
        }
        fn set(&self, t: i64) {
            self.clock.store(t, Ordering::SeqCst);
        }
    }

    fn rig() -> Rig {
        Rig {
            clock: Arc::new(AtomicI64::new(T0)),
        }
    }

    fn signed_in(r: &Rig, user: &str) -> Session {
        let s = r.session(Box::new(MemoryStore::default()));
        s.set_token(TOKEN).unwrap();
        s.set_session_user(user).unwrap();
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
        assert!(valid_user_id("aB3_x-9") && !valid_user_id("a,b") && !valid_user_id(""));
        assert!(valid_pin("482915"));
        assert!(!valid_pin("4829") && !valid_pin("4829150") && !valid_pin("48a915"));
        assert!(
            weak_pin("111111") && weak_pin("123456") && weak_pin("654321") && weak_pin("890123")
        );
        assert!(!weak_pin("482915"));
    }

    #[test]
    fn only_the_signed_in_person_sets_their_pin() {
        let r = rig();
        let s = signed_in(&r, ASHA);
        assert_eq!(
            s.set_pin(RAVI, "482915", false).unwrap_err().code,
            "NOT_SIGNED_IN_USER"
        );
        assert_eq!(
            s.set_pin(ASHA, "1234", false).unwrap_err().code,
            "INVALID_INPUT"
        );
        assert_eq!(
            s.set_pin(ASHA, "123456", false).unwrap_err().code,
            "INVALID_INPUT"
        );
        let status = s.set_pin(ASHA, "482915", false).unwrap();
        assert!(status.set);
        assert_eq!(status.users.len(), 1);
        assert_eq!(status.active_user.as_deref(), Some(ASHA));
        let unsigned = r.session(Box::new(MemoryStore::default()));
        assert_eq!(
            unsigned.set_pin(ASHA, "482915", false).unwrap_err().code,
            "SIGNED_OUT"
        );
    }

    #[test]
    fn the_pin_is_stored_as_an_argon2id_hash_at_the_brief_cost() {
        let store = MemoryStore::default();
        let s = Session::new(Box::new(store));
        s.set_token(TOKEN).unwrap();
        s.set_session_user(ASHA).unwrap();
        s.set_pin(ASHA, "482915", false).unwrap();
        let raw = s.store.get(&Session::pin_key(ASHA)).unwrap().unwrap();
        assert!(raw.contains("$argon2id$v=19$m=65536,t=3,p=1$"));
        assert!(!raw.contains("482915"));
        let status = serde_json::to_string(&s.pin_status().unwrap()).unwrap();
        assert!(!status.contains("argon2") && !status.contains("482915"));
    }

    #[test]
    fn starts_locked_after_a_restart_and_unlocks_with_the_pin() {
        let r = rig();
        let s = signed_in(&r, ASHA);
        s.set_pin(ASHA, "482915", false).unwrap();
        let Session { store, .. } = s;
        let reopened = r.session(store);
        assert!(reopened.is_locked());
        assert_eq!(reopened.token().unwrap_err().code, "LOCKED");
        let wrong = reopened.unlock(ASHA, "000000").unwrap();
        assert!(!wrong.unlocked && wrong.remaining == 4);
        assert!(reopened.unlock(ASHA, "482915").unwrap().unlocked);
        assert_eq!(reopened.token().unwrap().as_deref(), Some(TOKEN));
        assert_eq!(
            reopened.pin_status().unwrap().active_user.as_deref(),
            Some(ASHA)
        );
    }

    #[test]
    fn five_wrong_pins_lock_that_pin_for_15_minutes_and_keep_the_session() {
        let r = rig();
        let s = signed_in(&r, ASHA);
        s.set_pin(ASHA, "482915", false).unwrap();
        s.lock().unwrap();
        for left in (1..MAX_PIN_ATTEMPTS).rev() {
            assert_eq!(s.unlock(ASHA, "000000").unwrap().remaining, left);
        }
        let last = s.unlock(ASHA, "000000").unwrap();
        assert!(!last.unlocked);
        assert_eq!(last.locked_until, Some(T0 + PIN_LOCK_MS));
        // Even the right PIN is refused while locked.
        let right = s.unlock(ASHA, "482915").unwrap();
        assert!(!right.unlocked && right.locked_until.is_some());
        // The session is still there (no sign-out), just locked.
        assert!(s.is_locked());
        assert!(s.store.get(SESSION_TOKEN).unwrap().is_some());
        assert_eq!(s.pin_status().unwrap().users[0].remaining, 0);
        // Winding the clock back doesn't shorten the lock.
        r.set(T0 - 10 * H);
        assert!(!s.unlock(ASHA, "482915").unwrap().unlocked);
        // After 15 minutes it opens.
        r.set(T0 + PIN_LOCK_MS + 1);
        assert!(s.unlock(ASHA, "482915").unwrap().unlocked);
    }

    #[test]
    fn a_second_lockout_needs_an_online_sign_in() {
        let r = rig();
        let s = signed_in(&r, ASHA);
        s.set_pin(ASHA, "482915", true).unwrap();
        s.lock().unwrap();
        for _ in 0..MAX_PIN_ATTEMPTS {
            s.unlock(ASHA, "000000").unwrap();
        }
        // Move the clock forward past the lock and guess five more times.
        r.set(T0 + PIN_LOCK_MS + 1);
        for _ in 0..MAX_PIN_ATTEMPTS - 1 {
            assert!(!s.unlock(ASHA, "000000").unwrap().needs_online);
        }
        let last = s.unlock(ASHA, "000000").unwrap();
        assert!(last.needs_online && last.locked_until.is_none());
        // Even much later, even the right PIN: an online sign-in first.
        r.set(T0 + 10 * H);
        let right = s.unlock(ASHA, "482915").unwrap();
        assert!(!right.unlocked && right.needs_online);
        assert!(s.pin_status().unwrap().users[0].needs_online);
        // She signs in again online (a new token, then her id): the lock ends.
        s.set_token("zyxwvutsrqponmlkjihgfedcba543210").unwrap();
        s.set_session_user(ASHA).unwrap();
        assert!(!s.pin_status().unwrap().users[0].needs_online);
        s.lock().unwrap();
        assert!(s.unlock(ASHA, "482915").unwrap().unlocked);
    }

    #[test]
    fn an_offline_user_cannot_replace_or_remove_the_signed_in_persons_pin() {
        let r = rig();
        let s = signed_in(&r, RAVI);
        s.set_pin(RAVI, "730264", true).unwrap();
        s.clear_token().unwrap();
        s.set_token(TOKEN).unwrap();
        s.set_session_user(ASHA).unwrap();
        s.set_pin(ASHA, "482915", false).unwrap();
        s.lock().unwrap();
        assert!(s.unlock(RAVI, "730264").unwrap().unlocked);
        assert_eq!(
            s.set_pin(ASHA, "111222", false).unwrap_err().code,
            "NOT_SIGNED_IN_USER"
        );
        assert_eq!(s.clear_pin(ASHA).unwrap_err().code, "NOT_SIGNED_IN_USER");
        assert_eq!(s.token().unwrap_err().code, "OTHER_USER");
        // Ravi may remove his own.
        s.clear_pin(RAVI).unwrap();
    }

    /// Ravi (a manager) kept his PIN here; Asha is signed in and unlocked.
    fn manager_and_cashier(r: &Rig) -> Session {
        let s = r.session(Box::new(MemoryStore::default()));
        s.set_token(TOKEN).unwrap();
        s.set_session_user(RAVI).unwrap();
        s.set_pin(RAVI, "730264", true).unwrap();
        s.clear_token().unwrap();
        s.set_token("zyxwvutsrqponmlkjihgfedcba543210").unwrap();
        s.set_session_user(ASHA).unwrap();
        s.set_pin(ASHA, "482915", false).unwrap();
        s.lock().unwrap();
        assert!(s.unlock(ASHA, "482915").unwrap().unlocked);
        s
    }

    #[test]
    fn a_manager_approves_with_their_pin_without_taking_over_the_session() {
        let r = rig();
        let s = manager_and_cashier(&r);
        assert_eq!(s.verify_approver(RAVI, "000000").unwrap().remaining, 4);
        let ok = s.verify_approver(RAVI, "730264").unwrap();
        assert!(ok.verified);
        // Asha is still the one using the app, and still gets her token.
        assert_eq!(s.active_user().as_deref(), Some(ASHA));
        assert!(!s.is_locked());
        assert!(s.token().unwrap().is_some());
        // A right PIN resets the manager's wrong tries.
        let status = s.pin_status().unwrap();
        let ravi = status.users.iter().find(|u| u.user_id == RAVI).unwrap();
        assert_eq!(ravi.remaining, MAX_PIN_ATTEMPTS);
        assert_eq!(
            s.verify_approver("user_nobody", "730264").unwrap_err().code,
            "NO_PIN"
        );
        assert_eq!(
            s.verify_approver("a,b", "730264").unwrap_err().code,
            "INVALID_INPUT"
        );
    }

    #[test]
    fn five_wrong_approval_pins_lock_that_managers_pin_for_15_minutes() {
        let r = rig();
        let s = manager_and_cashier(&r);
        for _ in 0..MAX_PIN_ATTEMPTS - 1 {
            assert!(!s.verify_approver(RAVI, "000000").unwrap().verified);
        }
        let last = s.verify_approver(RAVI, "000000").unwrap();
        assert_eq!(last.locked_until, Some(T0 + PIN_LOCK_MS));
        // Locked for approvals and for unlocking alike, even with the right PIN.
        assert!(!s.verify_approver(RAVI, "730264").unwrap().verified);
        // Asha keeps working.
        assert_eq!(s.active_user().as_deref(), Some(ASHA));
        assert!(s.token().unwrap().is_some());
        // Winding the clock back doesn't shorten it (the high-water mark).
        r.set(T0 - 10 * H);
        assert!(!s.verify_approver(RAVI, "730264").unwrap().verified);
        r.set(T0 + PIN_LOCK_MS + 1);
        assert!(s.verify_approver(RAVI, "730264").unwrap().verified);
    }

    #[test]
    fn approvals_are_refused_while_the_app_is_locked() {
        let r = rig();
        let s = manager_and_cashier(&r);
        s.lock().unwrap();
        assert_eq!(
            s.verify_approver(RAVI, "730264").unwrap_err().code,
            "LOCKED"
        );
    }

    #[test]
    fn a_new_sign_in_drops_the_previous_persons_pin_unless_kept() {
        let r = rig();
        let s = signed_in(&r, ASHA);
        s.set_pin(ASHA, "482915", false).unwrap();
        s.set_token("zyxwvutsrqponmlkjihgfedcba543210").unwrap();
        assert!(s.pin_record(ASHA).unwrap().is_none());
        let s = signed_in(&r, ASHA);
        s.set_pin(ASHA, "482915", true).unwrap();
        s.set_token("zyxwvutsrqponmlkjihgfedcba543210").unwrap();
        assert!(s.pin_record(ASHA).unwrap().is_some());
        // A refresh (the same token) keeps everything.
        s.set_session_user(RAVI).unwrap();
        s.set_token("zyxwvutsrqponmlkjihgfedcba543210").unwrap();
        assert_eq!(s.session_user().unwrap().as_deref(), Some(RAVI));
    }

    #[test]
    fn an_offline_switch_keeps_the_token_from_the_other_person() {
        let r = rig();
        // Ravi set a PIN earlier and kept it; Asha is signed in now.
        let store = MemoryStore::default();
        let s = r.session(Box::new(store));
        s.set_token(TOKEN).unwrap();
        s.set_session_user(RAVI).unwrap();
        s.set_pin(RAVI, "730264", true).unwrap();
        s.clear_token().unwrap();
        assert!(s.pin_record(RAVI).unwrap().is_some(), "kept after sign-out");
        s.set_token("zyxwvutsrqponmlkjihgfedcba543210").unwrap();
        s.set_session_user(ASHA).unwrap();
        s.set_pin(ASHA, "482915", false).unwrap();
        // Offline, Ravi takes over the till.
        s.lock().unwrap();
        assert!(s.unlock(RAVI, "730264").unwrap().unlocked);
        assert!(!s.is_locked());
        assert_eq!(s.token().unwrap_err().code, "OTHER_USER");
        assert_eq!(s.set_session_user(RAVI).unwrap_err().code, "OTHER_USER");
        assert_eq!(s.pin_status().unwrap().active_user.as_deref(), Some(RAVI));
        // Back to Asha: the token is hers again.
        s.lock().unwrap();
        assert!(s.unlock(ASHA, "482915").unwrap().unlocked);
        assert!(s.token().unwrap().is_some());
    }

    #[test]
    fn sign_out_removes_the_pin_unless_kept() {
        let r = rig();
        let s = signed_in(&r, ASHA);
        s.set_pin(ASHA, "482915", false).unwrap();
        s.clear_token().unwrap();
        assert!(s.pin_record(ASHA).unwrap().is_none());
        assert!(s.index().unwrap().is_empty());
        let s = signed_in(&r, ASHA);
        s.set_pin(ASHA, "482915", true).unwrap();
        s.clear_token().unwrap();
        assert!(s.pin_record(ASHA).unwrap().is_some());
        assert_eq!(s.token().unwrap(), None);
    }

    #[test]
    fn unpairing_removes_every_pin() {
        let r = rig();
        let s = signed_in(&r, ASHA);
        s.set_pin(ASHA, "482915", true).unwrap();
        s.set_device_id("3f2a1b4c-0000-4000-8000-123456789abc")
            .unwrap();
        s.clear_device_id().unwrap();
        assert!(s.pin_status().unwrap().users.is_empty());
    }

    #[test]
    fn the_index_spans_chunks() {
        let r = rig();
        let s = signed_in(&r, ASHA);
        let ids: Vec<String> = (0..MAX_PIN_USERS).map(|i| format!("user_{i:02}")).collect();
        s.save_index(&ids).unwrap();
        assert_eq!(s.index().unwrap(), ids);
        s.save_index(&ids[..3]).unwrap();
        assert_eq!(s.index().unwrap().len(), 3);
    }

    #[test]
    fn a_clock_set_back_is_flagged_until_the_server_answers() {
        let r = rig();
        let s = signed_in(&r, ASHA);
        assert!(!s.clock(None).unwrap().back);
        r.set(T0 + 2 * H);
        assert!(!s.clock(None).unwrap().back);
        // Set back two hours.
        r.set(T0);
        let back = s.clock(None).unwrap();
        assert!(back.back);
        assert_eq!(back.now, T0 + 2 * H);
        // Survives a restart.
        let Session { store, .. } = s;
        let reopened = r.session(store);
        assert!(reopened.clock(None).unwrap().back);
        // The server says the time: cleared, offset measured (device 10 min slow).
        let fixed = reopened.clock(Some(T0 + 10 * 60_000)).unwrap();
        assert!(!fixed.back);
        assert_eq!(fixed.skew_ms, 10 * 60_000);
        r.set(T0 + 60_000);
        assert!(!reopened.clock(None).unwrap().back);
    }

    #[test]
    fn small_steps_back_pass_but_add_up() {
        let r = rig();
        let s = signed_in(&r, ASHA);
        s.clock(None).unwrap();
        let step = CLOCK_TOLERANCE_MS - 60_000;
        r.set(T0 - step);
        assert!(!s.clock(None).unwrap().back);
        r.set(T0 - 2 * step);
        assert!(s.clock(None).unwrap().back);
    }

    #[test]
    fn lock_needs_a_pin_and_a_session() {
        let r = rig();
        let s = signed_in(&r, ASHA);
        assert!(!s.lock().unwrap().locked);
        let s = r.session(Box::new(MemoryStore::default()));
        assert!(!s.lock().unwrap().locked);
    }

    #[test]
    fn the_legacy_single_pin_is_dropped() {
        let r = rig();
        let store = MemoryStore::default();
        store
            .set(LEGACY_DEVICE_PIN, "{\"v\":1,\"hash\":\"x\",\"failures\":0}")
            .unwrap();
        store.set(SESSION_TOKEN, TOKEN).unwrap();
        let s = r.session(Box::new(store));
        assert!(!s.is_locked());
        assert_eq!(s.store.get(LEGACY_DEVICE_PIN).unwrap(), None);
    }
}
