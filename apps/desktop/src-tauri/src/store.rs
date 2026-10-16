//! `ocopus-store` (OFF-01 / READ-09, read-layer-brief §4.7, tauri-offline-brief
//! §3.4 and §3.11): the device's local store as one SQLCipher database in the
//! app's local data folder. The 256-bit database key is random, kept in
//! Windows Credential Manager (DPAPI, per Windows user) through the same
//! [`SecretStore`] as the session token, and never reaches the page.
//!
//! The page sends a statement id and typed parameters; the SQL lives here,
//! compiled in from client-core's `local-store/statements.json` (the
//! named-statement allow-list shared with the Android plugin). There is no
//! generic `execute`: an XSS can only run these statements against the read
//! cache, never arbitrary SQL. Values cross as JSON scalars: TEXT a string,
//! INT a number, BLOB base64.
//!
//! v2 of the allow-list (OFF-03b, offline-write-brief §3.9) adds the offline
//! outbox tables (`outbox`, `device_seq`, `orders_local`, `local_refs`) beside
//! the read cache; migrations are append-only, applied by `user_version`, so
//! an upgrade keeps the cached rows. The outbox is the one durable thing here:
//! the TS side writes a capture (command + seq bump + projection) in one
//! `batch`, i.e. one SQLite transaction. A key that no longer opens the file
//! (a different Windows user, a credential wiped by an admin) still drops the
//! file and starts fresh: the commands in it can't be read without that key
//! anyway, and the server shows the device's `seq` gap (§13.3).
//!
//! v3 (LAN-01, offline-write-brief §10) adds the hub's tables: the outlet
//! replica (`hub_replica`, `hub_meta`), the hub's durable outbox
//! (`hub_outbox`) and the hub link (`hub_link`: the cached trust list and the
//! hub addresses a till uses). Only the Rust hub code (`hub::replica`) uses
//! them; they are in the shared allow-list so the conformance suite covers
//! them like every other statement.

use std::collections::HashMap;
use std::path::PathBuf;
use std::sync::Mutex;

use base64::engine::general_purpose::STANDARD;
use base64::Engine;
use rusqlite::types::{Value as SqlValue, ValueRef};
use rusqlite::{params_from_iter, Connection, OpenFlags};
use serde::Deserialize;
use serde_json::Value;

use crate::error::{CmdError, CmdResult};
use crate::secrets::SecretStore;

/// The allow-list, shared with client-core and the Android plugin.
const STATEMENTS_JSON: &str =
    include_str!("../../../../packages/client-core/local-store/statements.json");

/// The Credential Manager entry holding the database key (hex).
pub const STORE_KEY: &str = "store-key";

#[derive(Clone, Copy, Debug, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum SqlType {
    Text,
    Int,
    Blob,
}

#[derive(Debug, Deserialize)]
pub struct Statement {
    pub sql: String,
    pub params: Vec<SqlType>,
    pub columns: Vec<SqlType>,
}

#[derive(Debug, Deserialize)]
pub struct Registry {
    /// The allow-list format version (checked by the tests).
    #[cfg_attr(not(test), allow(dead_code))]
    pub version: u32,
    pub migrations: Vec<String>,
    pub statements: HashMap<String, Statement>,
}

impl Registry {
    pub fn load() -> Registry {
        serde_json::from_str(STATEMENTS_JSON).expect("statements.json is valid")
    }
}

/// One step of a batch: an allow-listed id and its parameters.
#[derive(Debug, Deserialize)]
pub struct Step {
    pub id: String,
    #[serde(default)]
    pub params: Vec<Value>,
}

fn bad(message: &str) -> CmdError {
    CmdError::new("STORE_BAD_CALL", message)
}

fn failed(e: rusqlite::Error) -> CmdError {
    let full = matches!(
        e,
        rusqlite::Error::SqliteFailure(ref f, _) if f.code == rusqlite::ErrorCode::DiskFull
    );
    if full {
        CmdError::new("STORE_FULL", "The disk is full.")
    } else {
        CmdError::new("STORE_FAILED", "The local store failed.")
    }
}

fn bind(statement: &Statement, params: &[Value]) -> CmdResult<Vec<SqlValue>> {
    if params.len() != statement.params.len() {
        return Err(bad("Wrong number of parameters."));
    }
    params
        .iter()
        .zip(&statement.params)
        .enumerate()
        .map(|(i, (value, ty))| {
            if value.is_null() {
                return Ok(SqlValue::Null);
            }
            match ty {
                SqlType::Text => value
                    .as_str()
                    .map(|s| SqlValue::Text(s.to_owned()))
                    .ok_or_else(|| bad(&format!("Parameter {} must be text.", i + 1))),
                SqlType::Int => value
                    .as_i64()
                    .map(SqlValue::Integer)
                    .ok_or_else(|| bad(&format!("Parameter {} must be an integer.", i + 1))),
                SqlType::Blob => value
                    .as_str()
                    .and_then(|s| STANDARD.decode(s).ok())
                    .map(SqlValue::Blob)
                    .ok_or_else(|| bad(&format!("Parameter {} must be base64.", i + 1))),
            }
        })
        .collect()
}

fn wire(value: ValueRef<'_>, ty: SqlType) -> Value {
    match (value, ty) {
        (ValueRef::Null, _) => Value::Null,
        (ValueRef::Blob(b), _) => Value::String(STANDARD.encode(b)),
        (ValueRef::Integer(n), _) => Value::from(n),
        (ValueRef::Real(f), _) => Value::from(f),
        (ValueRef::Text(t), _) => Value::String(String::from_utf8_lossy(t).into_owned()),
    }
}

/// The store over one open connection. Pure SQL; keys and files are [`Store`]'s.
pub struct KvStore {
    registry: Registry,
    conn: Connection,
}

impl KvStore {
    pub fn new(conn: Connection) -> CmdResult<KvStore> {
        let mut kv = KvStore {
            registry: Registry::load(),
            conn,
        };
        kv.migrate()?;
        Ok(kv)
    }

    fn unsynced(&self) -> CmdResult<i64> {
        // The device's own unsent commands, plus (LAN-01) commands a hub
        // holds for its tills: in flight now, queued in authority (LAN-02).
        self.conn
            .query_row(
                "SELECT (SELECT count(*) FROM outbox WHERE status IN ('pending','stuck','needs_review','failed')) + (SELECT count(*) FROM hub_outbox WHERE status IN ('forwarding','queued'))",
                [],
                |r| r.get::<_, i64>(0),
            )
            .map_err(failed)
    }

    fn migrate(&mut self) -> CmdResult<()> {
        let have: usize = self
            .conn
            .pragma_query_value(None, "user_version", |r| r.get::<_, i64>(0))
            .map_err(failed)? as usize;
        if have >= self.registry.migrations.len() {
            return Ok(());
        }
        let tx = self.conn.transaction().map_err(failed)?;
        for m in &self.registry.migrations[have..] {
            tx.execute_batch(m).map_err(failed)?;
        }
        tx.pragma_update(None, "user_version", self.registry.migrations.len() as i64)
            .map_err(failed)?;
        tx.commit().map_err(failed)
    }

    fn statement(&self, id: &str) -> CmdResult<&Statement> {
        self.registry
            .statements
            .get(id)
            .ok_or_else(|| bad("Unknown statement."))
    }

    pub fn run(&self, id: &str, params: &[Value]) -> CmdResult<Vec<Vec<Value>>> {
        let statement = self.statement(id)?;
        let args = bind(statement, params)?;
        let mut st = self.conn.prepare_cached(&statement.sql).map_err(failed)?;
        if statement.columns.is_empty() {
            st.execute(params_from_iter(args.iter())).map_err(failed)?;
            return Ok(Vec::new());
        }
        let cols = &statement.columns;
        let rows = st
            .query_map(params_from_iter(args.iter()), |row| {
                (0..cols.len())
                    .map(|i| row.get_ref(i).map(|v| wire(v, cols[i])))
                    .collect::<Result<Vec<_>, _>>()
            })
            .map_err(failed)?;
        rows.collect::<Result<Vec<_>, _>>().map_err(failed)
    }

    /// Every step in one transaction: all or nothing. Reads can't be batched.
    pub fn batch(&mut self, steps: &[Step]) -> CmdResult<()> {
        let mut bound = Vec::with_capacity(steps.len());
        for step in steps {
            let statement = self.statement(&step.id)?;
            if !statement.columns.is_empty() {
                return Err(bad("Only writes can be batched."));
            }
            bound.push((statement.sql.clone(), bind(statement, &step.params)?));
        }
        let tx = self.conn.transaction().map_err(failed)?;
        for (sql, args) in &bound {
            tx.prepare_cached(sql)
                .and_then(|mut st| st.execute(params_from_iter(args.iter())))
                .map_err(failed)?;
        }
        tx.commit().map_err(failed)
    }
}

fn random_key() -> CmdResult<[u8; 32]> {
    let mut key = [0u8; 32];
    getrandom::fill(&mut key)
        .map_err(|_| CmdError::new("STORE_UNAVAILABLE", "No secure random source."))?;
    Ok(key)
}

fn hex(bytes: &[u8]) -> String {
    bytes.iter().map(|b| format!("{b:02x}")).collect()
}

fn unhex(s: &str) -> Option<Vec<u8>> {
    if s.len() != 64 || !s.bytes().all(|b| b.is_ascii_hexdigit()) {
        return None;
    }
    (0..s.len())
        .step_by(2)
        .map(|i| u8::from_str_radix(&s[i..i + 2], 16).ok())
        .collect()
}

/// Open a SQLCipher database with a raw key (`x'…'`: no passphrase KDF at
/// each open) and check the key actually opens it.
pub fn open_keyed(path: &std::path::Path, key: &[u8]) -> rusqlite::Result<Connection> {
    let conn = Connection::open_with_flags(
        path,
        OpenFlags::SQLITE_OPEN_READ_WRITE | OpenFlags::SQLITE_OPEN_CREATE,
    )?;
    conn.pragma_update(None, "key", format!("x'{}'", hex(key)))?;
    // Fails with "file is not a database" under the wrong key.
    conn.query_row("SELECT count(*) FROM sqlite_master", [], |r| {
        r.get::<_, i64>(0)
    })?;
    conn.pragma_update(None, "journal_mode", "WAL")?;
    Ok(conn)
}

fn remove_files(path: &std::path::Path) {
    for suffix in ["", "-wal", "-shm", "-journal"] {
        let mut p = path.as_os_str().to_owned();
        p.push(suffix);
        let _ = std::fs::remove_file(PathBuf::from(p));
    }
}

/// The app's store: the file, its key in the keystore, and the open connection.
pub struct Store {
    path: Option<PathBuf>,
    secrets: Box<dyn SecretStore>,
    kv: Mutex<Option<KvStore>>,
}

impl Store {
    pub fn new(path: Option<PathBuf>, secrets: Box<dyn SecretStore>) -> Store {
        Store {
            path,
            secrets,
            kv: Mutex::new(None),
        }
    }

    fn key(&self) -> CmdResult<(Vec<u8>, bool)> {
        if let Some(stored) = self.secrets.get(STORE_KEY)? {
            if let Some(key) = unhex(&stored) {
                return Ok((key, false));
            }
        }
        let key = random_key()?;
        self.secrets.set(STORE_KEY, &hex(&key))?;
        Ok((key.to_vec(), true))
    }

    /// Open (create, key, migrate) the database. Idempotent.
    pub fn open(&self) -> CmdResult<()> {
        let mut guard = self.kv.lock().unwrap();
        if guard.is_some() {
            return Ok(());
        }
        let path = self
            .path
            .clone()
            .ok_or_else(|| CmdError::new("STORE_UNAVAILABLE", "No app data folder."))?;
        if let Some(dir) = path.parent() {
            std::fs::create_dir_all(dir)
                .map_err(|_| CmdError::new("STORE_UNAVAILABLE", "No app data folder."))?;
        }
        let (key, fresh) = self.key()?;
        if fresh {
            // A new key can't read an old file.
            remove_files(&path);
        }
        let conn = match open_keyed(&path, &key) {
            Ok(c) => c,
            Err(_) => {
                // Another key's file, or a corrupt one: start fresh (A1).
                remove_files(&path);
                open_keyed(&path, &key).map_err(failed)?
            }
        };
        *guard = Some(KvStore::new(conn)?);
        Ok(())
    }

    fn with<T>(&self, f: impl FnOnce(&mut KvStore) -> CmdResult<T>) -> CmdResult<T> {
        self.open()?;
        let mut guard = self.kv.lock().unwrap();
        let kv = guard
            .as_mut()
            .ok_or_else(|| CmdError::new("STORE_UNAVAILABLE", "The local store isn't open."))?;
        f(kv)
    }

    pub fn run(&self, id: &str, params: &[Value]) -> CmdResult<Vec<Vec<Value>>> {
        self.with(|kv| kv.run(id, params))
    }

    pub fn batch(&self, steps: &[Step]) -> CmdResult<()> {
        self.with(|kv| kv.batch(steps))
    }

    pub fn close(&self) {
        *self.kv.lock().unwrap() = None;
    }

    /// Offline commands the server hasn't finished (pending, stuck, in
    /// review, failed): the sales a wipe would lose (offline-write-brief §13.3).
    pub fn unsynced(&self) -> CmdResult<i64> {
        self.with(|kv| kv.unsynced())
    }

    /// Delete the database file and its key (a remote wipe, a broken store).
    /// OFF-04 (§13.3): never silently while it holds unsent commands. The
    /// caller passes `discard_unsynced` only after a manager chose to lose
    /// them; otherwise this refuses with `STORE_UNSYNCED` and the count.
    pub fn wipe(&self, discard_unsynced: bool) -> CmdResult<()> {
        let unsynced = self.unsynced().unwrap_or(0);
        if unsynced > 0 && !discard_unsynced {
            return Err(CmdError::new(
                "STORE_UNSYNCED",
                format!("{unsynced} offline actions haven't been sent yet."),
            ));
        }
        self.close();
        if let Some(path) = &self.path {
            remove_files(path);
        }
        self.secrets.delete(STORE_KEY)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::secrets::MemoryStore;
    use serde_json::json;

    fn temp_db(name: &str) -> PathBuf {
        let dir =
            std::env::temp_dir().join(format!("ocopus-store-test-{}-{}", name, std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        dir.join("local.db")
    }

    fn put(store: &Store, ns: &str, key: &str, payload: &str) {
        store
            .run(
                "kv.put",
                &[
                    json!(ns),
                    json!(key),
                    json!(1),
                    json!("b1"),
                    json!(1000),
                    json!(61000),
                    json!("json"),
                    json!(payload.len()),
                    json!(STANDARD.encode(payload)),
                    Value::Null,
                ],
            )
            .unwrap();
    }

    #[test]
    fn round_trips_entries_and_reports_namespaces() {
        let path = temp_db("rt");
        let store = Store::new(Some(path.clone()), Box::new(MemoryStore::default()));
        put(&store, "u/a/b/1/@rc", "menu", "{\"items\":[\"Paneer\"]}");
        put(&store, "u/a/b/1/@rc", "tables", "{}");
        put(&store, "u/b/b/1/@rc", "menu", "x");
        let row = &store
            .run("kv.get", &[json!("u/a/b/1/@rc"), json!("menu")])
            .unwrap()[0];
        assert_eq!(row[0], json!(1));
        assert_eq!(row[1], json!("b1"));
        assert_eq!(row[3], json!(61000));
        assert_eq!(
            STANDARD.decode(row[6].as_str().unwrap()).unwrap(),
            b"{\"items\":[\"Paneer\"]}"
        );
        assert_eq!(row[7], Value::Null);
        assert_eq!(
            store.run("kv.keys", &[json!("u/a/b/1/@rc")]).unwrap(),
            vec![vec![json!("menu")], vec![json!("tables")]]
        );
        let ns = store.run("kv.namespaces", &[]).unwrap();
        assert_eq!(ns[0], vec![json!("u/a/b/1/@rc"), json!(2), json!(22)]);
        store
            .batch(&[Step {
                id: "kv.clear_ns".into(),
                params: vec![json!("u/a/b/1/@rc")],
            }])
            .unwrap();
        assert_eq!(store.run("kv.namespaces", &[]).unwrap().len(), 1);
        store
            .run("kv.del", &[json!("u/b/b/1/@rc"), json!("menu")])
            .unwrap();
        assert!(store.run("kv.namespaces", &[]).unwrap().is_empty());
        store.close();
        remove_files(&path);
    }

    #[test]
    fn wipe_refuses_while_commands_are_unsent_unless_told_to_discard() {
        let path = temp_db("wipe");
        let store = Store::new(Some(path.clone()), Box::new(MemoryStore::default()));
        put(&store, "u/a/b/1/@rc", "menu", "{}");
        assert_eq!(store.unsynced().unwrap(), 0);
        store
            .with(|kv| {
                kv.conn
                    .execute(
                        "INSERT INTO outbox (id, business_id, device_id, seq, kind, status, depends_on, canonical, hash, created_at, updated_at) VALUES ('c1','b','d',1,'order.create','pending','[]',x'7b7d','h',1,1)",
                        [],
                    )
                    .map(|_| ())
                    .map_err(failed)
            })
            .unwrap();
        assert_eq!(store.unsynced().unwrap(), 1);
        let err = store.wipe(false).unwrap_err();
        assert_eq!(err.code, "STORE_UNSYNCED");
        // Nothing was deleted: the command and the cache are still there.
        assert_eq!(store.unsynced().unwrap(), 1);
        assert_eq!(
            store.run("kv.keys", &[json!("u/a/b/1/@rc")]).unwrap().len(),
            1
        );
        // A manager's explicit choice: the file and its key go.
        store.wipe(true).unwrap();
        assert!(!path.exists());
        assert_eq!(store.unsynced().unwrap(), 0);
        store.close();
        remove_files(&path);
    }

    #[test]
    fn refuses_anything_off_the_allow_list() {
        let path = temp_db("deny");
        let store = Store::new(Some(path.clone()), Box::new(MemoryStore::default()));
        let code = |r: CmdResult<Vec<Vec<Value>>>| r.unwrap_err().code;
        assert_eq!(code(store.run("DROP TABLE kv", &[])), "STORE_BAD_CALL");
        assert_eq!(code(store.run("kv.get", &[json!("ns")])), "STORE_BAD_CALL");
        assert_eq!(
            code(store.run("kv.get", &[json!("ns"), json!(5)])),
            "STORE_BAD_CALL"
        );
        assert_eq!(
            code(store.run(
                "kv.put",
                &[
                    json!("ns"),
                    json!("k"),
                    json!(1.5),
                    json!("b"),
                    json!(1),
                    json!(2),
                    json!("json"),
                    json!(1),
                    json!("eA=="),
                    Value::Null
                ]
            )),
            "STORE_BAD_CALL"
        );
        let batch = store.batch(&[Step {
            id: "kv.get".into(),
            params: vec![json!("ns"), json!("k")],
        }]);
        assert_eq!(batch.unwrap_err().code, "STORE_BAD_CALL");
        assert!(store.run("kv.namespaces", &[]).unwrap().is_empty());
        store.close();
        remove_files(&path);
    }

    #[test]
    fn a_failed_batch_writes_nothing() {
        let path = temp_db("atomic");
        let store = Store::new(Some(path.clone()), Box::new(MemoryStore::default()));
        let row = |key: Value| Step {
            id: "kv.put".into(),
            params: vec![
                json!("ns"),
                key,
                json!(1),
                json!("b"),
                json!(1),
                json!(2),
                json!("json"),
                json!(1),
                json!("eA=="),
                Value::Null,
            ],
        };
        assert!(store.batch(&[row(json!("a")), row(Value::Null)]).is_err());
        assert!(store
            .run("kv.get", &[json!("ns"), json!("a")])
            .unwrap()
            .is_empty());
        store.close();
        remove_files(&path);
    }

    #[test]
    fn the_file_is_encrypted_and_survives_a_restart_with_its_key() {
        let path = temp_db("cipher");
        let secrets = std::sync::Arc::new(MemoryStore::default());
        struct Shared(std::sync::Arc<MemoryStore>);
        impl SecretStore for Shared {
            fn get(&self, n: &str) -> CmdResult<Option<String>> {
                self.0.get(n)
            }
            fn set(&self, n: &str, v: &str) -> CmdResult<()> {
                self.0.set(n, v)
            }
            fn delete(&self, n: &str) -> CmdResult<()> {
                self.0.delete(n)
            }
        }
        {
            let store = Store::new(Some(path.clone()), Box::new(Shared(secrets.clone())));
            put(&store, "u/a/b/1/@rc", "menu", "PaneerTikkaMenuPayload");
            store.close();
        }
        // Not plain SQLite, and the payload isn't on disk in the clear.
        let bytes = std::fs::read(&path).unwrap();
        assert!(!bytes.starts_with(b"SQLite format 3"));
        assert!(!bytes.windows(6).any(|w| w == b"Paneer"));
        let plain = Connection::open(&path).unwrap();
        assert!(plain
            .query_row("SELECT count(*) FROM sqlite_master", [], |r| r
                .get::<_, i64>(0))
            .is_err());
        drop(plain);
        // The app restarts (network or not): the same key opens the same data.
        {
            let store = Store::new(Some(path.clone()), Box::new(Shared(secrets.clone())));
            let rows = store
                .run("kv.get", &[json!("u/a/b/1/@rc"), json!("menu")])
                .unwrap();
            assert_eq!(rows.len(), 1);
            store.close();
        }
        // A lost key (another Windows user, an admin wiped it): a fresh, empty store.
        secrets.delete(STORE_KEY).unwrap();
        {
            let store = Store::new(Some(path.clone()), Box::new(Shared(secrets.clone())));
            assert!(store.run("kv.namespaces", &[]).unwrap().is_empty());
            store.close();
        }
        remove_files(&path);
    }

    #[test]
    fn the_allow_list_parses_and_every_statement_prepares() {
        let registry = Registry::load();
        assert_eq!(registry.version, 3);
        let conn = Connection::open_in_memory().unwrap();
        let kv = KvStore::new(conn).unwrap();
        for (id, st) in &registry.statements {
            kv.conn
                .prepare(&st.sql)
                .unwrap_or_else(|e| panic!("{id}: {e}"));
            let placeholders = st.sql.matches('?').count();
            assert_eq!(placeholders, st.params.len(), "{id}");
        }
    }

    /// The shared statement suite (`local-store/conformance.json`, OFF-03b):
    /// the same steps client-core's TS test and the Kotlin test replay, with
    /// the same expected rows, so the three stores behave identically.
    const CONFORMANCE_JSON: &str =
        include_str!("../../../../packages/client-core/local-store/conformance.json");

    #[test]
    fn replays_the_shared_statement_suite() {
        let suite: Value = serde_json::from_str(CONFORMANCE_JSON).unwrap();
        let cases = suite["cases"].as_array().unwrap();
        assert!(!cases.is_empty());
        for case in cases {
            let name = case["name"].as_str().unwrap();
            let mut kv = KvStore::new(Connection::open_in_memory().unwrap()).unwrap();
            for (i, step) in case["steps"].as_array().unwrap().iter().enumerate() {
                let expect_error = step["error"].as_bool().unwrap_or(false);
                if let Some(batch) = step.get("batch") {
                    let steps: Vec<Step> = serde_json::from_value(batch.clone()).unwrap();
                    let res = kv.batch(&steps);
                    assert_eq!(res.is_err(), expect_error, "{name} step {i}");
                    continue;
                }
                let id = step["run"].as_str().unwrap();
                let params = step["params"].as_array().cloned().unwrap_or_default();
                let res = kv.run(id, &params);
                if expect_error {
                    assert!(res.is_err(), "{name} step {i}: expected a refusal");
                } else {
                    let rows = res.unwrap_or_else(|e| panic!("{name} step {i}: {}", e.code));
                    let want: Vec<Vec<Value>> =
                        serde_json::from_value(step["rows"].clone()).unwrap();
                    assert_eq!(rows, want, "{name} step {i}");
                }
            }
        }
    }

    #[test]
    fn upgrades_a_v1_store_to_v2_and_keeps_its_rows() {
        let path = temp_db("v2");
        if let Some(dir) = path.parent() {
            std::fs::create_dir_all(dir).unwrap();
        }
        let key = [7u8; 32];
        {
            // A v1 install: only the kv table, user_version 1, one cached entry.
            let conn = open_keyed(&path, &key).unwrap();
            let registry = Registry::load();
            conn.execute_batch(&registry.migrations[0]).unwrap();
            conn.pragma_update(None, "user_version", 1i64).unwrap();
            conn.execute(
                "INSERT INTO kv VALUES ('ns', 'k', 1, 'b', 1, 2, 'json', 1, x'78', NULL)",
                [],
            )
            .unwrap();
        }
        let conn = open_keyed(&path, &key).unwrap();
        let kv = KvStore::new(conn).unwrap();
        assert_eq!(
            kv.run("kv.keys", &[json!("ns")]).unwrap(),
            vec![vec![json!("k")]]
        );
        assert!(kv
            .run("outbox.counts", &[json!("b1"), json!("d1")])
            .unwrap()
            .is_empty());
        let version: i64 = kv
            .conn
            .pragma_query_value(None, "user_version", |r| r.get(0))
            .unwrap();
        assert_eq!(version as usize, Registry::load().migrations.len());
        drop(kv);
        remove_files(&path);
    }
}
