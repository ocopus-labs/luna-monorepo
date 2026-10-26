//! The domain reducer inside the hub (LAN-02, offline-write-brief §10.4).
//!
//! While it is authority the hub applies every till's command to its
//! replica with `applyCommand`, the same pure function the tills and the
//! server's pricing use. Rather than re-implement it (and its pricing) in
//! Rust and keep two copies in step, the hub embeds QuickJS and runs
//! `@ocopus/domain`'s `hub-runtime`, bundled to `hub-runtime.js` (generated,
//! checked in; the domain test keeps it fresh and the parity fixture checks
//! this engine gives the same orders as Node).
//!
//! The engine gets the bundle and nothing else: no module loader, no
//! filesystem, no network, no timers; JSON text in, JSON text out. It runs on
//! one dedicated thread (QuickJS runtimes are single-threaded) with a memory
//! cap, and each call is serialised through a channel.

use std::sync::mpsc;
use std::sync::Mutex;
use std::thread;

use rquickjs::{Context, Function, Object, Runtime};
use serde::Deserialize;
use serde_json::{Map, Value};

use crate::error::{CmdError, CmdResult};

/// `@ocopus/domain` `hub-runtime`, bundled (`pnpm --filter @ocopus/domain hub-runtime:build`).
pub const BUNDLE: &str = include_str!("hub-runtime.js");

/// The engine's heap cap: the menu plus a few orders, with room to spare.
const MEMORY_LIMIT: usize = 96 * 1024 * 1024;

/// What `apply` answers.
#[derive(Debug, Clone, Default, Deserialize, PartialEq)]
pub struct Applied {
    /// The orders the command changed, as replica `data` (server DTO shape).
    pub orders: Map<String, Value>,
    /// Which of them it created.
    pub created: Vec<String>,
}

/// RX-18: what folding a menu delta into the engine's menu gave (`syncMenu`).
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum MenuSync {
    /// Nothing changed: keep the stored menu.
    Unchanged,
    /// The new menu (STAFF projection, JSON), already the reducer's context.
    Applied(String),
    /// Refetch the full menu: `full`, `gap`, `projection`, `shape` or `none`.
    Resync(String),
}

enum Call {
    SetContext(String, String),
    SetKit(String),
    SyncMenu(String),
    ProjectMenu(String),
    Check(String),
    SigningInput(String),
    Involved(String),
    Apply(String, String),
}

type Reply = Result<String, String>;

/// A handle to the engine thread. Cheap to share (`Arc`); calls are serialised.
pub struct HubReducer {
    tx: Mutex<mpsc::Sender<(Call, mpsc::Sender<Reply>)>>,
}

fn engine_error(message: impl Into<String>) -> CmdError {
    CmdError::new("HUB_REDUCER_FAILED", message.into())
}

fn run_call(ctx: &Context, call: Call) -> Reply {
    ctx.with(|ctx| {
        let hub: Object = ctx
            .globals()
            .get("LunaHub")
            .map_err(|_| "the hub runtime isn't loaded".to_owned())?;
        let call_fn = |name: &str, args: Vec<String>| -> Result<rquickjs::Value<'_>, String> {
            let f: Function = hub.get(name).map_err(|_| format!("no {name}"))?;
            let res = match args.len() {
                1 => f.call::<_, rquickjs::Value>((args[0].clone(),)),
                2 => f.call::<_, rquickjs::Value>((args[0].clone(), args[1].clone())),
                _ => unreachable!(),
            };
            res.map_err(|_| {
                let caught = ctx.catch();
                let msg = caught
                    .as_exception()
                    .and_then(|e| e.message())
                    .unwrap_or_else(|| "a script error".to_owned());
                format!("{name}: {msg}")
            })
        };
        let as_string = |v: rquickjs::Value<'_>| -> Result<String, String> {
            if let Some(s) = v.as_string() {
                return s.to_string().map_err(|_| "a bad string".to_owned());
            }
            if let Some(n) = v.as_number() {
                return Ok(format!("{}", n as i64));
            }
            if let Some(i) = v.as_int() {
                return Ok(i.to_string());
            }
            Err("an unexpected answer".to_owned())
        };
        match call {
            Call::SetContext(menu, kit) => as_string(call_fn("setContext", vec![menu, kit])?),
            Call::SetKit(kit) => as_string(call_fn("setKit", vec![kit])?),
            Call::SyncMenu(delta) => as_string(call_fn("syncMenu", vec![delta])?),
            Call::ProjectMenu(menu) => as_string(call_fn("projectMenu", vec![menu])?),
            Call::Check(cmd) => as_string(call_fn("check", vec![cmd])?),
            Call::SigningInput(cmd) => as_string(call_fn("signingInput", vec![cmd])?),
            Call::Involved(cmd) => as_string(call_fn("involved", vec![cmd])?),
            Call::Apply(orders, cmd) => as_string(call_fn("apply", vec![orders, cmd])?),
        }
    })
}

impl HubReducer {
    /// Start the engine thread and load the bundle.
    pub fn new() -> CmdResult<Self> {
        let (tx, rx) = mpsc::channel::<(Call, mpsc::Sender<Reply>)>();
        let (ready_tx, ready_rx) = mpsc::channel::<Result<(), String>>();
        thread::Builder::new()
            .name("luna-hub-reducer".into())
            .spawn(move || {
                let setup = (|| -> Result<(Runtime, Context), String> {
                    let rt = Runtime::new().map_err(|e| e.to_string())?;
                    rt.set_memory_limit(MEMORY_LIMIT);
                    let ctx = Context::full(&rt).map_err(|e| e.to_string())?;
                    ctx.with(|ctx| {
                        ctx.eval::<(), _>(BUNDLE)
                            .map_err(|_| "the hub runtime didn't load".to_owned())?;
                        let ok: bool = ctx
                            .eval("typeof globalThis.LunaHub === 'object'")
                            .map_err(|e| e.to_string())?;
                        if ok {
                            Ok(())
                        } else {
                            Err("the hub runtime didn't load".to_owned())
                        }
                    })?;
                    Ok((rt, ctx))
                })();
                let (_rt, ctx) = match setup {
                    Ok(v) => {
                        let _ = ready_tx.send(Ok(()));
                        v
                    }
                    Err(e) => {
                        let _ = ready_tx.send(Err(e));
                        return;
                    }
                };
                while let Ok((call, reply)) = rx.recv() {
                    let _ = reply.send(run_call(&ctx, call));
                }
            })
            .map_err(|_| engine_error("The hub couldn't start its order engine."))?;
        ready_rx
            .recv()
            .map_err(|_| engine_error("The hub's order engine stopped."))?
            .map_err(engine_error)?;
        Ok(Self { tx: Mutex::new(tx) })
    }

    fn call(&self, call: Call) -> CmdResult<String> {
        let (reply_tx, reply_rx) = mpsc::channel();
        self.tx
            .lock()
            .unwrap()
            .send((call, reply_tx))
            .map_err(|_| engine_error("The hub's order engine stopped."))?;
        reply_rx
            .recv()
            .map_err(|_| engine_error("The hub's order engine stopped."))?
            .map_err(engine_error)
    }

    /// The menu (raw `GET …/menu`) and pricing kit; the menu revision, or -1 without a menu.
    pub fn set_context(&self, menu: &str, kit: &str) -> CmdResult<i64> {
        self.call(Call::SetContext(menu.to_owned(), kit.to_owned()))?
            .parse()
            .map_err(|_| engine_error("bad revision"))
    }

    /// RX-18: swap the pricing kit, keeping the menu; the menu revision, or -1 without a menu.
    pub fn set_kit(&self, kit: &str) -> CmdResult<i64> {
        self.call(Call::SetKit(kit.to_owned()))?
            .parse()
            .map_err(|_| engine_error("bad revision"))
    }

    /// RX-18: fold a `GET …/menu/changes` answer into the menu last set
    /// (`foldMenuDelta`, the decision client-core makes too).
    pub fn sync_menu(&self, delta: &str) -> CmdResult<MenuSync> {
        let answer = self.call(Call::SyncMenu(delta.to_owned()))?;
        Ok(if answer == "=" {
            MenuSync::Unchanged
        } else if let Some(reason) = answer.strip_prefix('!') {
            MenuSync::Resync(reason.to_owned())
        } else {
            MenuSync::Applied(answer)
        })
    }

    /// The menu as the hub keeps and serves it (STAFF projection).
    pub fn project_menu(&self, menu: &str) -> CmdResult<String> {
        self.call(Call::ProjectMenu(menu.to_owned()))
    }

    /// `None` when the command envelope is well formed, else the shape error.
    pub fn check(&self, command: &str) -> CmdResult<Option<String>> {
        let e = self.call(Call::Check(command.to_owned()))?;
        Ok(if e.is_empty() { None } else { Some(e) })
    }

    /// The exact text the till signed (`offlineCommandSigningInput`).
    pub fn signing_input(&self, command: &str) -> CmdResult<String> {
        self.call(Call::SigningInput(command.to_owned()))
    }

    /// The replica orders a command reads.
    pub fn involved(&self, command: &str) -> CmdResult<Vec<String>> {
        serde_json::from_str(&self.call(Call::Involved(command.to_owned()))?)
            .map_err(|_| engine_error("bad involved list"))
    }

    /// Apply a command to the orders it involves (`{ id: data }`).
    pub fn apply(&self, orders: &Map<String, Value>, command: &str) -> CmdResult<Applied> {
        let input = serde_json::to_string(orders).map_err(|_| engine_error("bad orders"))?;
        serde_json::from_str(&self.call(Call::Apply(input, command.to_owned()))?)
            .map_err(|_| engine_error("bad apply answer"))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// The parity fixture the domain test writes from the Node module.
    const PARITY: &str =
        include_str!("../../../../../packages/domain/test/fixtures/hub-runtime-parity.json");

    /// RX-18: the menu-delta steps the domain test writes from the Node module.
    const MENU_SYNC: &str =
        include_str!("../../../../../packages/domain/test/fixtures/hub-menu-sync.json");

    #[test]
    fn folds_menu_deltas_like_node() {
        let fixture: Value = serde_json::from_str(MENU_SYNC).unwrap();
        let reducer = HubReducer::new().unwrap();
        // No menu yet: refetch it whole.
        assert_eq!(
            reducer.sync_menu("{}").unwrap(),
            MenuSync::Resync("none".into())
        );
        let rev = reducer
            .set_context(&fixture["menu"].to_string(), &fixture["kit"].to_string())
            .unwrap();
        assert_eq!(rev, 4);
        let sell = fixture["sell"].to_string();
        for (i, step) in fixture["steps"].as_array().unwrap().iter().enumerate() {
            let got = reducer.sync_menu(&step["delta"].to_string()).unwrap();
            let want = step["answer"].as_str().unwrap();
            match &got {
                MenuSync::Unchanged => assert_eq!(want, "=", "step {i}"),
                MenuSync::Resync(r) => assert_eq!(want, format!("!{r}"), "step {i}"),
                MenuSync::Applied(menu) => {
                    let a: Value = serde_json::from_str(menu).unwrap();
                    let b: Value = serde_json::from_str(want).unwrap();
                    assert_eq!(a, b, "step {i}");
                }
            }
            // The reducer prices with the folded menu exactly like Node.
            let applied = reducer.apply(&Map::new(), &sell).unwrap();
            assert_eq!(Value::Object(applied.orders), step["orders"], "step {i}");
        }
    }

    #[test]
    fn the_embedded_engine_gives_the_same_orders_as_node() {
        let fixture: Value = serde_json::from_str(PARITY).unwrap();
        let reducer = HubReducer::new().unwrap();
        let rev = reducer
            .set_context(&fixture["menu"].to_string(), &fixture["kit"].to_string())
            .unwrap();
        assert_eq!(rev, 7);
        let mut replica: Map<String, Value> = Map::new();
        let commands = fixture["commands"].as_array().unwrap();
        let steps = fixture["steps"].as_array().unwrap();
        assert_eq!(commands.len(), steps.len());
        for (i, (command, expected)) in commands.iter().zip(steps).enumerate() {
            let text = command.to_string();
            let mut involved = Map::new();
            for id in reducer.involved(&text).unwrap() {
                if let Some(v) = replica.get(&id) {
                    involved.insert(id, v.clone());
                }
            }
            let applied = reducer.apply(&involved, &text).unwrap();
            assert_eq!(
                Value::Object(applied.orders.clone()),
                *expected,
                "step {i} ({})",
                command["kind"]
            );
            for (id, v) in applied.orders {
                replica.insert(id, v);
            }
        }
    }

    #[test]
    fn checks_envelopes_and_builds_the_signing_input() {
        let reducer = HubReducer::new().unwrap();
        assert_eq!(reducer.check("{}").unwrap().as_deref(), Some("version"));
        let fixture: Value = serde_json::from_str(PARITY).unwrap();
        let cmd = &fixture["commands"][0];
        assert_eq!(reducer.check(&cmd.to_string()).unwrap(), None);
        let input = reducer.signing_input(&cmd.to_string()).unwrap();
        assert!(!input.contains("\"sig\""));
        assert!(input.starts_with("{\"actorUserId\":"));
        // A malformed JSON text is an engine error, not a crash.
        assert!(reducer.check("{not json").is_err());
    }

    #[test]
    fn projects_the_menu_without_cost() {
        let reducer = HubReducer::new().unwrap();
        let out = reducer
            .project_menu(r#"{"revision":2,"items":[{"id":"a","name":"A","price":1,"foodCost":0.4,"ingredients":[1]}]}"#)
            .unwrap();
        assert!(!out.contains("foodCost"));
        assert!(!out.contains("ingredients"));
        assert_eq!(reducer.set_context("", "").unwrap(), -1);
    }
}
