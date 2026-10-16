//! LAN-01 end to end against a REAL running API (on the throwaway `pos_test`
//! database). Opt-in and driven by `apps/api/test/lan-hub.e2e-spec.ts`, which
//! signs up an owner, pairs a hub PC and a till with deterministic P-256 keys,
//! designates the hub, signs both in, captures a till command into the
//! client-core outbox and then runs this test with:
//!
//! - `LAN_E2E_API`: the API origin (`http://localhost:3917`);
//! - `LAN_E2E_BUSINESS`, `LAN_E2E_HUB_ID`, `LAN_E2E_TILL_ID`;
//! - `LAN_E2E_HUB_TOKEN`: the hub device's bearer session (pos_test only);
//! - `LAN_E2E_BATCH_FILE`: the till's batch (`{ commands }`, its stored bytes);
//! - `LAN_E2E_RESULT_FILE`: where to write what happened.
//!
//! The real hub (CNG-free: the test keys sign) serves on loopback with its
//! real TLS; a KDS (the till's key) follows the hub's events over the pinned
//! WebSocket; the till hands its batch to the hub; the hub relays it to the
//! real `POST …/sync/commands` with `via`; the API creates the order and its
//! `order:created` socket event reaches the hub's live link and is relayed
//! to the KDS over the LAN.

use std::sync::{Arc, Mutex};
use std::time::Duration;

use serde_json::{json, Value};

use super::client::HubLink;
use super::cloud::{CloudAuth, CloudClient};
use super::replica::{self, HubStore};
use super::signer::test_key::TestSigner;
use super::signer::HubSigner;
use super::{Bind, HubOptions};
use crate::error::CmdResult;

/// The deterministic test keys (the e2e registers the same public keys).
pub const HUB_SEED: u8 = 21;
pub const TILL_SEED: u8 = 22;

struct EnvAuth {
    signer: Arc<dyn HubSigner>,
    token: String,
}

impl CloudAuth for EnvAuth {
    fn bearer(&self) -> CmdResult<Option<String>> {
        Ok(Some(self.token.clone()))
    }
    fn signer(&self) -> Arc<dyn HubSigner> {
        Arc::clone(&self.signer)
    }
    fn client_header(&self) -> String {
        "desktop/0.1.0".into()
    }
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
#[ignore]
async fn real_api_end_to_end() {
    let env = |k: &str| std::env::var(k).ok().filter(|v| !v.is_empty());
    let (
        Some(api),
        Some(business),
        Some(hub_id),
        Some(till_id),
        Some(token),
        Some(batch),
        Some(out),
    ) = (
        env("LAN_E2E_API"),
        env("LAN_E2E_BUSINESS"),
        env("LAN_E2E_HUB_ID"),
        env("LAN_E2E_TILL_ID"),
        env("LAN_E2E_HUB_TOKEN"),
        env("LAN_E2E_BATCH_FILE"),
        env("LAN_E2E_RESULT_FILE"),
    )
    else {
        eprintln!("real_api_end_to_end: LAN_E2E_* not set; skipped");
        return;
    };
    let hub_signer = Arc::new(TestSigner::new(&hub_id, HUB_SEED));
    let till = Arc::new(TestSigner::new(&till_id, TILL_SEED));
    let (store, dir) = replica::tests::temp_store("it-real");
    let store = Arc::new(store);
    let cloud = CloudClient::new(
        &api,
        Arc::new(EnvAuth {
            signer: hub_signer.clone(),
            token,
        }),
    )
    .unwrap();

    // The hub: trust from the real devices/keys, its socket to the real API.
    let hub = super::start(
        hub_signer.clone(),
        cloud,
        store.clone() as Arc<dyn HubStore>,
        HubOptions {
            business_id: business.clone(),
            bind: Bind::Loopback(0),
            mdns: false,
            report_status: true,
            cloud_socket: true,
        },
    )
    .await
    .expect("the designated hub starts against the real API");
    let addr = hub.addresses[0];
    let mut up = false;
    for _ in 0..100 {
        if hub.status().cloud {
            up = true;
            break;
        }
        tokio::time::sleep(Duration::from_millis(100)).await;
    }
    assert!(up, "the hub joined the real /orders socket");

    // A kitchen screen on the LAN follows the hub (pinned key).
    let kds = HubLink::connect(
        addr,
        &business,
        &hub_id,
        hub_signer.spki_der(),
        till.clone(),
    )
    .await
    .expect("pinned connect");
    let got: Arc<Mutex<Vec<Value>>> = Arc::new(Mutex::new(Vec::new()));
    let sink = Arc::clone(&got);
    let follow = tokio::spawn(async move {
        let on_event = move |text: String| {
            if let Ok(v) = serde_json::from_str(&text) {
                sink.lock().unwrap().push(v);
            }
        };
        let _ = kds.subscribe(&on_event).await;
    });
    for _ in 0..50 {
        if hub.status().clients == 1 {
            break;
        }
        tokio::time::sleep(Duration::from_millis(100)).await;
    }

    // The till hands its outbox batch to the hub; the hub relays it.
    let till_link = HubLink::connect(
        addr,
        &business,
        &hub_id,
        hub_signer.spki_der(),
        till.clone(),
    )
    .await
    .unwrap();
    let body = std::fs::read(&batch).unwrap();
    let (status, answer) = till_link.send_commands(body).await.unwrap();
    let answer: Value = serde_json::from_slice(&answer).unwrap_or(Value::Null);

    // The order reaches the KDS through the hub.
    let mut relayed = Value::Null;
    for _ in 0..100 {
        if let Some(e) = got
            .lock()
            .unwrap()
            .iter()
            .find(|e| e["type"] == "cloud" && e["event"] == "order:created")
        {
            relayed = e.clone();
            break;
        }
        tokio::time::sleep(Duration::from_millis(100)).await;
    }
    // The replica caught up with the new order.
    let _ = super::catch_up(&hub.core).await;
    let replica_orders = replica::state(store.as_ref(), &business)
        .unwrap()
        .into_iter()
        .filter(|r| r.entity == "order")
        .count();
    let status_report = hub.status();

    std::fs::write(
        &out,
        serde_json::to_vec(&json!({
            "status": status,
            "answer": answer,
            "relayedOrderId": relayed["data"]["id"],
            "relayedEvent": relayed["event"],
            "replicaOrders": replica_orders,
            "relayedCount": status_report.relayed,
            "clients": status_report.clients,
        }))
        .unwrap(),
    )
    .unwrap();
    follow.abort();
    hub.stop().await;
    store.close();
    let _ = std::fs::remove_dir_all(dir);
    assert_eq!(status, 200, "the hub answered with the cloud's answer");
    assert!(!relayed.is_null(), "the KDS got order:created via the hub");
}
