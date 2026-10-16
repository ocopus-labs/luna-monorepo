//! The hub's outlet replica, its durable outbox and the hub link, all in the
//! device's SQLCipher store through the named statements in client-core's
//! `local-store/statements.json` (v3: `hub.*`). No SQL lives here.
//!
//! - **Replica** (`hub_replica`, `hub_meta`): every change-feed row of the
//!   business (orders, tables and stock with their projected state; menu,
//!   floor, settings and members as versions), the newest per entity, each
//!   stamped with a hub-local, ever-increasing `hub_seq`, so LAN clients
//!   catch up with `GET /hub/v1/changes?since=<hubSeq>`.
//! - **Outbox** (`hub_outbox`): every relayed command, durably, before it is
//!   forwarded. Online (LAN-01) it is `forwarding` → `forwarded` (the cloud
//!   answered) or `released` (the cloud didn't; the till keeps its own copy).
//!   LAN-02 adds `queued` for the hub's authority mode and drains it.
//! - **Link** (`hub_link`): the cached trust list (`devices/keys`), the last
//!   hub address a till reached and the address a person typed.

use base64::engine::general_purpose::STANDARD;
use base64::Engine;
use serde::Serialize;
use serde_json::{json, Value};

use super::cloud::ChangesPage;
use crate::error::{CmdError, CmdResult};
use crate::store::{Step, Store};

/// The store as the hub uses it (the app's `Store`; tests use a temp one).
pub trait HubStore: Send + Sync + 'static {
    fn run(&self, id: &str, params: &[Value]) -> CmdResult<Vec<Vec<Value>>>;
    fn batch(&self, steps: &[Step]) -> CmdResult<()>;
}

impl HubStore for Store {
    fn run(&self, id: &str, params: &[Value]) -> CmdResult<Vec<Vec<Value>>> {
        Store::run(self, id, params)
    }
    fn batch(&self, steps: &[Step]) -> CmdResult<()> {
        Store::batch(self, steps)
    }
}

fn step(id: &str, params: Vec<Value>) -> Step {
    Step {
        id: id.to_owned(),
        params,
    }
}

fn blob(bytes: &[u8]) -> Value {
    Value::String(STANDARD.encode(bytes))
}

fn unblob(v: &Value) -> Option<Vec<u8>> {
    v.as_str().and_then(|s| STANDARD.decode(s).ok())
}

fn int(v: &Value) -> i64 {
    v.as_i64().unwrap_or(0)
}

fn text(v: &Value) -> Option<String> {
    v.as_str().map(str::to_owned)
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Meta {
    pub cursor: Option<String>,
    pub hub_seq: i64,
    pub warmed_at: Option<i64>,
}

/// One replica row as LAN clients receive it.
#[derive(Debug, Clone, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct ReplicaRow {
    pub entity: String,
    pub entity_id: String,
    pub op: String,
    pub version: i64,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub data: Option<Value>,
    pub hub_seq: i64,
}

pub fn meta(store: &dyn HubStore, business_id: &str) -> CmdResult<Option<Meta>> {
    let rows = store.run("hub.meta_get", &[json!(business_id)])?;
    Ok(rows.first().map(|r| Meta {
        cursor: text(&r[0]),
        hub_seq: int(&r[1]),
        warmed_at: r[2].as_i64(),
    }))
}

/// Apply one change-feed page in one transaction (rows + cursor + seq), so a
/// crash never leaves the cursor ahead of the rows. Returns the new hub seq.
pub fn apply_changes(
    store: &dyn HubStore,
    business_id: &str,
    page: &ChangesPage,
    now: i64,
) -> CmdResult<i64> {
    let mut seq = meta(store, business_id)?.map(|m| m.hub_seq).unwrap_or(0);
    let mut steps = Vec::with_capacity(page.changes.len() + 1);
    for change in &page.changes {
        seq += 1;
        let data = match &change.data {
            Some(d) if change.op == "upsert" => {
                blob(&serde_json::to_vec(d).map_err(|_| CmdError::invalid("bad change data"))?)
            }
            _ => Value::Null,
        };
        steps.push(step(
            "hub.replica_put",
            vec![
                json!(business_id),
                json!(change.entity),
                json!(change.entity_id),
                json!(change.op),
                json!(change.version),
                data,
                json!(seq),
                json!(now),
            ],
        ));
    }
    steps.push(step(
        "hub.meta_put",
        vec![
            json!(business_id),
            json!(page.cursor),
            json!(seq),
            json!(now),
        ],
    ));
    store.batch(&steps)?;
    Ok(seq)
}

/// Forget the replica (a 410: the feed can't say what changed).
pub fn clear(store: &dyn HubStore, business_id: &str) -> CmdResult<()> {
    store.batch(&[
        step("hub.replica_clear", vec![json!(business_id)]),
        step("hub.meta_reset", vec![json!(business_id)]),
    ])
}

fn row_of(r: &[Value], with_op: bool) -> ReplicaRow {
    let (op, rest) = if with_op {
        (text(&r[2]).unwrap_or_default(), &r[3..])
    } else {
        ("upsert".to_owned(), &r[2..])
    };
    ReplicaRow {
        entity: text(&r[0]).unwrap_or_default(),
        entity_id: text(&r[1]).unwrap_or_default(),
        op,
        version: int(&rest[0]),
        data: unblob(&rest[1]).and_then(|b| serde_json::from_slice(&b).ok()),
        hub_seq: int(&rest[2]),
    }
}

/// Every live row (deletes left out), in hub-seq order.
pub fn state(store: &dyn HubStore, business_id: &str) -> CmdResult<Vec<ReplicaRow>> {
    Ok(store
        .run("hub.replica_state", &[json!(business_id)])?
        .iter()
        .map(|r| row_of(r, false))
        .collect())
}

/// Rows (deletes included) changed after `since`, at most `limit`.
pub fn since(
    store: &dyn HubStore,
    business_id: &str,
    since: i64,
    limit: i64,
) -> CmdResult<Vec<ReplicaRow>> {
    Ok(store
        .run(
            "hub.replica_since",
            &[json!(business_id), json!(since), json!(limit)],
        )?
        .iter()
        .map(|r| row_of(r, true))
        .collect())
}

// ── Outbox ──────────────────────────────────────────────────────────────

/// A relayed command as stored.
pub struct OutboxCommand<'a> {
    pub id: &'a str,
    pub device_id: &'a str,
    pub seq: i64,
    pub canonical: &'a [u8],
}

/// Record commands as `forwarding` before they go to the cloud (a command
/// already there keeps its row: the server dedupes by id anyway).
pub fn outbox_record(
    store: &dyn HubStore,
    business_id: &str,
    commands: &[OutboxCommand<'_>],
    now: i64,
) -> CmdResult<()> {
    let steps: Vec<Step> = commands
        .iter()
        .map(|c| {
            step(
                "hub.outbox_put",
                vec![
                    json!(c.id),
                    json!(business_id),
                    json!(c.device_id),
                    json!(c.seq),
                    json!("forwarding"),
                    blob(c.canonical),
                    json!(now),
                    json!(now),
                ],
            )
        })
        .collect();
    store.batch(&steps)
}

pub fn outbox_mark(
    store: &dyn HubStore,
    business_id: &str,
    ids: &[&str],
    status: &str,
    code: Option<&str>,
    now: i64,
) -> CmdResult<()> {
    let steps: Vec<Step> = ids
        .iter()
        .map(|id| {
            step(
                "hub.outbox_mark",
                vec![
                    json!(id),
                    json!(business_id),
                    json!(status),
                    code.map_or(Value::Null, |c| json!(c)),
                    json!(now),
                ],
            )
        })
        .collect();
    store.batch(&steps)
}

/// `(status, count)` per status (LAN-02's drain and the tests).
#[cfg_attr(not(test), allow(dead_code))]
pub fn outbox_counts(store: &dyn HubStore, business_id: &str) -> CmdResult<Vec<(String, i64)>> {
    Ok(store
        .run("hub.outbox_counts", &[json!(business_id)])?
        .iter()
        .map(|r| (text(&r[0]).unwrap_or_default(), int(&r[1])))
        .collect())
}

/// Forget forwarded and released commands older than `before` (Unix ms):
/// the hub keeps nothing pending online, and command bytes are sales data.
pub fn outbox_purge(store: &dyn HubStore, before: i64) -> CmdResult<()> {
    store.run("hub.outbox_purge", &[json!(before)]).map(|_| ())
}

/// A command the hub stored.
#[cfg_attr(not(test), allow(dead_code))]
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct StoredCommand {
    pub id: String,
    pub device_id: String,
    pub seq: i64,
    pub canonical: Vec<u8>,
}

/// Stored commands in one status, oldest first (LAN-02 drains `queued`).
#[cfg_attr(not(test), allow(dead_code))]
pub fn outbox_next(
    store: &dyn HubStore,
    business_id: &str,
    status: &str,
    limit: i64,
) -> CmdResult<Vec<StoredCommand>> {
    Ok(store
        .run(
            "hub.outbox_next",
            &[json!(business_id), json!(status), json!(limit)],
        )?
        .iter()
        .map(|r| StoredCommand {
            id: text(&r[0]).unwrap_or_default(),
            device_id: text(&r[1]).unwrap_or_default(),
            seq: int(&r[2]),
            canonical: unblob(&r[3]).unwrap_or_default(),
        })
        .collect())
}

// ── Authority (LAN-02) ──────────────────────────────────────────────────

/// One replica row (`hub.replica_get`).
pub fn replica_get(
    store: &dyn HubStore,
    business_id: &str,
    entity: &str,
    entity_id: &str,
) -> CmdResult<Option<ReplicaRow>> {
    let rows = store.run(
        "hub.replica_get",
        &[json!(business_id), json!(entity), json!(entity_id)],
    )?;
    Ok(rows.first().map(|r| ReplicaRow {
        entity: entity.to_owned(),
        entity_id: entity_id.to_owned(),
        op: text(&r[0]).unwrap_or_default(),
        version: int(&r[1]),
        data: unblob(&r[2]).and_then(|b| serde_json::from_slice(&b).ok()),
        hub_seq: int(&r[3]),
    }))
}

/// A command the hub already has: `(status, last code)`.
pub fn outbox_get(
    store: &dyn HubStore,
    business_id: &str,
    command_id: &str,
) -> CmdResult<Option<(String, Option<String>)>> {
    let rows = store.run("hub.outbox_get", &[json!(command_id), json!(business_id)])?;
    Ok(rows
        .first()
        .map(|r| (text(&r[0]).unwrap_or_default(), text(&r[2]))))
}

/// How many commands the hub holds for the cloud (`queued`).
pub fn queued_count(store: &dyn HubStore, business_id: &str) -> CmdResult<i64> {
    Ok(outbox_counts(store, business_id)?
        .into_iter()
        .filter(|(s, _)| s == "queued")
        .map(|(_, n)| n)
        .sum())
}

/// A value the hub keeps for a business (`hub_state`: the menu, the kit).
pub fn state_get(store: &dyn HubStore, business_id: &str, key: &str) -> CmdResult<Option<Vec<u8>>> {
    let rows = store.run("hub.state_get", &[json!(business_id), json!(key)])?;
    Ok(rows.first().and_then(|r| unblob(&r[0])))
}

pub fn state_put(
    store: &dyn HubStore,
    business_id: &str,
    key: &str,
    value: &[u8],
    now: i64,
) -> CmdResult<()> {
    store
        .run(
            "hub.state_put",
            &[json!(business_id), json!(key), blob(value), json!(now)],
        )
        .map(|_| ())
}

/// The next outlet call label number for `day` (the caller serialises).
pub fn label_take(store: &dyn HubStore, business_id: &str, day: &str, now: i64) -> CmdResult<i64> {
    let last = store
        .run("hub.label_get", &[json!(business_id), json!(day)])?
        .first()
        .map_or(0, |r| int(&r[0]));
    let next = last + 1;
    store.run(
        "hub.label_put",
        &[json!(business_id), json!(day), json!(next), json!(now)],
    )?;
    Ok(next)
}

/// Forget this business's label counters not touched since `before` (old days).
pub fn label_purge(store: &dyn HubStore, business_id: &str, before: i64) -> CmdResult<()> {
    store
        .run("hub.label_purge", &[json!(business_id), json!(before)])
        .map(|_| ())
}

/// What one held command writes, in one transaction: the command (queued,
/// or a `released`/`forwarding` row taken back), the orders it changed (each
/// version one past the copy it replaced, so the cloud's own copies, whose
/// versions are epoch milliseconds, win once it drains), and the hub seq.
pub struct HeldWrite<'a> {
    pub command: OutboxCommand<'a>,
    /// The command already had a row (`released` online, or in flight).
    pub existed: bool,
    /// `(order id, data, previous version)` per changed order.
    pub orders: Vec<(String, Value, Option<i64>)>,
}

/// Write a held command and its orders; returns the new hub seq.
pub fn hold(
    store: &dyn HubStore,
    business_id: &str,
    w: &HeldWrite<'_>,
    now: i64,
) -> CmdResult<i64> {
    let meta = meta(store, business_id)?;
    let mut seq = meta.as_ref().map_or(0, |m| m.hub_seq);
    let mut steps = Vec::with_capacity(w.orders.len() + 2);
    if w.existed {
        steps.push(step(
            "hub.outbox_mark",
            vec![
                json!(w.command.id),
                json!(business_id),
                json!("queued"),
                Value::Null,
                json!(now),
            ],
        ));
    } else {
        steps.push(step(
            "hub.outbox_put",
            vec![
                json!(w.command.id),
                json!(business_id),
                json!(w.command.device_id),
                json!(w.command.seq),
                json!("queued"),
                blob(w.command.canonical),
                json!(now),
                json!(now),
            ],
        ));
    }
    for (id, data, prev) in &w.orders {
        seq += 1;
        let bytes = serde_json::to_vec(data).map_err(|_| CmdError::invalid("bad order data"))?;
        steps.push(step(
            "hub.replica_put",
            vec![
                json!(business_id),
                json!("order"),
                json!(id),
                json!("upsert"),
                json!(prev.map_or(1, |v| v + 1)),
                blob(&bytes),
                json!(seq),
                json!(now),
            ],
        ));
    }
    if !w.orders.is_empty() {
        steps.push(step(
            "hub.meta_put",
            vec![
                json!(business_id),
                meta.as_ref()
                    .and_then(|m| m.cursor.clone())
                    .map_or(Value::Null, |c| json!(c)),
                json!(seq),
                meta.as_ref()
                    .and_then(|m| m.warmed_at)
                    .map_or(json!(now), |w| json!(w)),
            ],
        ));
    }
    store.batch(&steps)?;
    Ok(seq)
}

/// Versions below this were written by the hub (1, 2, …); the cloud's are
/// epoch milliseconds.
const HUB_VERSION_CEILING: i64 = 1_000_000_000_000;

/// After a drain and a catch-up: mark deleted every order row still carrying
/// a hub-made version (the cloud never took its create), so LAN clients drop
/// it. Returns the new hub seq when anything changed.
pub fn drop_unconfirmed_orders(
    store: &dyn HubStore,
    business_id: &str,
    now: i64,
) -> CmdResult<Option<i64>> {
    let stale: Vec<ReplicaRow> = state(store, business_id)?
        .into_iter()
        .filter(|r| r.entity == "order" && r.version < HUB_VERSION_CEILING)
        .collect();
    if stale.is_empty() {
        return Ok(None);
    }
    let meta = meta(store, business_id)?;
    let mut seq = meta.as_ref().map_or(0, |m| m.hub_seq);
    let mut steps = Vec::with_capacity(stale.len() + 1);
    for r in &stale {
        seq += 1;
        steps.push(step(
            "hub.replica_put",
            vec![
                json!(business_id),
                json!("order"),
                json!(r.entity_id),
                json!("delete"),
                json!(r.version + 1),
                Value::Null,
                json!(seq),
                json!(now),
            ],
        ));
    }
    steps.push(step(
        "hub.meta_put",
        vec![
            json!(business_id),
            meta.as_ref()
                .and_then(|m| m.cursor.clone())
                .map_or(Value::Null, |c| json!(c)),
            json!(seq),
            meta.as_ref()
                .and_then(|m| m.warmed_at)
                .map_or(json!(now), |w| json!(w)),
        ],
    ));
    store.batch(&steps)?;
    Ok(Some(seq))
}

// ── Link (trust cache, addresses) ───────────────────────────────────────

#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct Link {
    pub trust: Option<Vec<u8>>,
    pub trust_at: Option<i64>,
    pub last_address: Option<String>,
    pub typed_address: Option<String>,
}

pub fn link(store: &dyn HubStore, business_id: &str) -> CmdResult<Link> {
    let rows = store.run("hub.link_get", &[json!(business_id)])?;
    Ok(rows
        .first()
        .map(|r| Link {
            trust: unblob(&r[0]),
            trust_at: r[1].as_i64(),
            last_address: text(&r[2]),
            typed_address: text(&r[3]),
        })
        .unwrap_or_default())
}

pub fn link_put_trust(
    store: &dyn HubStore,
    business_id: &str,
    trust: &[u8],
    now: i64,
) -> CmdResult<()> {
    store
        .run(
            "hub.link_put_trust",
            &[json!(business_id), blob(trust), json!(now), json!(now)],
        )
        .map(|_| ())
}

pub fn link_put_last(
    store: &dyn HubStore,
    business_id: &str,
    address: &str,
    now: i64,
) -> CmdResult<()> {
    store
        .run(
            "hub.link_put_last",
            &[json!(business_id), json!(address), json!(now)],
        )
        .map(|_| ())
}

pub fn link_put_typed(
    store: &dyn HubStore,
    business_id: &str,
    address: Option<&str>,
    now: i64,
) -> CmdResult<()> {
    store
        .run(
            "hub.link_put_typed",
            &[
                json!(business_id),
                address.map_or(Value::Null, |a| json!(a)),
                json!(now),
            ],
        )
        .map(|_| ())
}

#[cfg(test)]
pub mod tests {
    use super::*;
    use crate::hub::cloud::ChangeEntry;
    use crate::secrets::MemoryStore;
    use std::path::PathBuf;

    pub fn temp_store(name: &str) -> (Store, PathBuf) {
        let dir =
            std::env::temp_dir().join(format!("ocopus-hub-test-{}-{}", name, std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        let path = dir.join("local.db");
        (
            Store::new(Some(path), Box::new(MemoryStore::default())),
            dir,
        )
    }

    fn page(cursor: &str, changes: Vec<(&str, &str, &str, i64, Option<Value>)>) -> ChangesPage {
        ChangesPage {
            cursor: cursor.into(),
            more: false,
            changes: changes
                .into_iter()
                .map(|(entity, id, op, version, data)| ChangeEntry {
                    entity: entity.into(),
                    entity_id: id.into(),
                    op: op.into(),
                    version,
                    data,
                })
                .collect(),
        }
    }

    #[test]
    fn the_replica_catches_up_and_serves_state_and_changes() {
        let (store, dir) = temp_store("replica");
        assert_eq!(meta(&store, "b1").unwrap(), None);
        let seq = apply_changes(
            &store,
            "b1",
            &page(
                "c1",
                vec![
                    (
                        "order",
                        "o1",
                        "upsert",
                        10,
                        Some(json!({"id":"o1","status":"pending"})),
                    ),
                    ("table", "t1", "upsert", 5, Some(json!({"id":"t1"}))),
                    ("menu", "m", "upsert", 3, None),
                ],
            ),
            100,
        )
        .unwrap();
        assert_eq!(seq, 3);
        let m = meta(&store, "b1").unwrap().unwrap();
        assert_eq!(m.cursor.as_deref(), Some("c1"));
        assert_eq!(m.hub_seq, 3);
        assert_eq!(state(&store, "b1").unwrap().len(), 3);

        // The order moves on, then an older copy arrives late: kept newest.
        apply_changes(
            &store,
            "b1",
            &page(
                "c2",
                vec![(
                    "order",
                    "o1",
                    "upsert",
                    12,
                    Some(json!({"id":"o1","status":"ready"})),
                )],
            ),
            200,
        )
        .unwrap();
        apply_changes(
            &store,
            "b1",
            &page(
                "c3",
                vec![(
                    "order",
                    "o1",
                    "upsert",
                    11,
                    Some(json!({"id":"o1","status":"preparing"})),
                )],
            ),
            300,
        )
        .unwrap();
        let rows = since(&store, "b1", 3, 100).unwrap();
        assert_eq!(rows.len(), 1);
        assert_eq!(rows[0].data.as_ref().unwrap()["status"], "ready");
        assert_eq!(rows[0].version, 12);

        // A delete stays in the changes (so clients drop it), not in the state.
        apply_changes(
            &store,
            "b1",
            &page("c4", vec![("table", "t1", "delete", 6, None)]),
            400,
        )
        .unwrap();
        assert!(state(&store, "b1")
            .unwrap()
            .iter()
            .all(|r| r.entity_id != "t1"));
        let tail = since(&store, "b1", 5, 100).unwrap();
        assert_eq!(tail.last().unwrap().op, "delete");

        // Another business's replica is separate.
        assert!(state(&store, "b2").unwrap().is_empty());

        clear(&store, "b1").unwrap();
        assert!(state(&store, "b1").unwrap().is_empty());
        let m = meta(&store, "b1").unwrap().unwrap();
        assert_eq!(m.cursor, None);
        // The hub seq never goes back (clients' `since` stays valid).
        assert!(m.hub_seq >= 6);
        store.close();
        let _ = std::fs::remove_dir_all(dir);
    }

    #[test]
    fn the_outbox_is_durable_and_never_duplicates() {
        let (store, dir) = temp_store("outbox");
        let c = |id: &'static str, seq| OutboxCommand {
            id,
            device_id: "till-1",
            seq,
            canonical: b"{\"x\":1}",
        };
        outbox_record(&store, "b1", &[c("c1", 1), c("c2", 2)], 10).unwrap();
        outbox_record(&store, "b1", &[c("c1", 1)], 11).unwrap();
        assert_eq!(
            outbox_counts(&store, "b1").unwrap(),
            vec![("forwarding".into(), 2)]
        );
        // It counts as unsent for a wipe while it is in flight.
        assert_eq!(store.unsynced().unwrap(), 2);
        outbox_mark(&store, "b1", &["c1"], "forwarded", None, 20).unwrap();
        outbox_mark(
            &store,
            "b1",
            &["c2"],
            "released",
            Some("HUB_CLOUD_UNREACHABLE"),
            20,
        )
        .unwrap();
        let mut counts = outbox_counts(&store, "b1").unwrap();
        counts.sort();
        assert_eq!(
            counts,
            vec![("forwarded".into(), 1), ("released".into(), 1)]
        );
        assert_eq!(store.unsynced().unwrap(), 0);
        let next = outbox_next(&store, "b1", "released", 10).unwrap();
        assert_eq!(next.len(), 1);
        assert_eq!(next[0].id, "c2");
        assert_eq!(next[0].canonical, b"{\"x\":1}");
        // The hourly sweep forgets settled records older than its cut-off.
        outbox_purge(&store, 21).unwrap();
        assert!(outbox_counts(&store, "b1").unwrap().is_empty());
        store.close();
        let _ = std::fs::remove_dir_all(dir);
    }

    #[test]
    fn the_link_keeps_trust_and_addresses() {
        let (store, dir) = temp_store("link");
        assert_eq!(link(&store, "b1").unwrap(), Link::default());
        link_put_trust(&store, "b1", b"{\"devices\":[]}", 5).unwrap();
        link_put_last(&store, "b1", "192.168.1.20:47800", 6).unwrap();
        link_put_typed(&store, "b1", Some("192.168.1.21"), 7).unwrap();
        let l = link(&store, "b1").unwrap();
        assert_eq!(l.trust.as_deref(), Some(&b"{\"devices\":[]}"[..]));
        assert_eq!(l.last_address.as_deref(), Some("192.168.1.20:47800"));
        assert_eq!(l.typed_address.as_deref(), Some("192.168.1.21"));
        link_put_typed(&store, "b1", None, 8).unwrap();
        let l = link(&store, "b1").unwrap();
        assert_eq!(l.typed_address, None);
        assert_eq!(l.last_address.as_deref(), Some("192.168.1.20:47800"));
        store.close();
        let _ = std::fs::remove_dir_all(dir);
    }
}
