//! Who decides new commands for the outlet (LAN-02, offline-write-brief
//! §10.5), and the hub's side of it.
//!
//! - **cloud**: the hub relays each till's batch to the cloud at once (LAN-01).
//! - **hub**: the cloud hasn't answered the hub for more than 40 s
//!   (`HUB_TAKEOVER_MS`). The hub takes every till's commands into its
//!   durable outbox (`queued`), checks each capture signature, applies them
//!   to its replica with the domain reducer **in arrival order** (one lock:
//!   that serialises the tills, so a second void of a line is a no-op) and
//!   fans the changed orders out to the LAN.
//! - **draining**: the cloud answers again. The hub sends its outbox in
//!   arrival order, 50 at a time, with `via`; new commands keep queueing
//!   behind it. Only once it is empty (and the replica has caught up with the
//!   cloud's own copies) does authority go back to the cloud, which the tills
//!   hear as `authority: cloud` ("drained").
//!
//! The hub never numbers anything and never rejects a sale: the server
//! re-validates every command at replay. Commands keep their capture
//! signatures; the server dedupes by command id, so whatever a till also
//! sends itself (after the handback, or after the hub died) applies once.

use std::sync::atomic::Ordering;
use std::sync::Arc;
use std::time::Duration;

use serde::Serialize;
use serde_json::{json, Map, Value};

use super::reducer::MenuSync;
use super::replica::{self, HeldWrite, OutboxCommand};
use super::signer::now_ms;
use super::{cloud, HubCore, MAX_BATCH};
use crate::error::{CmdError, CmdResult};

/// `HubAuthority` in @ocopus/domain.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum Mode {
    Cloud,
    Hub,
    Draining,
}

impl Mode {
    pub fn as_str(self) -> &'static str {
        match self {
            Mode::Cloud => "cloud",
            Mode::Hub => "hub",
            Mode::Draining => "draining",
        }
    }
}

/// The hub's timings (the API's are the defaults; tests shorten them).
#[derive(Debug, Clone, Copy)]
pub struct Timing {
    /// Cloud unreachable this long → the hub is authority (`HUB_TAKEOVER_MS`).
    pub takeover: Duration,
    /// How often the hub checks the cloud.
    pub probe: Duration,
    /// Longest wait between drain attempts.
    pub drain_backoff_max: Duration,
}

impl Default for Timing {
    fn default() -> Self {
        Self {
            takeover: Duration::from_millis(40_000),
            probe: Duration::from_secs(5),
            drain_backoff_max: Duration::from_secs(30),
        }
    }
}

pub struct State {
    pub mode: Mode,
    /// Commands held for the cloud.
    pub queued: i64,
    /// When the mode last changed (Unix ms).
    pub since: i64,
}

impl HubCore {
    pub fn mode(&self) -> Mode {
        self.authority.lock().unwrap().mode
    }

    pub fn queued(&self) -> i64 {
        self.authority.lock().unwrap().queued
    }

    fn announce(&self) {
        let (mode, queued) = {
            let s = self.authority.lock().unwrap();
            (s.mode, s.queued)
        };
        self.broadcast(
            json!({ "type": "authority", "authority": mode.as_str(), "queued": queued })
                .to_string(),
        );
    }

    fn set_mode(&self, next: Mode) {
        let changed = {
            let mut s = self.authority.lock().unwrap();
            if s.mode == next {
                false
            } else {
                s.mode = next;
                s.since = now_ms();
                true
            }
        };
        if changed {
            self.announce();
            if next == Mode::Draining {
                self.drain_kick.notify_one();
            }
        }
    }

    /// Re-evaluate who is authority from what the cloud last did.
    pub fn tick(&self) -> Mode {
        let now = now_ms();
        let down = self.cloud.reach().down_since();
        let takeover = self.timing.takeover.as_millis() as i64;
        let next = match self.mode() {
            Mode::Cloud => {
                if down.is_some_and(|t| now - t >= takeover) {
                    Mode::Hub
                } else {
                    Mode::Cloud
                }
            }
            Mode::Hub => {
                if down.is_none() {
                    Mode::Draining
                } else {
                    Mode::Hub
                }
            }
            Mode::Draining => {
                if down.is_some() {
                    Mode::Hub
                } else {
                    Mode::Draining
                }
            }
        };
        self.set_mode(next);
        next
    }

    fn add_queued(&self, delta: i64) {
        {
            let mut s = self.authority.lock().unwrap();
            s.queued = (s.queued + delta).max(0);
        }
        self.announce();
    }
}

/// Why a batch can't be held (the till then keeps its commands and retries).
pub enum Refused {
    Invalid(&'static str),
    Store,
}

/// One command of a till's batch, as the handler parsed it.
pub struct Incoming<'a> {
    pub id: &'a str,
    pub device_id: &'a str,
    pub seq: i64,
    pub raw: &'a str,
}

fn sig_of(raw: &str) -> Option<String> {
    serde_json::from_str::<Value>(raw)
        .ok()
        .and_then(|v| v["sig"].as_str().map(str::to_owned))
}

/// Take a till's batch while the hub is authority: every command checked
/// first (envelope, the caller's capture signature), then each applied and
/// stored in arrival order under the authority lock. Returns the held answer.
pub async fn hold_batch(
    core: &Arc<HubCore>,
    caller: &str,
    batch: &[Incoming<'_>],
) -> Result<Value, Refused> {
    // Check everything before anything is stored.
    for c in batch {
        match core.reducer.check(c.raw) {
            Ok(None) => {}
            _ => return Err(Refused::Invalid("A command is malformed.")),
        }
        let Ok(input) = core.reducer.signing_input(c.raw) else {
            return Err(Refused::Invalid("A command is malformed."));
        };
        let Some(sig) = sig_of(c.raw) else {
            return Err(Refused::Invalid("A command isn't signed."));
        };
        let ok = core
            .trust
            .read()
            .unwrap()
            .verify_payload(caller, input.as_bytes(), &sig);
        if !ok {
            return Err(Refused::Invalid("A command's signature doesn't verify."));
        }
    }

    let _serial = core.apply_lock.lock().await;
    let business = core.business_id.clone();
    let mut results = Vec::with_capacity(batch.len());
    let mut added = 0i64;
    for c in batch {
        let existing = core
            .with_store(|s| replica::outbox_get(s, &business, c.id))
            .map_err(|_| Refused::Store)?;
        let fresh = match existing.as_ref().map(|(st, _)| st.as_str()) {
            // Already held, or the cloud already has it (relayed online):
            // nothing to apply again.
            Some("queued") | Some("forwarded") => false,
            // Released online (the cloud didn't answer then), in flight when
            // the hub stopped, or new: hold it now.
            _ => true,
        };
        if fresh {
            let changed = apply_one(core, c).map_err(|_| Refused::Store)?;
            let write = HeldWrite {
                command: OutboxCommand {
                    id: c.id,
                    device_id: c.device_id,
                    seq: c.seq,
                    canonical: c.raw.as_bytes(),
                },
                existed: existing.is_some(),
                orders: changed
                    .iter()
                    .map(|ch| (ch.id.clone(), ch.data.clone(), ch.prev))
                    .collect(),
            };
            let seq = core
                .with_store(|s| replica::hold(s, &business, &write, now_ms()))
                .map_err(|_| Refused::Store)?;
            added += 1;
            if !changed.is_empty() {
                core.hub_seq.store(seq, Ordering::SeqCst);
                for ch in &changed {
                    let event = if ch.created {
                        "order:created"
                    } else {
                        "order:updated"
                    };
                    core.broadcast(
                        json!({ "type": "hub", "event": event, "data": ch.data }).to_string(),
                    );
                }
                core.broadcast(json!({ "type": "replica", "hubSeq": seq }).to_string());
            }
        }
        results.push(json!({ "id": c.id, "outcome": "held" }));
    }
    if added > 0 {
        core.add_queued(added);
    }
    Ok(json!({
        "hub": {
            "authority": core.mode().as_str(),
            "hubDeviceId": core.signer.device_id(),
            "queued": core.queued(),
        },
        "results": results,
    }))
}

/// An order one command changed.
struct Changed {
    id: String,
    data: Value,
    /// The version of the copy it replaced (None: new on the hub).
    prev: Option<i64>,
    created: bool,
}

/// Apply one command to the replica orders it involves.
fn apply_one(core: &HubCore, c: &Incoming<'_>) -> CmdResult<Vec<Changed>> {
    let business = &core.business_id;
    let mut orders = Map::new();
    let mut versions = std::collections::HashMap::new();
    for id in core.reducer.involved(c.raw)? {
        if let Some(row) = core.with_store(|s| replica::replica_get(s, business, "order", &id))? {
            versions.insert(id.clone(), row.version);
            if row.op == "upsert" {
                if let Some(data) = row.data {
                    orders.insert(id, data);
                }
            }
        }
    }
    let applied = core.reducer.apply(&orders, c.raw)?;
    Ok(applied
        .orders
        .into_iter()
        .map(|(id, data)| Changed {
            prev: versions.get(&id).copied(),
            created: applied.created.contains(&id),
            id,
            data,
        })
        .collect())
}

/// The next outlet call label (`H12`) for `day`, only while the hub is authority.
pub async fn next_label(core: &HubCore, day: &str) -> CmdResult<String> {
    if core.mode() == Mode::Cloud {
        return Err(CmdError::new(
            "HUB_NOT_AUTHORITY",
            "The cloud is reachable: tills use their own labels.",
        ));
    }
    let valid = day.len() == 10
        && day.bytes().enumerate().all(|(i, b)| {
            if i == 4 || i == 7 {
                b == b'-'
            } else {
                b.is_ascii_digit()
            }
        });
    if !valid {
        return Err(CmdError::invalid("Send the business day as YYYY-MM-DD."));
    }
    let _serial = core.apply_lock.lock().await;
    let n = core.with_store(|s| replica::label_take(s, &core.business_id, day, now_ms()))?;
    if n > 9999 {
        return Err(CmdError::new(
            "HUB_LABELS_EXHAUSTED",
            "No call labels left today.",
        ));
    }
    Ok(format!("H{n}"))
}

const FINISHED: &[&str] = &["applied", "applied_with_flags", "replayed", "rejected"];

/// One drain round: up to 50 queued commands, oldest first. True when it
/// made progress (or the queue is empty), false to back off.
async fn drain_once(core: &Arc<HubCore>) -> CmdResult<bool> {
    let business = core.business_id.clone();
    let next =
        core.with_store(|s| replica::outbox_next(s, &business, "queued", MAX_BATCH as i64))?;
    if next.is_empty() {
        // Drained: let the cloud's own copies replace the hub's, then hand back.
        if super::catch_up(core).await.is_ok() {
            // Orders the hub made that the cloud never took (a create it
            // refused): every order the cloud has now carries its own copy,
            // whose version (epoch ms) is far above the hub's small ones.
            let seq = core.with_store(|s| replica::drop_unconfirmed_orders(s, &business, now_ms()));
            if let Ok(Some(seq)) = seq {
                core.hub_seq.store(seq, Ordering::SeqCst);
                core.broadcast(json!({ "type": "replica", "hubSeq": seq }).to_string());
            }
        }
        let still_empty = core
            .with_store(|s| replica::queued_count(s, &business))
            .unwrap_or(1)
            == 0;
        if still_empty && core.mode() == Mode::Draining {
            core.authority.lock().unwrap().queued = 0;
            core.set_mode(Mode::Cloud);
        }
        return Ok(true);
    }
    let raws: Vec<Box<serde_json::value::RawValue>> = next
        .iter()
        .filter_map(|c| {
            String::from_utf8(c.canonical.clone())
                .ok()
                .and_then(|t| serde_json::value::RawValue::from_string(t).ok())
        })
        .collect();
    let refs: Vec<&serde_json::value::RawValue> = raws.iter().map(AsRef::as_ref).collect();
    let envelope = cloud::via_envelope(&refs, core.signer.device_id());
    let (status, body) = core.cloud.post_sync(&business, envelope).await?;
    if status != 200 {
        return Ok(false);
    }
    let answer: Value = serde_json::from_slice(&body).unwrap_or(Value::Null);
    let mut done: Vec<String> = Vec::new();
    let mut codes: Vec<(String, String)> = Vec::new();
    if let Some(results) = answer["results"].as_array() {
        for r in results {
            let (Some(id), Some(outcome)) = (r["id"].as_str(), r["outcome"].as_str()) else {
                continue;
            };
            if !next.iter().any(|c| c.id == id) {
                continue;
            }
            if FINISHED.contains(&outcome) {
                let code = r["code"].as_str().unwrap_or(outcome).to_owned();
                done.push(id.to_owned());
                codes.push((id.to_owned(), code));
            }
        }
    }
    let now = now_ms();
    for (id, code) in &codes {
        let _ = core.with_store(|s| {
            replica::outbox_mark(s, &business, &[id.as_str()], "forwarded", Some(code), now)
        });
    }
    if !done.is_empty() {
        core.relayed.fetch_add(done.len() as u64, Ordering::SeqCst);
        core.add_queued(-(done.len() as i64));
    }
    Ok(!done.is_empty())
}

/// The drain loop: runs while the hub is draining.
pub async fn drain_loop(core: Arc<HubCore>) {
    let mut stop = core.shutdown.clone();
    let mut backoff = Duration::from_millis(500);
    loop {
        if core.mode() == Mode::Draining {
            let _guard = core.drain_lock.lock().await;
            match drain_once(&core).await {
                Ok(true) => {
                    backoff = Duration::from_millis(500);
                    continue;
                }
                Ok(false) | Err(_) => {
                    core.tick();
                    backoff = (backoff * 2).min(core.timing.drain_backoff_max);
                }
            }
        }
        tokio::select! {
            _ = core.drain_kick.notified() => {}
            _ = tokio::time::sleep(backoff) => {}
            _ = stop.changed() => return,
        }
    }
}

/// The probe loop: checks the cloud and re-evaluates authority.
pub async fn probe_loop(core: Arc<HubCore>) {
    let mut stop = core.shutdown.clone();
    loop {
        let _ = core.cloud.probe().await;
        core.tick();
        tokio::select! {
            _ = tokio::time::sleep(core.timing.probe) => {}
            _ = stop.changed() => return,
        }
    }
}

/// Keep the reducer's menu and pricing kit fresh while the cloud answers
/// (and load the saved copies at start, for a hub restarted offline).
///
/// RX-18 (CAT-10b): with a menu held, the hub asks only for what changed
/// since its revision (`GET …/menu/changes?since=`) and the runtime folds it
/// in (`syncMenu`, the decision client-core makes too): nothing changed
/// writes nothing; a delta stores the new copy; a `full` answer, a gap,
/// another projection (a wire-level update, foundations Q10), an unknown
/// shape or a failed call refetches the whole menu as before.
///
/// The kit is compared with the one the runtime **prices with**
/// (`MenuState.kit`), never with the saved copy, and applied first
/// (`setKit`, no menu re-parse), so a refresh that fails after a kit change
/// can't leave the hub pricing with the old kit. A kit the cloud didn't give
/// (error or empty answer) keeps the applied one.
pub async fn refresh_context(core: &HubCore) -> CmdResult<()> {
    let business = &core.business_id;
    let now = now_ms();
    let (held, applied_kit) = {
        let m = core.menu.lock().unwrap();
        (m.revision, m.kit.clone())
    };
    let kit_raw = match core.cloud.pricing_kit(business).await {
        Ok(k) if !k.is_empty() => k,
        _ => applied_kit.clone(),
    };
    if held.is_some() && kit_raw != applied_kit {
        if core.reducer.set_kit(&kit_raw)? < 0 {
            return Err(CmdError::new(
                "HUB_REDUCER_FAILED",
                "The hub couldn't apply the pricing kit.",
            ));
        }
        apply_kit(core, &kit_raw, now)?;
    }
    let mut reason = "none".to_owned();
    if let Some(since) = held {
        match core.cloud.menu_changes(business, since).await {
            Ok(delta) => match core.reducer.sync_menu(&delta)? {
                MenuSync::Unchanged => {
                    record_menu(core, since, "unchanged", now);
                    return Ok(());
                }
                MenuSync::Applied(menu) => {
                    let revision = delta_revision(&delta).unwrap_or(since);
                    core.with_store(|s| {
                        replica::state_put(s, business, "menu", menu.as_bytes(), now)
                    })?;
                    record_menu(core, revision, "delta", now);
                    return Ok(());
                }
                MenuSync::Resync(r) => reason = r,
            },
            Err(_) => reason = "error".to_owned(),
        }
    }
    let menu_raw = core.cloud.menu(business).await?;
    let menu = core.reducer.project_menu(&menu_raw)?;
    core.with_store(|s| replica::state_put(s, business, "menu", menu.as_bytes(), now))?;
    let revision = core.reducer.set_context(&menu, &kit_raw)?;
    if revision >= 0 {
        apply_kit(core, &kit_raw, now)?;
    }
    let how = if held.is_some() {
        format!("resync:{reason}")
    } else {
        "full".to_owned()
    };
    record_menu(core, revision, &how, now);
    Ok(())
}

/// The kit the runtime now prices with: remembered, and saved for a restart.
fn apply_kit(core: &HubCore, kit: &str, now: i64) -> CmdResult<()> {
    let changed = {
        let mut m = core.menu.lock().unwrap();
        let changed = m.kit != kit;
        m.kit = kit.to_owned();
        changed
    };
    if changed && !kit.is_empty() {
        core.with_store(|s| replica::state_put(s, &core.business_id, "pricing", kit.as_bytes(), now))?;
    }
    Ok(())
}

/// The `revision` a menu-changes answer moves to (small JSON).
fn delta_revision(delta: &str) -> Option<i64> {
    serde_json::from_str::<Value>(delta).ok()?.get("revision")?.as_i64()
}

fn record_menu(core: &HubCore, revision: i64, how: &str, now: i64) {
    let mut m = core.menu.lock().unwrap();
    m.revision = (revision >= 0).then_some(revision);
    match how {
        "delta" => m.deltas += 1,
        "unchanged" => m.unchanged += 1,
        "full" => m.full += 1,
        _ => {
            m.full += 1;
            m.resyncs += 1;
        }
    }
    m.last = Some(how.to_owned());
    m.at = Some(now);
}

/// The saved menu and kit into the reducer (start, before any cloud call).
pub fn load_saved_context(core: &HubCore) {
    let business = &core.business_id;
    let menu = core
        .with_store(|s| replica::state_get(s, business, "menu"))
        .ok()
        .flatten()
        .and_then(|b| String::from_utf8(b).ok())
        .unwrap_or_default();
    let kit = core
        .with_store(|s| replica::state_get(s, business, "pricing"))
        .ok()
        .flatten()
        .and_then(|b| String::from_utf8(b).ok())
        .unwrap_or_default();
    if !menu.is_empty() {
        if let Ok(revision) = core.reducer.set_context(&menu, &kit) {
            // RX-18: the first refresh asks for the changes since this copy,
            // and compares the cloud's kit with the one applied here.
            let mut m = core.menu.lock().unwrap();
            m.revision = (revision >= 0).then_some(revision);
            m.kit = kit;
        }
    }
}
