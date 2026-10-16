# Offline writes: outbox, conflicts, numbering, LAN hub (design brief)

Status: **plan, docs only.** This PR changes no app code.
Date: 2026-10-14.

This brief is the write side of offline mode. It refines and finalises `tauri-offline-brief.md` §3.5–3.9 and §8 (OFF-02..07, LAN-01/02), and `native-apps-brief.md` NAT-12/13. It sits on the merged read layer (`read-layer-brief.md` §16a–16c). The user reviews it before any of these items are built.

Markers:

- **default — confirm**: a default the user must confirm or change.
- **CA — confirm**: needs the user's chartered accountant.
- **Legal — confirm**: needs legal input.
- **Changes Dn**: changes a decision recorded in the Tauri brief (§9 there).

Read for this brief:

- `docs/frontend/design/tauri-offline-brief.md` (all), `read-layer-brief.md` (§2.3, §5, §6.3, §11, §16a–16c), `native-apps-brief.md` (§4.3, §4.4, §7.1, §9 N4).
- `packages/client-core/src/local/*`, `src/read/*`, `local-store/statements.json`; `apps/desktop/src-tauri/src/store.rs`; `packages/capacitor-store`.
- `apps/api/src/modules/order/order.service.ts` (`createOrder`, `addItemsToOrder`, `cancelItem`, `bulkUpdateItemStatuses`, `mergeOrders`, `withLockedOrder`, `recordKotPrint`), `order-line-pricing.ts`, `order-table-session.ts`; `payment/payment.service.ts` (`createPayment`, `assignInvoiceNumber`, self-report flow); `tax/utils/invoice-number.ts`; `packages/domain/src/invoice-number.ts`; `lib/common/utils/idempotency.util.ts`; `manager-approval/*`; `cash-drawer/cash-drawer.service.ts`; `order.gateway.ts`; `sync-state/*`; `lib/auth/device-auth.ts`, `packages/domain/src/devices.ts`; `prisma/schema.prisma` (`Device`, `InvoiceCounter`, `ManagerApproval`, `Order`).

Sources are in §20, cited as `[n]`.

---

## 0. Summary

**The model.** Devices record **commands**, not state. Each command is signed by the device at capture, stored in a durable SQLite outbox, applied to a local projection at once, and replayed later in order through one batch endpoint into the **same service methods** the online app uses. The server re-validates everything, deduplicates by command id, and answers each command with `applied`, `replayed`, `applied_with_flags`, `rejected` or `deferred`. There are no merges. The cloud (or, in phase 5, the hub's queue in front of it) is the single writer.

**What this brief decides (details in the sections):**

| # | Decision | Section |
|---|---|---|
| W1 | Command log, not state sync. One batch endpoint `POST /business/:id/sync/commands` from day one (rate limits make per-command replay after a long outage unsafe). | §3 |
| W2 | **Client-minted UUIDv7 ids** for orders, lines and payments on the sync path. No local-to-server id rewrite. **Changes Tauri §3.5 rule 4.** | §3.4 |
| W3 | Commands are **signed at capture** with the device key over a canonical body, and hash-chained per device. Any session on the device, or the hub, may upload them. | §3.3, §13 |
| W4 | **Honour the captured price** when it matches a menu revision the server published (a new 30-day menu price book); otherwise re-price and flag. **Changes D15** (write-off becomes the fallback, not the rule). | §4.1 |
| W5 | A change log written in the order/table/menu transactions, read with an xid-safe cursor; `sync-state` gains `cursor`. The monolithic POS snapshot endpoint (BE-OFF-01) is **dropped**: the read layer already persists those families. | §5 |
| W6 | Offline grant = a **per-device** signed (Ed25519) token listing which staff may unlock offline and what they may do. Staff unlock with a **device PIN** that never leaves the device. | §6 |
| W7 | **Numbering: no device invoice series by default.** Offline bills are provisional; the cloud numbers the tax invoice at sync in the main series. Restaurant service is a supply of services, and Rule 47 gives 30 days to issue the invoice; the grant window (≤ 5 days) sits well inside it. Device series (OFF-05b) is built **only if the CA says no**. **Changes D8/D10 (conditional).** **CA — confirm** | §7 |
| W8 | Offline tenders: cash, standalone card terminal, and UPI recorded as `unverified`. **Not** the self-report flow. No refunds offline. | §8 |
| W9 | Offline manager approval (OFF-07) = the manager's **own device PIN on that device**, within signed offline caps. The server-held till-PIN hash never ships to devices. **Changes D14.** | §9 |
| W10 | LAN hub: device trust comes from the **cloud device registry** (keys already registered), not a second LAN pairing. The hub queues and fans out; it never numbers invoices. **Refines D17.** | §10 |
| W11 | No offline writes in the browser/PWA at all. Read-layer decision A2 (merged) wins over Tauri D7. Offline writes = Tauri (Windows) and Capacitor (Android) shared devices only. **Changes D7.** | §2 |
| W12 | Build order: OFF-02a → 02b → 02c → 03a → 03b → 04 → (CA) 05 → 06 → 07; NAT-12 after OFF-04; LAN-01 → LAN-02 → NAT-13. 12 items. | §16 |

**Facts found in the code that change the earlier sketch** (§1.2 has the evidence): a table can carry several open orders, so there is no `TABLE_OCCUPIED` seat conflict; a reused payment key returns a plain 409 (no idempotent replay); a submitted `basePrice` that differs is refused, and an item marked unavailable is refused (not overridable); order line ids are server-minted; the cash drawer is one session per business, not per device; device request signatures don't cover the body; OFF-00 is built, and its compact format collides with the Tauri brief's device series format.

**Timing.** Unchanged: post-launch (Tauri D1). Nothing here is pre-launch.

---

## 1. Starting point

### 1.1 What is built and what isn't

| Piece | State (2026-10-14) | Where |
|---|---|---|
| Device registry, pairing, device-signed requests, bearer on devices | Built (TAURI-03) | `lib/auth/device-auth.ts`, `device-bearer.ts`, `modules/device`, `Device` model (has `seriesCode char(2)`, `isHub`) |
| `StorageAdapter`, IDB/memory/native SQL adapters, SQLCipher on Tauri and Capacitor | Built (OFF-01 KV half) | `client-core/src/local/*`, `store.rs`, `packages/capacitor-store`, `local-store/statements.json` (six `kv.*` statements) |
| Per-family read persistence, `sync-state`, freshness, offline read boot | Built (READ-01..08) | `client-core/src/read/*`, `modules/sync-state` |
| Offline write guard | Built: every non-GET is refused offline (`guardOfflineWrite`) | READ-08 |
| Invoice number fix (OFF-00) | Built: legacy `INV/2026-27/0001` while it fits, compact `INV2627/000123`, notes `INV2627/C000012` | `packages/domain/src/invoice-number.ts` |
| Manager PIN approval, remote approval with `maxAmount` cap | Built | `modules/manager-approval` |
| Native printing (Tauri, Capacitor), shared ESC/POS encoder | Built | `packages/print`, `packages/capacitor-print`, `src-tauri/src/print` |
| Outbox, replayer, change log, offline grant, device PIN, sync endpoint, hub | **Not built** | this brief |

### 1.2 Server behaviour the replay must respect (and corrections)

| # | Fact (code) | Consequence |
|---|---|---|
| F1 | `createOrder` answers an idempotent retry **first**, before limits and prices; fingerprint mismatch → 409 `IDEMPOTENCY_KEY_REUSED`. | `order.create` replay is exactly-once for free. The fingerprint covers the whole body, so the client must resend **byte-identical** payloads (canonical JSON stored in the outbox, never rebuilt). |
| F2 | `createPayment` with a used key → `ConflictException('Duplicate payment…')`, no fingerprint, no replay body. | **Correction.** The outbox can't tell "already applied" from a bug. BE fix in OFF-03a: replay the stored payment like orders do. |
| F3 | `priceSubmittedLines`: a submitted `basePrice` that differs → `ORDER_ITEM_INVALID` (`item_price_changed`); `isAvailable === false` → `item_unavailable` (not overridable); a deleted item → `item_not_found`. Stock-out (`ITEM_OUT_OF_STOCK`) is overridable with `stockOverride`. | **Correction to Tauri §3.6.** An offline replay would be refused for a price change or an 86'd item. The offline path needs its own rule (§4.1, §4.2). |
| F4 | Order line ids are `uuidv4()` minted in `createOrder`/`addItemsToOrder`. | A KDS bump or a void captured offline can't name a line. Lines need client ids (W2). |
| F5 | `seatOrderAtTable`: occupied by another order → `already_occupied`, order kept; only `out_of_service`/`maintenance` refuse. | **Correction.** Two devices seating one table is not a conflict; the table simply carries two orders. |
| F6 | `mergeOrders` cancels the source order; no pointer to the target except the audit trail. | A round added offline to a since-merged order would hit "Cannot modify a non-active order". Add `mergedIntoOrderId` and redirect (§4.4). |
| F7 | `CashDrawerService.recordTransaction` pushes into **the one open session of the business** at write time; none open → `drawerRecorded: false`. | Offline cash replayed hours later lands in the wrong session or none (§8.3). |
| F8 | `deviceSigningPayload` = `ocopus-device-v1 / id / ts / method / path`; no body hash; 5-minute skew. | Fine for transport. It proves nothing about **when** or **what** was captured, so commands get their own capture signature (W3). |
| F9 | Invoice number assigned **at full payment**, inside the payment transaction, from one `InvoiceCounter` per `(business, FY)` (ORD-24). | Numbering at sync is the existing path, unchanged (W7). |
| F10 | Discounts above 20 % (`STAFF_MAX_DISCOUNT_PERCENT`) need a manager role or a single-use 2-minute approval token; the PIN hash is scrypt, server-only. | Tokens can't be minted offline. OFF-07 needs a different proof (§9). |
| F11 | The self-report payment is one per order (key derived from `orderId`), `pending`, and never settles the order on its own. | **Correction to Tauri §3.8.** It can't carry offline UPI (§8.2). |
| F12 | Menu is one blob with a `revision` bumped in every catalog write transaction (BE-READ-02). No history is kept. | Honouring an offline price needs a price book of past revisions (§4.1). |
| F13 | `Order.dailyNumber` is unique per `(business, businessDay)`; order numbers are random `ORD-<ts36>-<rand>`. | Devices can't mint either safely; they mint a local reference instead (§7.1). |
| F14 | E-invoicing still produces only `simulated` IRNs. | B2B offline is moot until a real IRP integration exists; B2B stays online-only (§7.5). |

---

## 2. Scope and principles

### 2.1 Where offline writes run

| Target | Offline writes | Why |
|---|---|---|
| Tauri desktop (Windows), **shared** device | Yes | Durable SQLCipher store (read-layer A2) |
| Capacitor Android, **shared** device (counter, captain, kitchen) | Yes (NAT-12) | Same store, same code |
| Personal phone or tablet of an **owner or manager** (MANAGER+ in that business), in the apps | **Yes (OFF-04b)** | User decision 2026-10-16 (§18.4): a grant listing only that person, same caps, signing, chain, replay and review as a shared device |
| Personal phone of a **STAFF** member (a captain's own phone) | No | Read-only offline, no grant (native brief §4.3) |
| Web, PWA | **No** | A2: durable unsynced data never lives in the browser. The PWA stays read-only offline (READ-08). **Changes D7.** **default — confirm** |
| Impersonation, super admin, ACCOUNTANT | No | Tauri §2.4 |

### 2.2 What can be done offline

| Action | Offline | Who | Phase |
|---|---|---|---|
| Create order (dine-in, takeaway) | yes | STAFF+ | OFF-04 |
| Add a round | on orders this device created, or orders cached before the outage (§4.4) | STAFF+ | OFF-04 |
| KOT print, reprint | yes, local | STAFF+ | OFF-04 |
| KDS bump (item status forward only) | yes | STAFF+ | OFF-04 (local), LAN-02 (shared) |
| Void a line before KOT | yes | STAFF+ | OFF-04 |
| Void a line after KOT | yes, with reason | MANAGER, or STAFF with offline approval | OFF-04 / OFF-07 |
| Discount ≤ 20 % | yes | STAFF+ | OFF-04 |
| Discount > 20 % | within offline caps | MANAGER on device, or offline approval | OFF-07 |
| Provisional bill print | yes | STAFF+ | OFF-04 |
| Cash, card terminal, UPI (unverified) | yes, within caps | STAFF+ | OFF-06 |
| Complete order, free table | yes | STAFF+ | OFF-04 |
| Cancel a whole order | unpaid, nothing printed to the kitchen: STAFF; otherwise MANAGER | | OFF-04 |
| Transfer table, merge, split | **no** without a hub; with a hub, LAN-02 | | LAN-02 |
| Refunds, credit notes | **no** | | — |
| Customer lookup or creation, loyalty, coupons, gateway payments, delivery, QR accept | **no** | | — |
| Drawer open/close, payouts | **no** (online only) | | §8.3 |
| Settings, menu edits, reports | no | | — |

STAFF still see no money aggregates offline (memory: staff see only accessible). A provisional bill shows the guest's own bill; the device's offline cash total is MANAGER-only.

### 2.3 Principles

1. **Commands carry intent; the server decides results.** Totals on the device are estimates (except honoured prices, §4.1).
2. **The sale happened.** If food went out, the replay commits and flags; it does not refuse. Refusal is for things that genuinely can't be recorded.
3. **Nothing vanishes.** A command is never deleted while unsynced. Discard is a manager action, audited, uploaded.
4. **One code path.** Online and offline both go through the outbox on writing devices (§3.8). **default — confirm**
5. **Tenancy and money rules unchanged.** Every replayed command goes through the existing guards, `restaurantId` filters, `withLockedOrder`, re-pricing and in-transaction side effects.

---

## 3. The outbox (Q1)

### 3.1 Command log vs state sync

| Option | For | Against | Verdict |
|---|---|---|---|
| **Command log** (each user action is a command replayed through the domain services) | Money logic stays in NestJS; idempotency already exists; failures are per action and explainable; audit is natural | We write a replayer and a local reducer | **Chosen** (agrees with Tauri D2) |
| State sync (push rows/diffs, server merges) | Generic | Bypasses re-pricing, stock, numbering, approvals; merging money rows is wrong | Rejected |
| CRDTs | Automatic merges | Money needs one authority and visible conflicts | Rejected |

### 3.2 Command schema

Defined once in `@ocopus/domain` (`offline-commands.ts`), so the device, the hub and the API share it.

```ts
interface OfflineCommand {
  v: 1;
  id: string;              // UUIDv7, minted at capture; = idempotency key
  businessId: string;
  deviceId: string;
  seq: number;             // per device, monotonic, never reused (survives restarts)
  prevHash: string;        // sha256 of the previous command's canonical bytes on this device ('' for the first)
  actorUserId: string;     // who tapped it (unlocked with their device PIN)
  capturedAt: string;      // device time, ISO
  clock: { skewMs: number; highWater: string };   // last server skew estimate; device clock high-water mark
  grantId: string;         // the offline grant in force (§6); 'online' when captured online
  menuRevision: number;    // the menu revision the device priced from
  kind: CommandKind;
  dependsOn: string[];     // command ids that must be applied first
  payload: object;         // the contract DTO for the target route, plus the offline fields below
  approval?: OfflineApproval;  // §9
  sig: string;             // Ed25519/P-256 over canonical(command without sig), base64url
}
```

`canonical` = the same sorted-key JSON as `idempotency.util.ts` `canonical()`, moved to `@ocopus/domain` so both sides hash the same bytes.

**Command kinds (v1):**

| `kind` | Server method | Idempotency today | Added by this brief | Typical `dependsOn` |
|---|---|---|---|---|
| `order.create` | `createOrder` | `Order.idempotencyKey` (F1) | client `orderId`, client line ids, offline fields | — |
| `order.addItems` | `addItemsToOrder` | none | `sync_commands` row in the order tx; client line ids | the order's create, if local |
| `order.kot` | `recordKotPrint` | none | `printedAt`, `source: 'offline'`, `lineIds` printed | the create/round it printed |
| `order.voidItem` | `cancelItem` | none | `sync_commands`; already-cancelled = replayed | the line's create/round |
| `order.discount` | `applyDiscount` | none | `sync_commands`; offline approval | the create |
| `order.status` | `updateOrderStatus` (`served`, `completed`, `cancelled`) | none | `sync_commands`; monotonic | everything earlier on that order |
| `kds.itemStatus` | `bulkUpdateItemStatuses` | none | `sync_commands`; never regress (§4.6) | the line's create/round |
| `payment.record` | `createPayment` | `Payment.idempotencyKey` (409 only, F2) | idempotent replay + fingerprint; client `paymentId`; `verification` | the order's create and rounds |
| `audit.event` | `AuditLogService.create` | — | for local-only facts: reprint, drawer kick, discard, PIN lockout | — |

Offline fields carried in `payload` (validated only on the sync path, never accepted from the plain HTTP routes):

```ts
offline: {
  orderId?: string; lineIds?: string[]; paymentId?: string;  // client-minted UUIDv7
  localRef?: string;          // 'A1-0042' (§7.1)
  callLabel?: string;         // 'A12' kitchen call number shown to the guest
  capturedUnitPrices?: number[];  // per line, from menuRevision (§4.1)
  stockOverrideReason?: 'offline';
}
```

### 3.3 Signing and the hash chain

- At capture, the device signs the canonical command with its **device key** (already in the OS keystore; Ed25519 on Windows/Android, P-256 where the platform forces it).
- `prevHash` chains commands per device. The server stores the last accepted `(deviceId, seq, hash)`.
- A gap (a missing `seq`) or a broken chain means commands were deleted or edited locally. The server still applies what arrives (the sale happened), flags the device `chain_broken`, and the manager sees it (§12.4).
- Why sign at capture rather than rely on the request signature (F8): the upload may happen days later, from another staff session, or through the hub. The signature proves the device recorded exactly this, at this `seq`.

### 3.4 Ids (W2)

- **Option A (Tauri §3.5):** local ids, rewritten to server ids after the parent syncs. Every dependent command must be rewritten; KDS bumps and voids need line-id maps; the hub needs the same rewrite.
- **Option B (chosen):** the device mints UUIDv7 for the order, every line and every payment; the server uses them as primary keys **on the sync path only**.
  - Safe because: ids are random 74-bit+; the PK is unique, so a collision or a malicious reuse fails the insert; the error is a generic `OFFLINE_ID_CONFLICT` (no cross-tenant hint); tenant scoping is unchanged.
  - Dependent commands are self-contained; the hub needs no translation.
- Order **numbers** stay server-assigned (F13). The device shows `localRef` until the server number arrives; both stay searchable (§7.1).

### 3.5 Ordering and dependencies

1. **Per device, by `seq`.** The replayer sends commands in `seq` order.
2. **Causal edges are explicit.** `dependsOn` lists the parent commands (order → round → KOT → payment → status). The device computes them from its local reducer.
3. **A blocked chain blocks only itself.** If a command is `rejected` or parked in review, its dependants wait (`deferred: DEPENDENCY_PENDING`); independent commands keep flowing.
4. **Across devices.** Without a hub, a device can only reference orders it created or orders that existed on the server before the outage; both resolve on the server without cross-device ordering. With a hub, the hub's forward order is the order (§10).
5. **One replayer per device:** a single Rust-side worker (Tauri) or a single native worker + JS lock (Capacitor). Never two.

### 3.6 Replay API (BE-OFF-03)

`POST /api/v1/business/:businessId/sync/commands`

- Guards: Auth (device bearer) + BusinessAccess + device verified + device belongs to this business and isn't revoked. Feature `pos`.
- Body: `{ commands: OfflineCommand[] }`, at most **50 commands or 1 MB**.
- Throttle: its own bucket per device (1 batch/s, burst 5), outside the per-IP tiers. After a 4 h outage with 300 orders × ~4 commands, 1 200 single requests from one NAT would hit 100/10 s; 24 batches won't. That is the reason for a batch endpoint from day one (BE-OFF-03 was optional in the Tauri brief).
- Processing, per command, in array order:
  1. Verify `sig` with the device's registered key, `businessId`, `deviceId`, `seq` > last accepted (or a known gap).
  2. Dedupe: `sync_commands (restaurant_id, command_id)` row exists → return its stored result (`replayed`). For `order.create`/`payment.record` the existing key columns also catch it.
  3. Check `dependsOn` are applied (looked up in `sync_commands`). Not yet → `deferred`.
  4. Check the actor (§6.6) and the grant (`grantId` issued to this device, `capturedAt` ≤ its `exp` + 10 min tolerance).
  5. Call the service method with an `OfflineContext { command, deviceId, capturedAt, actor }`. The method writes the `sync_commands` row **inside its own transaction** (the same transaction as the effect: CLAUDE.md money-path rule).
  6. Build the result.
- Each command is its own transaction. The batch is not atomic.
- Batch-level failures only: 401 (session gone), 403 `DEVICE_REVOKED`, 426 `CLIENT_TOO_OLD`. Otherwise HTTP 200 with per-command results.

Response:

```ts
{
  results: Array<{
    id: string;
    outcome: 'applied' | 'replayed' | 'applied_with_flags' | 'rejected' | 'deferred' | 'retry';
    code?: string;            // from ERROR_CODES
    message?: string;
    refs?: { orderId?: string; orderNumber?: string; dailyNumber?: number;
             paymentId?: string; invoiceNumber?: string };
    server?: { total: number; balanceDue: number; paymentStatus: string; status: string };
    flags?: OfflineFlag[];    // §4.8
  }>;
  cursor: string;             // change-feed cursor after this batch (§5)
}
```

New error codes (all added to `ERROR_CODES`): `OFFLINE_SIGNATURE_INVALID`, `OFFLINE_SEQ_REPLAYED`, `OFFLINE_ID_CONFLICT`, `OFFLINE_GRANT_UNKNOWN`, `OFFLINE_GRANT_EXPIRED`, `OFFLINE_ACTOR_NOT_MEMBER`, `DEPENDENCY_PENDING`, `DEPENDENCY_REJECTED`, `OFFLINE_COMMAND_UNSUPPORTED`.

### 3.7 Failure classes on the device

| Result | Device action | Dependants |
|---|---|---|
| `applied`, `replayed` | mark `synced`, store `refs`/`server` on the local projection | released |
| `applied_with_flags` | `synced`; show the flag (re-priced, oversold…); the server has queued a manager review | released |
| `deferred` | keep `pending`; retry after its dependency | wait |
| `retry`, network error, 5xx, 429 | backoff 1 s → 60 s, jittered; batch shrinks to 1 command after two failed batches | wait |
| `rejected` (4xx business rule) | `needs_review` on the device: Edit and resend (new command id) or Discard (manager) | wait |
| `IDEMPOTENCY_KEY_REUSED` | `failed` + bug report (should never happen: payloads are stored canonical) | wait |
| 401 | pause the whole outbox; sign-in over the POS (FND-FR-70) | — |
| 403 `DEVICE_REVOKED` | stop; follow the wipe rules (§13.3) | — |
| 426 | keep the outbox; update **after** it drains if the server still accepts sync (sync stays compatible for 2 minor versions, Tauri §3.12) | — |

**Poison commands.** A command that gets 5xx **3 times while other commands succeed** is marked `stuck`: it and its dependants stop, the rest continue, telemetry reports the command kind and code (never the payload), and the manager screen shows it. The server logs the failing command id. Support can re-drive it after a fix (`POST …/sync/commands/:id/retry` is not needed: the device retries `stuck` on every app start and every hour).

### 3.8 Local projection (what the device shows)

- A pure reducer `applyCommand(state, command)` in `@ocopus/domain` (`offline-reducer.ts`) builds `orders_local` rows in the **server's order DTO shape**, so the POS, KDS and print code read one shape.
- The pricing it uses is the server's: `priceSubmittedLines` and `priceOrder` move from `apps/api` to `@ocopus/domain` (OFF-03a), so a device and the server compute the same totals from the same menu revision.
- When a server copy arrives (sync result or change feed), it replaces the local row; pending local commands are re-applied on top (rebase). The read layer's `ReadCache.apply(…, { provenance: 'local' })` overlay (read-layer §11.2) is used for the orders family; the outbox's own table is the durable copy (§11.5 there).
- **Online too** (principle 4): on writing devices the POS always enqueues and the replayer sends at once. Online latency is one batch round-trip (~same as today). One path removes the "offline mode" switch where bugs hide. **default — confirm** (the alternative is direct calls online and the outbox only when offline).

### 3.9 Device tables (new named statements)

Added to `local-store/statements.json` (v2), compiled into both native stores. No generic SQL.

| Table | Content | Cleared |
|---|---|---|
| `outbox` | `id, business_id, seq, kind, status, depends_on, canonical BLOB, attempts, last_error, result, created_at, synced_at` | 7 days after `synced` |
| `device_seq` | next `seq`, last hash | never (wipe only) |
| `orders_local` | projection rows (server DTO shape) + `pending_count` | 7 days after the order is closed and synced |
| `local_refs` | per business day: next `localRef`, next `callLabel` | after 7 days |
| `print_jobs` | pending ESC/POS jobs | after printed |
| `grant` | the current signed grant (§6) | replaced; wipe |
| `device_pins` | per user: Argon2id PIN hash, failures, locked-until | user removal, wipe |
| `audit_local` | local-only events not yet sent as `audit.event` | after upload |

Statements: `outbox.enqueue`, `outbox.next_batch`, `outbox.mark`, `outbox.pending_count`, `outbox.list_review`, `orders_local.put`, `orders_local.get`, `orders_local.list_open`, `refs.next`, `print.enqueue/next/done`, `grant.put/get`, `pin.put/get/fail/reset`, `audit.add/next/done`. Every enqueue runs in one `batch` with the projection write and the `device_seq` bump (atomic).

### 3.10 As built (OFF-03a, 2026-10-15)

- **Route.** `POST /api/v1/business/:businessId/sync/commands` (`apps/api/src/modules/sync`). STAFF, MANAGER, owners (no SUPER_ADMIN, no ACCOUNTANT), feature `pos`. The uploader must be a shared device paired to this business (verified device signature, not revoked) with a session created on that device, not a support session; anyone signed in on the till may upload, and each command is checked against its own actor. The device check runs before the batch is parsed. Batch: 1–50 commands, ≤ 1 MB (400 `OFFLINE_BATCH_INVALID`); one command's canonical bytes ≤ 64 KB.
- **Throttle.** The global per-IP tiers are skipped on this route; it is counted per **device** (`@ActorThrottle({ by: 'device' })`, 5 batches/s, 120/min), so tills behind one NAT never throttle each other and a 4 h backlog (~24 batches) drains in seconds.
- **Envelope and signing** live in `@ocopus/domain` `offline-commands.ts`: `OfflineCommand` (§3.2 exactly), `offlineCommandShapeError`, `offlineCommandSigningInput` (= `canonicalJson` of the command without `sig`), `offlineFieldsOf`. Hash = SHA-256 hex of the signing input. The signature is checked with the device's registered key (Ed25519 or P-256, same verifier as request signatures). A command naming another business or device, or failing its signature, is `rejected` (`OFFLINE_SIGNATURE_INVALID`) and **not stored** (an unsigned body can't squat an id).
- **Order of checks per command:** shape → business/device → signature → dedupe (`sync_commands` row with the same hash → its stored answer: `replayed`, or the same rejection; same id, other bytes → `OFFLINE_ID_CONFLICT`) → chain → `dependsOn` (missing → `deferred DEPENDENCY_PENDING`, not stored; a rejected one → `rejected DEPENDENCY_REJECTED`, stored) → grant and actor → payload DTO (the route's own class-validator DTO, `forbidNonWhitelisted`; tags stripped after the signature check, as `@Sanitize()` does) → apply.
- **Exactly once.** `OfflineContext.commit(tx, refs)` (`apps/api/src/lib/sync/offline-context.ts`) runs **inside the effect's transaction** (`createOrderTx`, `withLockedOrder`, the payment transaction, the audit-event transaction): it merges the order's `offline_flags`, inserts the `sync_commands` row (PK `(restaurant_id, command_id)`) and one `sync.command_applied` audit row (source, device, seq, grant, capture time, flags, verified approver). A concurrent copy loses on the primary key, rolls its effect back and answers the winner's stored result. Finished outcomes stored: `applied`, `applied_with_flags`, `replayed` (a no-op: void of a cancelled line, a status or KDS step the server is past) and `rejected`. Deferred and retried commands are not stored.
- **Chain.** `device_sync_state (device_id, last_seq, last_hash, chain_broken_at)`. The next seq must cite the stored hash; a jump (gap) is broken but still advances; a command at or below the head (one sent again after a deferral or failure) must match its stored neighbours and, at the head, its first copy. Another command already holding the seq → `rejected OFFLINE_SEQ_REPLAYED` (not stored) and the chain is marked broken. A break flags the command's order `chain_broken`; the sale still applies. A device that reorders its own uploads is therefore flagged: the replayer must keep `seq` order per device (§3.5 rule 1).
- **A sale that happened is never refused for a rule that clears by itself.** `GATEWAY_ATTEMPT_PENDING` (a card charge in flight on the order) and `ORDER_CHANGED` answer `deferred` with that code (not stored). An offline order past the plan's monthly bills is counted anyway (`consumeOrderQuota({ allowOver })`) and flagged `plan_limit_exceeded` (new flag).
- **Failures.** A non-4xx error answers `retry OFFLINE_COMMAND_FAILED` with `attempts`; `sync_command_failures` counts them per command and the answer carries `stuck: true` from the third (§3.7); a later success clears the counter. Logs carry the command id and kind only.
- **Grant and actor.** `grantId` must be an `offline_grants` row for this device and business (`OFFLINE_GRANT_UNKNOWN`). Captured after `exp` + 10 min: new sales (`order.create`, rounds, discounts, payments, voids) are `rejected OFFLINE_GRANT_EXPIRED`; KOT, KDS, status and audit events still apply. Outside `[iat − 10 min, exp + 10 min]`, or in the server's future: flag `clock_suspect`. The actor must be in the grant with `orders` and an **active member at capture**: new `business_users.deactivated_at` (set on suspend and remove, cleared on reactivation and re-invite) must be after `capturedAt`, and `joinedAt` before it (`OFFLINE_ACTOR_NOT_MEMBER`). The role used is the grant's. An `approval` counts only when the approver is in the same grant with `approveOffline`, is MANAGER+ there and was active at capture; otherwise it is ignored (and the audit row says `approvalRefused`). `grantId: 'online'` (captured online, §3.8): the actor must be the person signed in, the capture ≤ 15 min old, and the online rules apply (current role, no grant caps).
- **Kinds.** `order.create` (route DTO + `offline.orderId`, one `offline.lineIds` entry per item, optional `capturedUnitPrices`, `capturedTotal`, `localRef`, `callLabel`; `idempotencyKey` = the command id), `order.addItems` (`orderId`, `items`, `offline.lineIds`), `order.kot` (`orderId`, `reprint?`, `printedAt?`, `lineIds?`), `order.voidItem` (`orderId`, `itemId`, `reason`, `note?`), `order.discount` (`orderId`, `type`, `value`, `reason?`, `code?`), `order.status` (`preparing|ready|serving|completed|cancelled`), `kds.itemStatus` (`preparing|ready|served`), `payment.record` (`orderId`, `amount`, `method`, `cashReceived?`, `tipAmount?`, `offline.paymentId`), `audit.event` (`reprint|drawer_kick|discard|pin_lockout`, `orderId?`, `reason?` ≤ 60 chars with phone/email-like text scrubbed, `count?`). Customers, coupons, points, delivery, online and app orders, and (offline) manager approval tokens are refused `OFFLINE_COMMAND_UNSUPPORTED`.
- **Ids.** Client UUIDv7 order, line and payment ids are used as keys on the sync path only. An id taken anywhere (or a line id already on the order) → generic `OFFLINE_ID_CONFLICT`.
- **Pricing (§4.1).** `priceSubmittedLines`, the modifier contract, `priceOrder` and the tax calculator moved to `@ocopus/domain` (`pricing-*.ts`; the API files are re-export shims, errors mapped to the 400). The sync path prices with `priceLinesForSync` (`order-sync-pricing.ts`): the submitted `basePrice` and option prices are ignored; the cited revision R is verified when its price book row exists, was published by the capture and was replaced only after the grant's issue time (a revision with no successor must be current); **cited = current is verified by definition** and **a missing row (no backfill) is unverified**. A line is charged R's price when R is verified and the captured unit price equals R's (flag `priced_from_offline_menu` when that differs from today's), else today's price (flag `repriced`, both figures in the audit `notes`). Only R has it → R's price and name, flag `item_deleted`. In neither → `rejected ORDER_ITEM_INVALID`. 86'd item or option → sold, `sold_while_unavailable`; stock-out → sold over with `stockOverride`, `oversold`. Lines priced from R carry R's tax code and rate; the tax **settings** in force at capture are used only when `tax_settings_history` shows a change since the capture; no row covering the capture = the current settings; and a capture time the server can't trust (before the grant's issue time − 10 min, in the future, or `clock_suspect`) always gets the current settings, so a device clock can't pick an older, lower rate. A command captured **online** gets none of the offline leniencies: today's menu with the online staleness and availability checks, the stock-out 409, an unseatable table refused, current tax.
- **Till promotions (decision 2026-10-15).** Not in the price book. The server prices the manual discount under today's rules; when `capturedTotal` differs from the server's total the server's figure stands and the order is flagged `repriced` (both totals in the audit `notes`). Coupons and points are online only.
- **Caps (§8.1, §9, §6.7).** Per device **per grant** (the grant in force during an outage is the offline period), summed from `sync_commands.cap_amount` by bucket. Discounts above 20 %: within the approver's (valid approval) or the actor's own caps and `approvePerPeriod` → applied; outside (a tampered device) → applied and flagged `discount_over_offline_cap`, never refused (the bill was paid); the approver lands in `discountsApplied[].approvedBy`. Cash: above `cashPerPeriod` still recorded, flagged `cash_over_offline_cap` (new flag).
- **Tenders.** (As OFF-03a shipped; card, UPI, the drawer session at capture and the write-off line came with OFF-06, §8.5.) Offline: **cash only**, and only when the person's grant lists it (`OFFLINE_TENDER_UNAVAILABLE` otherwise); card terminal and unverified UPI wait for OFF-06 and the CA. No invoice number on the device: the cloud numbers the invoice in the payment transaction at sync (existing path, W7). Payments get `client_captured_at`. **Offline cash is never refused for the balance** (`offlineCashPayability`): it pays the bill up to the balance; more cash than the server's bill (re-priced down, two tills paying one order, a void synced first), or cash for an order already settled or cancelled, is still recorded in full (the drawer has it), leaves a settled or cancelled order's state alone, and is flagged `overpaid_offline` (new flag) with the excess in the audit `notes`: the refund is a manager action. Less cash than a re-priced-up bill leaves the order `partial`; the `offline_price_adjustment` write-off line of §4.1 is not built (the order is flagged `repriced`). Drawer attachment is still the session open at sync (F7 is OFF-06), but the drawer entry carries the capture time and cash taken before the open session started, or with none open, is flagged `late_cash`.
- **Orders.** New columns `client_captured_at`, `offline_device_id`, `offline_ref`, `call_label`, `offline_flags`, `merged_into_order_id` (set by every merge). Rounds, KOTs, payments, voids, discounts and KDS bumps on a merged source are redirected to the target (lines keep their ids through a merge) and flagged `redirected_to_merged_order`. A table out of service or under maintenance: the order is stored without `tableId` (the number kept), flagged `table_unseatable`. A KOT stamps `kotPrintedAt` on the lines it carried (online prints too, all kitchen lines); a void of a line the kitchen knows about (stamped, started, or any pre-stamp KOT) needs `voidAfterKot` (MANAGER+) or a valid approval offline (`OFFLINE_ACTION_NOT_ALLOWED`); a line served on the server is refused. Cancelling a whole order that went to the kitchen or has a payment needs MANAGER+ offline. Status and KDS replays are monotonic (no-op `replayed`).
- **Payments (F2), online too.** `payments.idempotency_hash`: a reused key replays the stored payment (`idempotentReplay: true`, the order's balance now, no second drawer entry or invoice number); another body → 409 `IDEMPOTENCY_KEY_REUSED`; a lost race replays the winner. A row from before the fingerprint (no hash) or a deleted payment keeps the old plain 409, so an old key never reads back someone else's payment.
- **Response.** `{ results: [{ id, outcome, code?, message?, refs?, server?, flags?, attempts?, stuck? }], cursor }`; `cursor` is the change-feed head after the batch. Rejection messages come from the service's own (customer-safe) message, capped at 300 chars.
- **Retention.** `sync_commands` and failures 30 days (nightly 03:40). `anonymizeUser` redacts `sync_commands.actor_user_id`.
- **Tests.** `sync.service.spec.ts` (every kind applied/replayed/rejected, §4 rows, chain, grant, actor, deferral, poison, races) on the in-memory money db with real signatures (`test/helpers/fake-sync-env.ts`); `sync-fuzz.spec.ts` (1 000 random sessions: batching, duplicates, resends, lost responses, injected transaction failures, reordered batches, menu changes; invariants: one row per command, one order/payment per applied command, every line once, totals and balances consistent, answers stable); domain `offline-commands.test.ts`.
- **Not built here:** the review endpoint (`GET …/sync/reviews`, OFF-04), drawer session-at-capture and late cash (OFF-06), `payments.verification` and UPI/card offline (OFF-06), device invoice series (OFF-05b), the hub envelope (`via`, LAN-01), membership-period history (a reactivated member's suspended window is accepted). Order audit-trail entries keep server times; the capture time is on the order (`client_captured_at`), the payment, the KOT entry and every `sync.command_applied` audit row (§13.5 partly).

### 3.11 As built (OFF-03b, 2026-10-15)

- **Statements v2.** `packages/client-core/local-store/statements.json` `version: 2` appends six migrations (append-only, applied by `PRAGMA user_version`, one statement each, so a v1 store upgrades in place and keeps its read cache) and 20 named statements: `seq.get/advance`, `outbox.enqueue/get/unfinished/for_order/mark/set_status/counts/list_review/purge`, `orders_local.put/get/list_open/del/purge`, `refs.get/put/purge`. Tables: `outbox` (`UNIQUE (device_id, seq)`, canonical bytes as a BLOB), `device_seq` (never goes back: `WHERE excluded.seq > seq`), `orders_local`, `local_refs` (only move forward). `print_jobs`, `grant`, `device_pins`, `audit_local` are not tables here: printing is OFF-04, the grant and PINs already live natively (OFF-02c), and local-only facts are captured straight away as `audit.event` commands. The Tauri `ocopus-store` and `@ocopus/capacitor-store` needed no code change (they run whatever the allow-list holds, typed); both compile the same file. A shared suite, `local-store/conformance.json` (every statement, atomic batches, refusals), is replayed by the TS test (Node's SQLite), `cargo test` and the JVM test with identical expected rows.
- **Capture** (`client-core/src/outbox/outbox.ts`, `createOutbox`, `capture(input)`). Per-kind allow-lists mirror the sync DTOs; customer, coupon, points, delivery, app-order and approval-token fields are refused before anything is stored (`OUTBOX_UNSUPPORTED`), offline tenders other than cash too (`OUTBOX_TENDER_UNAVAILABLE`). It mints UUIDv7 ids (command = idempotency key, order, lines, payment), fills each line's `name`/`basePrice` from the cached menu (ignored offline, checked online as always), computes `capturedUnitPrices` and `capturedTotal` with the domain pricing (compared by the server, never trusted), takes `localRef`/`callLabel` (callLabel only for an all-letter device code), computes `dependsOn` (§3.2; **a round also depends on the order's earlier unsynced rounds**, so the server's line order equals the device's: bill and KOT order, and the paisa the tax allocation puts on the last line), takes the next `seq` and `prevHash`, signs `offlineCommandSigningInput` with the device key (`DeviceKey.sign`: CNG on Windows, Android Keystore; the existing bridges), and writes the command, the seq bump, the local reference and the projection in **one** native `batch`. Captures are serialised by a mutex; a raced seq would fail the batch on the unique constraint. Every capture goes through the outbox, online too (`grantId: 'online'`, default 7).
- **Reducer** (`@ocopus/domain` `offline-reducer.ts`): `applyCommand`, `applyCommands`, `rebaseOrder`, `localOrderFromServer` (an allow-list: no `ORDER_PII_FIELDS`, audit trail or payments), `priceLocalLines` (86'd items still priced, submitted `basePrice` ignored). Rows are the server's order DTO subset plus `localRef`, `callLabel`, `localCommands`. `applyServerOrder` rebases unsynced commands on a server copy; a payment synced after the copy is never re-applied (its effect comes from the server's answer), and once nothing is pending the server's balance and payment status replace the estimate.
- **Replayer** (`replayer.ts`, `createReplayer`). Batches are the unfinished commands **in `seq` order, never skipping one the server hasn't seen** (the server's chain head moves on every command it sees); only seen commands may be held back (stuck, or deferred behind a parent that isn't in the batch). ≤ 50 commands and ≤ 1 MB; the body is the stored canonical bytes joined into `{"commands":[…]}` (sent with an identity `bodySerializer`). Answers: applied/applied_with_flags/replayed → `synced`; deferred → pending; retry → pending, `stuck` when the server says so (or three whole-request 5xx on a one-command batch while the server answered others in the last 5 min); rejected → `needs_review`, or `failed` for device bugs (`IDEMPOTENCY_KEY_REUSED`, `OFFLINE_SEQ_REPLAYED`, `OFFLINE_SIGNATURE_INVALID`, `OFFLINE_ID_CONFLICT`, `OFFLINE_COMMAND_INVALID`). Dependants of a rejected command are sent and come back `DEPENDENCY_REJECTED` (holding them would leave a seq gap the server flags `chain_broken`). Backoff 1 s → 60 s, full jitter; after two failed batches one command at a time until one succeeds; 401 pauses until `resume()`; 403 `DEVICE_REVOKED` stops; `OFFLINE_SYNC_DEVICE_INELIGIBLE` pauses; 426 pauses. Stuck commands are retried at start and hourly. Telemetry carries kind and code only. One replayer per device is the caller's job (`createOutboxRuntime` builds exactly one); it runs in the webview, not in a Rust worker or WorkManager job (NAT-12 adds the background drain).
- **Review hardening (money path, PII, scoping).** Every outbox statement is scoped to business **and** device (a store holding an earlier pairing's rows never mixes two chains; one business's runtime can't touch another's commands); `applyServerOrder` ignores another business's order. The reducer is idempotent per command id and counts a payment once per `paymentId`; a server copy that lists its payments (HTTP read, socket) dedupes by id, one that doesn't (a feed row) marks the row `summary.moneyUncertain` instead of guessing ("checking payment" in OFF-04). A server copy's re-price keeps its discount type/value, redeemed points, service-charge rate and delivery fee. Capture refuses nested customer fields, unknown modifier/option keys, free text over its limit or containing a phone number or email (reasons ≤ 120, note and special instructions ≤ 200), percentages over 100, cash received under the amount, and order types other than dine-in/takeaway; with `capsFor` it refuses a person without `orders` and a tender their grant doesn't list. Stored results keep only the known `refs`/`server` keys and known flags; `onRejected` gets ids and a code, never the payload. Only rejected or failed commands can be discarded (a stuck one may have been committed). A single command the server refuses as `OFFLINE_BATCH_INVALID` is parked `failed` instead of blocking the outbox.
- **Echo suppression** (`echo.ts`): a change-feed row or socket order event about an order this device just synced, whose `updatedAt`/version falls inside that batch's round trip (± 3 s, skew-adjusted) and whose figures match the sync answer, is an echo (`isEcho`, `filter`); memory only, 5 min.
- **API for OFF-04**: `createOutboxRuntime({ bridge, businessId, deviceId, deviceKey, transport: createSyncTransport(staffClient), context, clock, refs })` → `{ capture, status (Svelte store: state, pending, stuck, needsReview, failed, oldestPendingAt, lastSyncAt, cursor), outbox (order, openOrders, review, discard, applyServerOrder, purge), replayer (kick, resume, retryStuck, setOnline), echo }`. Nothing in `apps/web` calls it yet; the transport still refuses writes offline and the browser/PWA never builds one (W11).
- **Tests.** Domain `offline-reducer.test.ts`; client-core `outbox.test.ts` (capture, deps, refusals, crash inside the capture transaction, concurrency, batching, bytes verbatim, review, 401/403/426, backoff and shrink, deferral and stuck, lost responses, restart mid-drain, rebase, echo) and `outbox-property.test.ts` (fast-check: random captures, chaos, restarts, server deferrals/poison/rejections → nothing lost, one effect per command, chain unbroken, bytes verbatim) against an in-process model of the OFF-03a server; `native-store.test.ts` replays the shared suite. **End to end:** `apps/api/src/modules/sync/sync-outbox-fuzz.spec.ts` drives the real client outbox (P-256 WebCrypto signatures, the shared statements on SQLite) against the **real** OFF-03a `SyncService`/`OrderService`/`PaymentService` on the in-memory money db, with network errors, lost responses, 5xx mid-transaction, 401s, kills mid-batch with restarts, menu edits and 86s (1 000 iterations in the unit run, `SYNC_OUTBOX_FUZZ_ITERATIONS=10000` nightly; invariants include device ↔ server price parity when nothing was re-priced). `apps/api/test/offline-outbox.e2e-spec.ts` (opt-in, a running API on `pos_test`) pairs a shared device, signs in on it, gets a grant, captures create → round → KOT → cash and replays it with a kill after the first batch.
- **Not built here:** the POS/KDS flows and screens using it (OFF-04), `print_jobs`, uploading PIN lockouts as `audit.event` (the native PIN code doesn't capture yet), a background drain when the app is killed (NAT-12 WorkManager / a Rust worker), wipe rules that keep unsynced commands on revoke (§13.3; the native `wipe` still deletes the file), inline application of change-feed `data` to the read cache.

### 3.12 As built (OFF-04, 2026-10-15)

- **Where it runs.** `$lib/offline/outbox.svelte.ts` builds exactly one `createOutboxRuntime` per business on a device paired as shared to it, in the Windows and Android apps only (W11); the SPA built for Playwright (`VITE_E2E_PIN_BRIDGE=1`) uses a sql.js test double of the native store running the same `statements.json` (`e2e-store-bridge.ts`, never in a normal build). The device key is the bearer transport's own (`deviceKeyStore()`); the replayer's client has no sign-in redirect (a 401 pauses it).
- **Offline = the server doesn't answer**, not `navigator.onLine`: a restaurant's Wi-Fi stays up when its internet drops. `reachability.svelte.ts` records every API answer or network failure in the app's transport and probes `GET /health/live` every 8 s while unreachable. The outbox's own `POST …/sync/commands` is exempt from the read-only write guard.
- **One path? Not online (decision).** Online the till keeps its direct calls (server quotes, customers, coupons, points, app orders, card/UPI and the payment panel), which the sync path refuses (`OUTBOX_UNSUPPORTED`); a sale goes through the outbox when the server can't be reached **and** `canWriteOffline()` is true, and anything later on an order that still has unsent commands goes through it too (online rules, `grantId: 'online'`), so the server sees an order's commands in order. Default 7 is therefore partly deferred: switching the whole online till to the outbox belongs with OFF-06, when the outbox can carry the other tenders.
- **Pricing offline.** New `GET /business/:id/sync/pricing` (STAFF+, feature `pos`): the tax context, regime default rate, flat rate and service-charge rate `createOrder` would use with no customer; kept in the device scope beside the grant (`offline-pricing`) and combined with the saved raw menu into the reducer's context (`offlineReducerContext`). The till shows that estimate as the bill; the server re-prices at sync.
- **Device codes.** The first grant gives the device its code (`devices.series_code`): one letter while any is free, never C/D (credit/debit notes), H (hub), I or O, then two letters; letters only, so call labels (`A12`) never collide across tills. `localRef` is `A-0042`.
- **POS flows** (`PosRegister`, `offline-till.ts`, `OfflineCashPanel`, `OfflineOrdersPanel`, `OfflineOrderDialog`): dine-in create on a table with the KOT printed at the till (default 19; KOTs go to this device's kitchen printers through `@ocopus/print`, routed by the saved kitchen stations; whatever no printer takes goes to the browser print), takeaway create + cash, rounds on this till's orders or orders saved before the outage (a confirm "Another till may be changing this order" when it isn't this till's, default 11), void with the server's reason list (+ VOID slip when the kitchen had the line; after the KOT it needs the grant's `voidAfterKot`), discount within the person's offline caps (≤ 20 % for STAFF), cash (only when the grant lists it), complete (when settled) and cancel (unpaid and nothing to the kitchen: anyone; otherwise MANAGER+). Customers, coupons, points and app orders stay online only, with the reason on the ticket. After the grant expires (default 10) only KOT reprints, KDS bumps and syncing work. The provisional bill (`provisionalBillData` → `TillPrinter.printBill`) says "BILL - NOT A TAX INVOICE", carries the reference, no GSTIN and no invoice number, and reprints marked REVISED after a void.
- **KDS.** Offline, item bumps are `kds.itemStatus` commands (forward only; "back" waits for the connection), "complete" marks the order ready, and a KOT reprint prints at the device. Tickets act on the saved board (adopted into the projection).
- **Indicator and sync sheet** (`SyncIndicator`, `SyncSheet`, `syncIndicator()` in client-core): Online / Sending n… / Offline · n to send · until Thu 14:00 / Connect before 14:00 / Offline billing stopped / Device removed / Sign in to send, with a badge for rejected, failed and stuck commands. The sheet lists what's waiting, the last send, and each refused or stuck command in plain words; discard is MANAGER+ (role in the grant offline, the business role online), confirmed and uploaded as `audit.event`. "Edit and resend" is not built (discard and re-take).
- **Manager review (BE-OFF-09).** `GET /business/:id/sync/reviews?status=open|resolved&days=` (MANAGER+, feature `pos`): flagged orders newest first (30 days, 1 000 scanned, 200 answered) with device, actor, capture time, total, flags, figures from the audit `notes` (numbers only), the devices' chain state and stuck commands; `POST …/sync/reviews/:orderId/resolve { flags }` merges acknowledged flags into `orders.offline_reviewed_flags` (+ `_at`, `_by`, audited `sync.review_resolved`); a flag added later re-opens the order. Web: Orders › Offline review (tab with the open count), grouped by till and day, plain rows. UI capabilities `orders.offlineReview(.resolve)`, `pos.offlineSync`.
- **Ready for offline** (`readiness.svelte.ts`): whenever a business opens online in the app (and on reconnect), every class-A family the offline till, KDS, tables and captain read (menu, favourites, POS tables, open orders, stock states, kitchen stations, the KDS board, the floor) is saved in the background through `persisted()` (projection, role, buster, boot gate), one at a time at idle priority, only what the caller's capabilities allow; an app update that emptied the cache refills on the next online start. Account › This device › Saved data says "Ready for offline · saved 14:02" or "Not ready — connect once to save the menu"; the till offline with nothing saved says so instead of "Can't reach the server".
- **OFF-03b gaps closed.** PIN lockouts are uploaded as `audit.event` (`pin_lockout`, queued until the outbox runs); signing out with unsent commands asks first (they stay and send at the next sign-in); removing this till in Settings › Devices with unsent commands needs an explicit "lose them"; the native stores' `wipe` (Tauri `store_wipe`, Capacitor `wipe`) refuses with `STORE_UNSYNCED` unless told to discard. The capture now refuses a void reason outside `ORDER_ITEM_CANCEL_REASONS` (the server's enum; a free-text reason was stored and refused at sync).
- **Found by the drill:** the price book (`menu_revisions.published_at`) and the tax history were stamped with the database session's local time (`DEFAULT CURRENT_TIMESTAMP` into `TIMESTAMP(3)`), so on a non-UTC database no captured price was ever honoured. Both writers now stamp UTC (migration `20261119110000_offline_utc_timestamps` redefines the settings trigger).
- **Acceptance.** `apps/api/test/offline-drill.e2e-spec.ts` (opt-in, the real API on `pos_test`) runs §12.5 with two tills through the client-core outbox over real HTTP: 10 online orders, 150 offline orders with 2–3 rounds, KOTs, 39 voids (10 after the KOT, each a VOID slip), 20 discounts (5 above 20 % on a manager's caps), cash and completion, a round on a pre-outage order; online during the outage three price changes (up, down, deleted), two 86s, a table out of service and a merge; two kills and restarts per till, a clock set back (the gate refuses); then both drain at once: 993 commands in ~9 s, 0 lost, 0 duplicates, 0 rejected, every flag in the review, no 429, no broken chain. Playwright (`tests/e2e/offline-04.spec.ts`, @spa) and the Tauri WebDriver run cover the UI.
- **Not built here:** offline card/UPI (OFF-06), offline manager approval (OFF-07), "Edit and resend", the KDS seeing another till's offline orders (LAN-02), menu photos inside the apps (READ-10), heartbeat `outboxPending` for other devices' unsent counts (OFF-06).

---

## 4. Conflicts (Q2)

### 4.1 Price or menu changed while offline (W4)

| Option | Effect | Problem |
|---|---|---|
| a. Re-price at sync, write off increases on paid orders (D15) | Server total = today's menu | A price **decrease** online during the outage makes a paid offline order look over-paid → `refundRequired`. The printed bill and the server total disagree in both directions. |
| b. Trust the device's prices | Totals match the bill | A tampered device sets any price. Breaks the money-path rule. |
| c. Cap the difference (±₹1 / 1 %) | Small diffs vanish | Arbitrary; larger diffs still need (a). |
| **d. Honour verified prices (chosen)** | The server prices each line from the menu **revision the device cites**, if that revision really existed and was current recently; else (a). | Needs a price book. |

Design:

- **Price book.** New table `menu_revisions (restaurant_id, revision, published_at, pricing jsonb)`: per item and option, `price`, `taxRate/taxCode`, `isAvailable`, name. Written in the same transaction that bumps `menu.revision` (BE-READ-02 writers). Kept **30 days**. Size ≈ the gzip menu (17 KB for 149 items, read-layer §16a).
- **Rule at replay** for each line of `order.create`/`order.addItems`:
  1. The command's `menuRevision` R exists in the price book, and R was the current revision at some moment in `[capturedAt − grant window, capturedAt]` (R's `published_at` ≤ `capturedAt`, and the next revision's `published_at` > `grant.iat` of the grant used). That means the device could honestly have had R.
  2. `capturedUnitPrices[i]` equals R's price for that item + options (ε ₹0.01).
  3. Both hold → the line is priced **from R** (name, price, tax rate). No flag if R is still current; flag `priced_from_offline_menu` otherwise (informational, no action).
  4. Either fails → price from the current menu, flag `repriced` with both figures. If the order is already paid at the device total, the difference becomes an audited `offline_price_adjustment` discount line (D15's mechanism, now only the fallback). It's never charged to the guest.
- The `basePrice`-mismatch refusal (F3) is skipped on the sync path because the server, not the client, now chooses the price source.
- **Tax rates** come from R too, unless the business's tax settings version changed between R and now, in which case the server uses the settings in force at `capturedAt` (tax settings get the same 30-day history row on every save: `tax_settings_history`). A rate is a legal fact of the supply date. **CA — confirm** that the rate at capture time (supply time) is the right one for an invoice issued at sync.

**default — confirm:** honour verified prices (d) instead of D15's re-price-and-write-off.

### 4.2 Item 86'd, deleted or stock-out

| Server state at replay | Rule | Flag |
|---|---|---|
| Stock-out (`ITEM_OUT_OF_STOCK`, overridable) | Replay sets `stockOverride` with reason `offline`; the ledger records an oversell | `oversold` (daily report, Tauri D16) |
| `isAvailable: false` (86'd by hand) | Sync path passes `allowUnavailable` for lines captured offline. The kitchen may already have cooked it. | `sold_while_unavailable` |
| Item or option deleted | Priced and named from the price book revision R; no stock consumption for it | `item_deleted` (manager review) |
| Not in R either (tampered or > 30 days) | `rejected` `ORDER_ITEM_INVALID` → device review: replace the item or discard | — |

### 4.3 Tables

- Seat on create: no conflict (F5). A table may end up with orders from two devices; the floor shows both, as it does online.
- Table set `out_of_service`/`maintenance` online during the outage: the sync path stores the order **without seating** and flags `table_unseatable`; the manager picks a table or leaves it.
- Transfer and merge are not offline without a hub (§2.2).

### 4.4 Orders edited on two devices

- Without a hub, a device may add rounds only to (a) orders it created, or (b) orders cached before the outage, after a confirm "Another till may be changing this order" if `orders_local.lastDeviceId` isn't this device. **default — confirm**
- All replays serialise in `withLockedOrder`. Adds commute. Voids of an already-cancelled line → `replayed` (same end state). A round on an order completed elsewhere → `rejected`, review offers "Create a new order for these items" (one tap, new command, same table).
- Order **merged** online during the outage: new column `orders.merged_into_order_id`; `addItems`/`kot`/`payment` on a merged source are redirected to the target and flagged `redirected_to_merged_order`.

### 4.5 Void after print

- Allowed offline with a reason (`CancelItemDto.reason`), MANAGER on the device or offline approval (§9). The till prints a **VOID** slip to the station printer.
- Server re-check: a line already `served` on the server (bumped by a KDS online) → `rejected`, review "Line was served before the void".
- If the provisional bill was already printed, the device reprints it marked "Revised". Under W7 nothing numbered is cancelled, because the tax invoice doesn't exist yet. (Under OFF-05b, a void after a numbered invoice is a Table 13 cancellation, never a reused number.)

### 4.6 KDS status

Item status is monotonic: `pending < preparing < ready < served`. Replay applies `max(server, command)`; a regression is ignored and reported `replayed`. Server `completed`/`cancelled` wins.

### 4.7 Staff deactivated while offline

- The device keeps letting them unlock until the grant expires or the device reaches the cloud or hub (§6.5).
- At replay the server checks the actor **was an active member with a sufficient role at `capturedAt`** (new `business_users.deactivated_at`, plus the role-change audit). True → applied (the sale happened while they were allowed). False → `rejected` `OFFLINE_ACTOR_NOT_MEMBER`; a manager can "Adopt" the command in review (re-signed under the manager, flagged).

### 4.8 Flags and the manager review queue

`orders.offline_flags text[]` + `GET /business/:id/sync/reviews` (MANAGER+). Flags: `repriced`, `priced_from_offline_menu`, `oversold`, `sold_while_unavailable`, `item_deleted`, `table_unseatable`, `redirected_to_merged_order`, `discount_over_offline_cap`, `late_cash`, `upi_unverified`, `chain_broken`, `clock_suspect`. Each review item: order, device, actor, captured time, what happened, actions (Acknowledge, Fix table, Confirm UPI, Write off). Device-side reviews (rejected commands) are separate (§12.3).

---

## 5. Change log and feed (Q3)

### 5.1 What it replaces

The read layer persists the menu, tables, open orders, stations and KDS boards per family and refetches volatile families on reconnect (§16b). That works for minutes. For a till offline for hours, or a hub replica, refetching every open order is wasteful, and it can't tell the device which of **its** orders changed. The feed fixes that.

**BE-OFF-01 (monolithic POS snapshot) is dropped.** The per-family reads plus the grant kit (§6.2) cover cold starts. **default — confirm**

### 5.2 Table and writes (BE-OFF-02)

```sql
CREATE TABLE change_log (
  id          bigserial PRIMARY KEY,
  restaurant_id uuid NOT NULL,
  xid         xid8 NOT NULL DEFAULT pg_current_xact_id(),
  entity      text NOT NULL,      -- order | table | floor | menu | stock | settings | member
  entity_id   text NOT NULL,
  op          text NOT NULL,      -- upsert | delete
  version     bigint NOT NULL,    -- order.updatedAt epoch ms, menu.revision, …
  created_at  timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX ON change_log (restaurant_id, id);
```

- Written **inside the same transaction** as the change, by a small helper `recordChange(tx, …)` called from `withLockedOrder` callers, `createOrderTx`, table session changes, `saveMenuData`, stock state changes, `bumpSettingsVersions`, `TeamService` member changes.
- Pruned after **7 days** by a nightly job.

### 5.3 Reading safely (the commit-order problem)

`bigserial` ids are taken before commit. A reader that sees id 105 committed may later find id 104 committing. A naive `id > cursor` skips 104 forever.

- Fix: the feed returns only rows whose `xid < pg_snapshot_xmin(pg_current_snapshot())`, i.e. from transactions that are no longer in flight. Rows behind an open transaction wait for the next read (milliseconds). This is the standard transactional-outbox read.
- Cursor = the last returned `id`, opaque to the client (base64 `{id}`).

### 5.4 Endpoint

`GET /business/:businessId/pos/changes?since=<cursor>&limit=500` (STAFF+, `private, no-store`, feature `pos`):

```ts
{ cursor: string; more: boolean;
  changes: Array<{ entity; entityId; op; version; data?: unknown }> }
```

- Changes are coalesced per `(entity, entityId)` to the latest version within the page.
- `data` is **inlined** for `order` (through `toPersistedOrder`, role-filtered: no money aggregates for STAFF), `table` (`toPersistedTable`) and `stock`. For `menu`, `floor`, `settings`, `member` only the version is sent; the client refetches that family (existing read-layer code).
- `since` older than the oldest kept row → **410 `CHANGES_CURSOR_EXPIRED`**; the client refetches all families (today's catch-up) and takes the new cursor.

### 5.5 `sync-state` extension

`GET …/sync-state` gains `changes: { cursor, minCursor }`. The reconcile step (read-layer §5.3) switches from "refetch volatile families" to "apply `changes?since`" when the stored cursor is ≥ `minCursor`. Socket events still trigger a coalesced feed read (≤ 1 per 500 ms). The batch response also returns a cursor, so a device's own writes don't echo as refetches (read-layer §11.6).

---

## 6. Offline grant and staff unlock (Q4)

### 6.1 Per device, not per user

The Tauri sketch issued a grant per user. On a shared till, many staff use one device, and the useful question offline is "may *this* person do *this* on *this* device". So:

- One grant per **shared device and business**, refreshed on every online contact.
- It lists the staff allowed to unlock on that device and their offline limits.
- Staff unlock locally with a **device PIN** they set on that device while online. The PIN never leaves the device.

### 6.2 Contents (BE-TAURI-04: `POST /devices/:deviceId/offline-grant`)

Compact JWS, `alg: EdDSA`, `kid`:

```ts
{
  iss: 'luna', typ: 'offline-grant+v1',
  jti: string,                     // grant id, cited by commands
  sub: deviceId, bid: businessId,
  iat, nbf, exp,                   // exp = iat + window
  srv: string,                     // server time at issue (clock anchor)
  deviceCode: 'A1',                // 2 chars, from devices.series_code (§7.1)
  tz: 'Asia/Kolkata', fyStart: 4,
  menuRevision: number, taxVersion: number,
  staff: Array<{ uid; name; role; caps: OfflineCaps }>,
  device: { mode: 'counter' | 'captain' | 'kitchen' },
  limits: { cashPerPeriod: 50000, upiPerTxn: 10000, discountPctMax: 20, ... }
}

interface OfflineCaps {
  orders: boolean; voidAfterKot: boolean; discountPct: number;
  tenders: Array<'cash' | 'card_terminal' | 'upi_unverified'>;
  approveOffline: boolean;          // may approve others (§9)
  approveMaxPct: number; approveMaxAmount: number;
}
```

- `staff` = active members of this business, STAFF/MANAGER/OWNER/FRANCHISE_OWNER, who have a device PIN registered on this device (`device_pin_users (device_id, user_id, set_at)` on the server: it records *that* a PIN exists, never the PIN).
- `caps` derive from role + the business's offline settings (§12.6). STAFF get no `approveOffline`.
- No email, phone or customer data. Display names only.

### 6.3 Signing

- Server key: Ed25519, private key in the secrets manager (`OFFLINE_GRANT_SIGNING_KEY`), `kid`-tagged. Rotation: publish the new public key a release ahead; `GET /devices/grant-keys` returns the active set; apps also ship the current keys.
- Why sign at all: (1) a cashier with Windows admin rights who edits the SQLCipher store (if they get the key) can't extend `exp` or add roles: the app verifies the signature with pinned keys; (2) the hub verifies tills' grants; (3) the server checks `grantId` on replay.

### 6.4 Window

- Default **72 h**, configurable per business **24 h – 5 days** (Tauri D4 stands). **default — confirm**
- Refreshed on every online start and hourly while online (sliding).
- **Clock rules on the device:**
  - `now` = device clock, but never earlier than the stored **high-water mark** (the latest time ever seen from the server or the device). A clock set backwards → offline writes stop with "The device clock changed. Connect to continue."
  - Expiry is checked against `max(device clock, highWater)`.
  - Commands record `skewMs` and `highWater`; the server flags `clock_suspect` when `capturedAt` is outside `[grant.iat − 10 min, exp + 10 min]`.
- Past `exp`: the POS stops new orders. KOT reprints, KDS bumps on existing orders and **syncing** stay allowed. **default — confirm**

### 6.5 Device PINs on shared devices

- Set: online, signed in with the full credential, on that device. 6 digits (4 is too weak for an offline hash). `isWeakPin` from `@ocopus/domain` applies. **default — confirm**
- Stored: Argon2id hash (m = 64 MiB, t = 3) in `device_pins`, in SQLCipher. 5 wrong tries → 15 min lock, then the user must sign in online. Lockouts are `audit.event` commands.
- Unlock offline: PIN → the local session is that user with that grant entry's caps. Switching user keeps the device's data (Tauri §3.3 step 7).
- Personal devices: no grant, no PIN (native brief §4.3).

### 6.6 Revocation

| Event | Effect | Bound while offline |
|---|---|---|
| Device revoked / wipe requested | Next contact: stop, drain the outbox (unless "discard"), wipe (§13.3) | grant `exp` |
| Staff removed or demoted | Next grant omits or narrows them; `member:changed` on the socket clears their PIN locally at once | grant `exp`; replay checks role at `capturedAt` (§4.7) |
| Business suspended | Next contact: writes stop; the outbox still drains (the server accepts sync from a suspended business for already-captured sales) | grant `exp` |
| Emergency (stolen device) | Owner revokes; the hub (if any) receives revocations while online and refuses that device on the LAN | until it reaches the cloud or hub |

### 6.7 As built (OFF-02b, 2026-10-15)

- Routes: `POST /devices/:deviceId/offline-grant` and `PUT|DELETE /devices/:deviceId/pin-users/me` need the device signature **and** a session created on that device; `GET /devices/grant-keys` is public (JWK-shaped Ed25519 keys, `active` flag). `GET|PUT /business/:businessId/offline/settings`: MANAGER+ read, owners write (the caps bound what a manager may approve).
- Settings live in `settings.offline` (section `offline`, versioned, so the change feed carries `settings/offline`). Stored values out of range are clamped, never loosened to a default. A business whose currency isn't INR starts with offline **off** and without `upi_unverified` (the default caps are rupees).
- Caps add `discountMaxAmount`: a MANAGER+ discount above 20 % on their own is held to the same limits as an approval (≤ `approveMaxPct`, ≤ `approveMaxPerOrder` per order, counted against `approvePerPeriod`). Any approval limit set to 0 turns `approveOffline` off. Percentages are of the subtotal before tax, as online.
- Every issued grant is kept in `offline_grants` (id = `jti`, the exact signed claims) for 30 days past expiry, so OFF-03a can check a command's `grantId` and caps. Account erasure removes the person's PIN registrations and their name from kept grants.
- Signing key: `OFFLINE_GRANT_SIGNING_KEY` (secret, `<kid>:<base64 PKCS#8>`), `OFFLINE_GRANT_VERIFY_KEYS` (public, next and retiring keys). Unset outside production = a throwaway key per process; unset in production = 503 `OFFLINE_GRANT_UNAVAILABLE`.
- `@ocopus/domain` holds the claim types, caps, canonical encoding and `verifyOfflineGrant` (WebCrypto Ed25519) for OFF-02c.

### 6.8 As built (OFF-02c, 2026-10-15)

- **Feed reconcile.** A reconnect reads `pos/changes` from the device's cursor (kept per business in the read cache, taken from `sync-state.changes.cursor` at boot and after every catch-up) and refetches only the families the feed names (`planFromChanges`); a quiet outage costs one feed read. A cursor below `minCursor` or a 410 falls back to refetching every volatile family and restarts from the `sync-state` cursor read before the refetch. Inline `data` isn't applied yet (the family is refetched).
- **Grant.** Fetched on every online start of a shared device in the app and hourly; each answer's `serverTime` re-anchors the clock. Verified before it is stored, with the build's pinned keys (`PUBLIC_OFFLINE_GRANT_KEYS`, `kid:x` list) when set, else the published `grant-keys`; stored in the device scope of the local store (SQLCipher in the apps), re-verified against the high-water clock every minute and on every unlock. `OFFLINE_GRANT_DISABLED`, `OFFLINE_GRANT_DEVICE_INELIGIBLE`, `DEVICE_REVOKED`, `BUSINESS_SUSPENDED` remove the stored grant; an unreachable API or a role refusal keeps it.
- **PINs.** Native in both shells (Rust `session.rs`, Kotlin `OfflineVault` + Bouncy Castle Argon2id, Keystore-sealed prefs), one per person, 6 digits, `isWeakPin` refused, Argon2id m = 64 MiB t = 3, 5 wrong → that PIN locked 15 min (no sign-out), removed on sign-out unless "keep" was ticked (the server registration is dropped first), all removed on unpair. The TAURI-04 single PIN is dropped on upgrade. The lock screen lists the people in the grant with a PIN here; anyone may unlock offline, but the native side hands the session token only to the person signed in (`OTHER_USER` otherwise), so a switched user never acts online as someone else; they sign in with their own password to go online. PIN lockouts are not yet uploaded as `audit.event` (OFF-03b).
- **Clock.** High-water mark in device-clock terms plus the last server offset; a step back of more than 5 minutes (cumulative) sets `back` until the next server contact; grant expiry uses `max(device, highWater) + offset`.
- **Gate.** `canWriteOffline()` in client-core beside `canReadOffline()`: native shell, shared device, verified grant for this device and business, not expired, clock not back, someone unlocked who is in the grant with `orders`. The banner shows the state ("unlocked until …", "The device clock changed", "Offline billing stopped", "Unlock with PIN"); write controls stay disabled and the transport still refuses writes offline until OFF-03a/b wire the outbox.
- **Settings › Offline** (owners write, managers read) and **This device › Your PIN** (`/device/offline-pin`, the apps only).
- **Not built here:** `member:changed` clearing a removed person's PIN locally (the next grant drops them, and the gate requires grant membership), the hub, the outbox.

### 6.9 As built (OFF-04b, 2026-10-16): owners' and managers' own devices

- **Grant.** `POST /devices/:deviceId/offline-grant` takes `{ businessId }` from a **personal** device (a shared device sends `{}`; its business is its pairing). Issued only when: the request is signed by that device and the device is registered to the caller (`device.userId`), the session was made on it (no support session), the app build header `x-ocopus-client` names a native channel (`desktop`/`android`/`ios`; defence in depth beside the client gate, the browser and the PWA never ask), the caller's **fresh** membership in that business is MANAGER+ (`isPersonalOfflineRole`), the business is usable and has offline on. The grant lists only that person with their role's caps, `deviceCode: null` (codes are per business; a personal device serves several), `device.mode: 'counter'`, the same window, limits, signing and stored claims. STAFF get `OFFLINE_ROLE_INELIGIBLE`; a demotion takes effect on the next grant.
- **No device PIN registration** for personal devices: the person is in the grant by being the device's owner; the PIN is their own device PIN (OFF-02c), set online in This device › Your PIN, and the gate still needs it unlocked.
- **Franchise-only access** (no member row in the business) gets no personal grant: replay checks membership against the member row, so every offline sale would be rejected at sync.
- **Replay.** `POST …/sync/commands` accepts a personal device only for its owner's session (`device.userId === session.user.id`), in a business the guards already checked, and only if a grant was ever issued to that person for that device and business (a STAFF member's phone never was; a manager demoted since still drains what they took, because replay checks the role at capture). Online-captured commands (`grantId: 'online'`) from a personal device need MANAGER+. Every command is still checked against the grant it cites (issued to this device for this business), its actor in that grant, caps, tenders, expiry and review, exactly as for a till.
- **Chain.** A personal device keeps one sequence across the businesses it sells for, so its chain is checked device-wide (`checkChain(…, deviceWide)`, `recordChainVerdict({ deviceWide })`: the `device_sync_state` row follows the device and records the business it last synced for; neighbours may be another business's commands of the same device, read for seq and hashes only). No false `chain_broken` when an owner sells for two outlets. Offline review lists a personal device once it has synced for the business, without its account-wide `lastSeenAt`.
- **Client.** `$lib/offline/device.svelte.ts` picks the device that may sell offline: the shared pairing, else the person's own registered device when their role here is MANAGER+. The write gate (`canWriteOffline({ personal })`), the outbox, the pricing kit and readiness use it. A personal device's grant is cleared for a business where the person's known role isn't MANAGER+ (an unknown role leaves it; other businesses' grants stay). Readiness adds the business figures (read-layer-brief §3.4) on personal devices only; a shared till's readiness is unchanged.
- **Unsent sales** stay in the device store through sign-out (as on a till); the sign-out warning says they send when *you* sign in here again. Another person signing in on the same phone can't upload them (the uploader rule). Each business's unsent count is remembered on the device (`offline-unsent`): a demoted manager's phone keeps a **drain-only** outbox (no new captures, `offlineOutbox.capturing` false), and while business B is open, business A's unsent sales keep sending through a drain-only runtime of their own.
- **Not built:** the drawer-close warning lists shared tills only (personal devices don't report `outboxPending`); the Android background drain (NAT-12) is configured for the open business only (other businesses drain while the app is open); orders from a personal device carry no local reference or call label (`#7F3A`, the end of the order id, until the server numbers them).

---

## 7. Numbering and GST (Q5)

### 7.1 Order references and call numbers

| Number | Online | Offline |
|---|---|---|
| Order number (`ORD-…`) | server | server, at sync |
| Daily call number (`dailyNumber`) | server, unique per business day | server, at sync (reports) |
| **Local reference** | — | `{deviceCode}-{seq4}` per business day, e.g. `A1-0042`; printed on KOT and provisional bill; stored as `orders.offline_ref`, searchable |
| **Call label** (what the guest hears) | `dailyNumber` | `{letter}{n}`, e.g. `A12`, device-prefixed so two tills never call the same number; stored `orders.call_label`; screens prefer it over `dailyNumber` when present |

`deviceCode` reuses `devices.series_code` (`char(2)`, unique per business, never reused), assigned when a device first gets offline writes. Letters `C` and `D` are never used as the first character (they mark credit/debit notes, `GST_SERIES_MARK`).

### 7.2 The law in short (all **CA — confirm**)

- **Rule 46(b):** a consecutive serial number, ≤ 16 characters, letters/digits/`-`/`/`, one or multiple series, unique for a financial year [25].
- **Rule 47:** for a taxable supply of **services**, the invoice is issued **within 30 days** of the supply [41][42]. Restaurant service (food as part of a service, Schedule II para 6(b)) is a supply of services. Late issue is interest exposure, not invalidity (secondary source) [43].
- **Section 31(3)(b) + Rule 46 fourth proviso:** below ₹200 to an unregistered buyer who doesn't ask for an invoice, a consolidated tax invoice may be issued at the close of each day [44].
- **GSTR-1 Table 13** (documents issued, per series: from, to, total, cancelled, net) is mandatory from the May 2025 period [29][40].
- **E-invoicing (IRN):** B2B only, AATO above ₹5 cr [27]; for AATO ≥ ₹10 cr an IRN must be obtained within 30 days of the invoice date (from 1 April 2025) [28].
- A composition-scheme outlet issues **bills of supply** under the same series rules.

### 7.3 Options

| Option | How | For | Against |
|---|---|---|---|
| **A. Provisional bill offline, tax invoice numbered by the cloud at sync (chosen default)** | The device prints "Bill — not a tax invoice — A1-0042". At sync, the order is paid and numbered in the **main series** by today's code (F9). The invoice is available to reprint, and on the order tracking link. | No device series, no lost-device gaps, Table 13 unchanged (one series), works on Android, works with the hub, uses code already built. Rule 47 gives 30 days; the grant window is ≤ 5 days. | The guest leaves with a provisional bill. A guest who asks for a tax invoice during an outage gets it later. Interest exposure if issue after supply counts as late (it shouldn't within 30 days). |
| B. Per-device series assigned at payment offline (Tauri D8) | Each device numbers from its own series. | The guest gets a final tax invoice at once. | Series per device per FY in Table 13; lost-device unused ranges; clock and FY-boundary rules on the device; Tauri-only (D7); hub series too. |
| C. Hybrid: A by default, B where the CA requires a tax invoice at the time of payment | | Covers both answers | Two paths |

**Recommendation: A**, with B built only if the CA says a tax invoice must be handed over at payment for restaurant service (OFF-05b, conditional). **CA — confirm** (this is the central question). **Changes D8/D10.**

### 7.4 Details of option A

- **Invoice date** = the sync (issue) date; the order keeps `client_captured_at` as the supply time, printed on the invoice as "Date of supply". **CA — confirm**
- **FY boundary:** supply on 31 March offline, synced on 1 April → numbered in the **new** FY's series (issue date), supply date shown. **CA — confirm** (alternative: number in the old FY's series; possible because the counter is per FY, but then old-FY numbers are issued after new-FY ones).
- **Below ₹200:** no special handling; every paid order still gets an invoice number (we don't use consolidated daily invoices).
- **Voids before sync:** nothing numbered exists, so nothing is cancelled in Table 13.
- **Reprint:** the receipt screen and the tracking link show the tax invoice once synced; the provisional bill says "Your tax invoice will be available at <tracking URL> or at the counter".
- **Hub:** the hub prints provisional bills too; it never numbers.

### 7.4a As built (OFF-05a, 2026-10-16)

- **Invoice date and number.** Unchanged path (F9): the payment that settles an order numbers it in its own transaction, so an offline sale is dated and numbered **at sync**, in the series of the FY it is issued in, read in the business time zone (`assignInvoiceNumberInTx`; 00:10 IST on 1 April is the new FY while UTC still says 31 March). Tested at the boundary: captured 23:30 IST 31 March, synced 00:10 IST 1 April → `INV2728/000001`, the old year's counter untouched.
- **Time of supply** (§18.2a item 2a). New column `orders.supplied_at`, stamped beside `invoiced_at` whenever an order is invoiced (staff payment, split, self-report confirm, gateway settlement, recompute): the earliest device capture time (`payments.client_captured_at`) of a received payment on the order, when it is earlier than the invoice; null otherwise (every online sale, and an offline order paid online after it synced). A payment stores `client_captured_at` only when it was taken **offline with a trusted clock**: a command captured online through the outbox (`grantId: 'online'`) or flagged `clock_suspect` (captured before the grant's issue − 10 min, or in the future) keeps its capture time in `sync_commands` and the audit row only, so a till clock can't move a sale into an earlier, possibly filed, period. The tax point is `COALESCE(supplied_at, invoiced_at, created_at)` (`INVOICE_TIME_SQL`, `invoiceWindowSql`, `invoiceWindowWhere`): the GST summary and export, GSTR-1 rows, sales analytics and trends, the daily rollup (which marks the supply day too), the accounting export, admin metrics and the report builder all bucket an offline sale in the period the guest paid in. Credit notes are unchanged. `supplied_at` is frozen with the invoice (a later void or re-payment never moves it, as `invoiced_at`). Orders invoiced at creation (zero total, app orders) never get one. The month-boundary case (2b) is not flagged (user decision); that includes a B2B row: a buyer GSTIN attached on the order page after sync puts the row in the supply month's GSTR-1 with the next month's invoice date, which the portal may refuse; B2B is online-only at capture, so this needs a customer attached after an offline sale that crossed a month end. Recorded as a known gap for the CA.
- **Rate** (§18.2a item 3). Already OFF-03a: lines priced from the cited revision carry its tax rate, and the tax settings in force at capture apply when `tax_settings_history` shows a change since. Tested across a change: captured and paid at 18 %, rate cut to 5 % before the sync → invoiced at sync at 18 %, supply = the capture.
- **Printed dates.** The receipt (`GET …/orders/:id/receipt`: `invoicedAt`, `suppliedAt`), the thermal receipt, the web receipt, the device's ESC/POS receipt and the public tracker print "Invoice date" and, when the time of supply (`supplied_at`, the field the books use) falls on another day in the business zone, "Date of supply" (`receiptInvoiceDates` in `@ocopus/print`). An offline order paid online after sync prints no date of supply (its supply is its invoice).
- **Provisional bill.** "BILL - NOT A TAX INVOICE", the reference, and "Not a tax invoice. Your tax invoice will be available at `<tracking URL>` or at the counter." The device mints a random v4 `offline.trackingToken` with each offline `order.create` (`offlineFieldsOf` accepts only a v4); the order's stored `tracking_token` is `tillTrackingToken(businessId, raw)` (SHA-256 bound to the business, UUID-shaped), which the device computes too to print the link (`tillTrackingUrl`), so another business's device copying a printed token can neither claim nor block it (a token already taken in the same business → `OFFLINE_ID_CONFLICT`). The pricing kit carries `trackingBase` (`<first FRONTEND_URL>/order/track/`, null without one; the device prints only an https prefix). The public tracker shows a till order's status and, once invoiced, a **Tax invoice** block (number, invoice date, date of supply, seller legal name, address and GSTIN; only a value that validates as a GSTIN is shown, never a PAN); before sync it says the order appears once the restaurant is back online. A till order's link never offers online payment, a payment report or cancel: the self-report and UPI payment-QR routes refuse `orderSource: pos` (409 `SELF_REPORT_NOT_AVAILABLE`) and online checkout answers "Online payment not available"; feedback stays allowed. The link works until 30 days after the order ends (`ORDER_TRACKING_TTL_DAYS`, then 410 `TRACKING_EXPIRED`), and only the capturing till can reprint it.
- **The token on the device.** An exception to "a tracking token never reaches a device store" (`ORDER_PII_FIELDS`): a server-issued guest token still never does; the raw token a till minted for its own offline `order.create` stays in that device's encrypted outbox and `orders_local` row, is never projected, broadcast or sent to other tills, and opens only status, the invoice and feedback.
- **Compact format from launch (D9, §18.2a item 7).** `COMPACT_INVOICE_FORMAT_FROM = null`: every FY is compact (`INV2627/000123`). The legacy shape survives only behind an explicit cut-over argument (`invoiceNumberFor({ compactFrom })`), for an existing tenant switching at a FY start; there was no env override, and none was added.
- **B2B stays online.** Nothing on the device reads a customer (§13.1); the offline order sheet says the tax invoice and any B2B (GST) invoice come from the order page once the order syncs, where the e-invoice section already requires an invoice number.
- Migration `20261120100000_offline_invoice_at_sync` (additive: one column, one index), applied to `pos_test` and the dev DB, **not** to staging/prod.

### 7.5 E-invoicing offline

- B2B (buyer GSTIN) invoices are **online only** in v1: buyer lookup is a Customer read (encrypted PII path, never on devices). Offline, the cashier prints a provisional bill and issues the B2B invoice after sync from the order page, which also obtains the IRN.
- IRN generation needs a real IRP/GSP integration first (F14). Until then, don't onboard a B2B-heavy outlet above ₹5 cr. **CA — confirm** (unchanged D12).
- Dynamic B2C QR (AATO > ₹500 cr) is out of scope.

### 7.6 Option B design, if the CA requires it (OFF-05b)

- **Format.** The Tauri `A12627/000045` collides with OFF-00's compact main format (`A1` is a legal 2-character prefix). Use the notes' approach instead: `{prefix≤4}{fy4}/{deviceCode}{seq5}`, e.g. `INV2627/A100045` (15). The main series' sequence segment is all digits, notes start `C`/`D`, device codes start with another letter, so the three never collide. Max 16 at a 4-character prefix gives 99 999 invoices per device per FY. Implemented in `invoiceNumberFor` as a new series kind. **CA — confirm**
- Series = `(restaurant, FY, deviceCode)`; `invoice_counters.series_code` (`''` = main), unique `(restaurant_id, financial_year, series_code)`.
- The device counts locally; the server records `last_number_seen`; numbers > last seen + 1 are recorded as gaps for review; a lost device's series is closed and its unused range reported. **CA — confirm** how to report a closed series' unissued numbers.
- Refuse device numbering when the clock is suspect (§6.4) or within 1 h of the FY boundary in the business time zone (R13).
- `GET …/tax/document-series?fy=` returns Table 13 rows per series.

---

## 8. Tenders, cash drawer, refunds (Q5, Q6)

### 8.1 Tenders offline (OFF-06)

| Tender | Offline | Recorded as | Confirmation |
|---|---|---|---|
| Cash | yes | `method: cash`, `status: completed` | drawer kick; reconciled at close |
| Card on a standalone terminal (bank EDC, Pine Labs, Paytm) | yes, if the terminal has its own SIM | `method: card`, `verification: manual`, last 4 + approval code (required) | terminal settlement report |
| UPI on a static QR / soundbox | yes | `method: upi`, `status: completed`, `verification: unverified`, UTR or last 4 if typed | manager confirms after sync (§8.2) |
| Integrated card terminal, gateway, dynamic UPI intent, loyalty, coupons, gift | **no** (hidden) | — | — |
| Split | cash + card terminal + UPI only | one command per part | per part |

"Offline card" is the **terminal's** own connectivity or its own offline mode; we only record the result. We never store card data beyond last 4. **default — confirm**

Caps (Tauri D13): **₹50 000 cash+card+UPI per device per offline period**, **₹10 000 per UPI-unverified transaction**. Above: a MANAGER on the device or offline approval (§9). Caps travel in the grant. **default — confirm**

### 8.2 UPI unverified (not the self-report flow)

- The self-report flow is one per order and doesn't settle the order (F11). An offline UPI must settle it, because the guest paid and (under B) an invoice may be issued.
- New column `payments.verification` (`null` | `manual` | `unverified` | `verified` | `disputed`). An `unverified` payment **counts** toward the order being paid.
- After sync: **Payments › UPI to verify** (MANAGER+) lists them with amount, time, UTR. Confirm → `verified`. Mark not received → `disputed`: the order gets a receivable (balance re-opened, `paymentStatus: partial`, flagged), never a cancelled invoice (D11 stands). **CA — confirm** receivable treatment.
- Risk: a cashier records UPI that never arrived. Bounded by the per-transaction cap, the daily verify list, and the soundbox. Stated plainly in the offline settings.

### 8.3 Cash drawer

- Drawer open, close and payouts stay **online only**. **default — confirm**
- Cash replayed later is attached to the session that was **open at `capturedAt`** (new lookup by time in `recordTransaction` when an `OfflineContext` is present), not the one open at replay time (F7).
- That session already closed → the cash is attached to it as **late cash** (`cashIn` entry with `late: true`), the session's expected total and variance are recomputed, the session shows "₹X offline cash arrived after close", flag `late_cash` for the manager.
- No session open at `capturedAt` → today's `CASH_NOT_IN_DRAWER` warning, flag `late_cash`, the manager assigns it at the next close.
- Close-time warning: the close screen lists devices with unsynced sales (from heartbeats: `outboxPending` added to `POST /devices/:id/heartbeat`) and devices last seen offline: "Till A1 last seen 14:02, may hold offline sales."
- The device shows its own offline cash total to a MANAGER only (staff money rule).

### 8.4 Refunds offline

**Not offline.** Reasons: money leaves the till; gateway refunds are impossible offline; credit notes need numbering and Table 13; the refund path is the classic fraud vector; outages are hours. A guest owed money during an outage is handled after sync. Voiding an unpaid line is not a refund and is allowed (§4.5). **default — confirm**

---

### 8.5 As built (OFF-06, 2026-10-16)

- **Tenders on the device** (`OfflineCashPanel`, now "Take payment"): cash, a **card on a standalone terminal** (`method: card`; the last 4 digits and the slip's approval code are required, `CARD_LAST4_PATTERN` / `CARD_APPROVAL_CODE_PATTERN`; no other card data is accepted anywhere) and **UPI on a static QR or soundbox** (`method: upi`; the 12-digit UTR or its last 4 when typed). Only the tenders the person's grant lists (`card_terminal`, `upi_unverified`, mapped by `OFFLINE_TENDER_OF_METHOD`). A bill can be split across the three: one `payment.record` per part, and the panel stays open until the till's estimate is paid. Integrated terminals, gateways, dynamic UPI, points, coupons and gift cards stay hidden offline. The capture refuses anything else (`offlineTenderDetailsError`, shared by the device and the server).
- **Server.** `payments.verification` (`manual` for an offline card, `unverified` for offline UPI, `verified`, `disputed`; null for everything else; a CHECK constraint). Money taken offline is never refused for the balance (cash, card and UPI alike; excess flagged `overpaid_offline`, as OFF-03a did for cash). An `unverified` UPI payment counts toward the order being paid and flags the order `upi_unverified`. The card's last 4, approval code and the UPI reference live in the payment's `receipt`.
- **Caps** (D13, in the signed grant, re-checked at replay): cash + card + UPI per device per offline period (`limits.cashPerPeriod`, summed per grant from `sync_commands`; the bucket keeps its old `cash` name) and `limits.upiPerTxn` per UPI payment (`offlineTenderCapCheck`). Over a cap the money is still recorded: a MANAGER on the device (their grant entry has `approveOffline`) or a valid offline approval covers it (noted in the audit, no flag); otherwise `cash_over_offline_cap` / `upi_over_offline_cap` (new). On the device the panel stops anyone else without showing any total ("A manager must take it"); `onRequestApproval` is the hook OFF-07 fills with the manager's device-PIN approval.
- **Payments › UPI to verify** (BE-OFF-11, `GET …/payments/upi-to-verify`, `POST …/upi-to-verify/:paymentId/confirm|dispute`, MANAGER+; UI capabilities `payments.upiVerify(.decide)`; web `/payments/upi`, linked from Payments). Confirm → `verified`, and the order's `upi_unverified` flag is acknowledged once none is left. Not received → `disputed`: the payment stops counting (`paymentBreakdown`, the receipt, the payments summary), the order's balance is due again with `paymentStatus: partial` (a receivable; `deriveOrderPaymentState` keeps `partial` when only a disputed payment was held), flag `upi_disputed`; the tax invoice stands, never a cancelled invoice or credit note (§18.2a item 5). 409 `UPI_VERIFICATION_NOT_PENDING` when someone decided first.
- **Drawer** (BE-OFF-10, `CashDrawerService.recordOfflineCash`): cash taken offline goes to the session open at `capturedAt`. Still open → appended as usual. Closed since → appended as late cash (`late: true`) under that session's row lock, its expected amount and difference recomputed from the count already recorded, audited `LATE_CASH`; the session sheet says "₹X offline cash arrived after close" (totals `lateCashCount/Total`, stripped from a blind count). None open then → in no drawer (`CASH_NOT_IN_DRAWER`). The last two flag `late_cash`. Card and UPI never touch a drawer. Drawer open, close and payouts stay online only; refunds stay online only.
- **Heartbeat** `outboxPending` (`POST /devices/:id/heartbeat`, stored as `devices.outbox_pending` + `_at`): the till reports its unsent count a few seconds after it changes while online. The close screen (`GET …/cash-drawer/current` `devices`) lists shared tills with unsent commands or not seen for 10 minutes since the session opened: names and counts, no money.
- **Takings on the device.** The till keeps its own offline takings per grant and tender (`offline-takings` in device storage) for the cap check; the sync sheet shows "Taken offline on this till" only to a MANAGER+ unlocked offline (the role in the signed grant). Staff never see a money total.
- **Write-off fallback** (§4.1, `offline_price_adjustment`): a line the server re-prices **up** keeps the unit price the device charged, `items[].offlineCapturedUnitPrice`, **only when the server's own price book row for the cited revision holds that price** (`priceLinesForSync.underCharged`; a price the device claims that isn't in the book gets no write-off, only `repriced`). A payment the device marks `offline.settles` (it paid the till's bill in full) that would leave a server balance on a `repriced` order writes the gap off **inside the payment's transaction** (`OfflineContext.beforePayment`, after the order lock), so the write-off and the payment commit or roll back together and a retry never writes off twice (the stamps are cleared with it). The pre-tax discount is found by bisection against the shared engine (service charge and per-line tax rounding included), the largest that lowers the total by no more than the amount due, never above Σ (charged − book price) × quantity; it is added to the order's fixed discount, audited, flagged `offline_price_adjustment` (new). Skipped (flag only) on an order already invoiced, with a coupon, points or a percentage discount. The invoice is then issued at the till's figure. Never charged to the guest.
- **Guards.** A `disputed` UPI payment can't be refunded (409 `REFUND_NOT_ALLOWED`), and a payment with refunds can't be disputed. The accounting collections export and the report builder's method weights skip disputed payments too. A suspect device clock (`clock_suspect`) never chooses a drawer session: that cash goes to the session open now, flagged `late_cash`. The chosen session is locked by id and re-read, so a close landing meanwhile turns it into late cash.
- Migration `20261121100000_offline_tenders` (additive: `payments.verification` + CHECK + index, `devices.outbox_pending(_at)`), applied to `pos_test` and the dev DB, **not** to staging/prod.
- **Not built here:** the manager's offline approval (OFF-07; the hook is in place), assigning a `CASH_NOT_IN_DRAWER` payment to a session by hand (OFF-03a put such cash in the session open at sync; OFF-06 follows §8.3 and leaves it in no drawer), moving a `disputed` UPI back to `verified` when the money shows up late (collect it again for now), a bank-statement import for UPI, lowering the device's takings when a payment command is refused.

## 9. Manager approvals offline (OFF-07)

Today (F10): above 20 % a STAFF discount needs a manager's server-verified PIN or a remote approval (with `maxAmount` and a daily cap per approver). Neither works offline.

| Option | Verdict |
|---|---|
| Ship the server's scrypt PIN hashes to devices | **No.** A 6-digit PIN hash is brute-forced in minutes by anyone who extracts the store; it would also expose the PIN used online. |
| A pre-approved offline allowance per device (manager approves a budget before the outage) | Outages aren't planned. |
| **The manager's own device PIN on that device (chosen)** | The manager must have set a device PIN on this device while online (§6.5); the grant lists them with `approveOffline` and limits. The PIN verifier never leaves the device and is separate from the till PIN. |

Rules:

- Approval = the manager enters their device PIN on the cashier's screen. The device records `approval: { approverUserId, method: 'device_pin', at }` in the command, inside the signature.
- Limits (from the grant): **≤ 50 % and ≤ ₹2 000 per order, ≤ ₹10 000 of approved discounts per device per offline period**. Above → refused offline ("Needs a manager online"). **default — confirm**
- Voids after KOT and cash-cap overrides use the same approval.
- Server at replay: checks the approver was a MANAGER+ member at `capturedAt`, was in the grant cited, and the amount is within the grant's limits. Within → applied, `discountsApplied[].approvedBy` = approver, `approval: 'offline_device_pin'` in the audit. Outside (a tampered device) → applied (the bill was paid) with flag `discount_over_offline_cap` and an owner alert.
- Honest limit: the server can't prove a PIN was typed; it trusts the device's signature. Caps, audit and the chain bound it. **default — confirm**

### 9.1 As built (OFF-07, 2026-10-16)

- **One judgement, both sides.** `@ocopus/domain` `offline-approval.ts`: `offlineDiscountFigures` (as the order routes price a discount), `offlineDiscountVerdict` (up to 20 % nothing applies; above it the actor's own caps, else a valid approver's `approveMaxPct` / `approveMaxAmount`, and every discount above 20 % on the device under the grant counts against `limits.approvePerPeriod`; `beyondApproval` says when no approval on the device can cover it), `isOfflineApprover` (grant role MANAGER+ **and** `approveOffline`), `offlineApproverChoices`, `offlineApprovalOf`. The device decides with it before capture; `OrderService.applyOfflineDiscountPolicy` re-decides with it at replay.
- **The PIN check.** A new native call verifies a manager's own device PIN **without unlocking the app as them** (the cashier stays the actor and keeps the session token): Rust `Session::verify_approver` (Tauri command `device_pin_verify`, granted to `main` only), Kotlin `OfflineVault.verifyApprover` (plugin `offlineVerifyApprover`), the e2e double. Same Argon2id record, same 5 wrong → 15 min lock on the high-water clock and the same second-lockout rule as unlocking (approving is no extra way to guess); refused while the app is locked. The server's till PIN is never involved and no PIN hash leaves the device. Lockouts are uploaded as `audit.event` `pin_lockout` like the lock screen's.
- **Device.** `ManagerApprovalSheet` (a drawer on tablets): the managers in the grant with a PIN on this device, never the person asking; nobody → "Needs a manager online". Used for a cart discount over the cashier's cap (POS notice "Ask a manager", then "Discount approved by … on this till"), a discount, a void after the KOT and cancelling a sent/paid order in the offline order dialog, and an OFF-06 payment over a tender cap (`onRequestApproval`; "Approved by a manager", no totals shown). An approval is for that one action and is used once. Over the grant's approval limits the till refuses ("Needs a manager online: …") with "Set to 20%". A manager's own action (shared till or OFF-04b personal device) needs no approval within their caps; a personal device lists only its owner, so beyond their caps it says "Needs a manager online". The device keeps its approved-discount total per grant (`offline-approved-discounts`, a number only, never shown).
- **Server at replay.** The approval counts when the approver is someone else than the actor, in the cited grant with `approveOffline`, MANAGER+ there, an active member at `capturedAt` and MANAGER+ then. The role then is read from `business_users.role_changed_at` + `previous_role` (new, written on every role change): the current role when the last change came before the capture, else the role before it (a demotion before the capture is never hidden by a promotion after it). Within limits: `discountsApplied[].approvedBy` (only when the actor's own caps didn't already cover it), order audit `approvedBy` + `approval: 'offline_device_pin'`, the sync audit row likewise; a void after the KOT carries the approver on its `item_cancelled` entry and a cancel on its `status_cancelled` entry; a tender over a cap is noted `approvedBy` and not flagged. Outside the limits (a tampered device): applied, flagged `discount_over_offline_cap` (notes keep the approver, amount, period total). An approval the server refuses gets the new flag `offline_approval_refused` (`approvalRefused` in the sync audit) and the actor's own caps apply: a discount or a payment still applies (flagged); a void after the KOT or a cancel the device already made **stands** only when the approver was in the grant as an approver but no longer a manager at capture (an honest device that hadn't heard); any other approver (not an approver in the grant, or the actor) leaves them refused, as before. `approval.at` more than 10 minutes from `capturedAt` adds `clock_suspect`.
- **Honest limit (accepted, brief default above).** The native side answers only "PIN right/wrong"; the approval is written by the app and signed with the device key, which signs whatever the app asks. A tampered shell can therefore name a real manager without the PIN being typed, and the server can't tell. `approval: 'offline_device_pin'` in the audit means "the device says the manager's PIN was entered", not proof. Bounded by the grant's approval limits, the per-period count, the hash chain, the review queue and the owner alert. Binding the approval to the native check (a native-minted, single-use approval the signer inserts itself) is a possible later hardening.
- **Owner alert.** Either flag on a newly applied command emits E9 `device_attention` with the new issue `offline_over_limit` ("synced an offline discount or approval outside its limits. Check Offline review.", no amounts or names), opening Orders › Offline review; E9 is now produced (offered in alert settings). A personal device is found through its synced commands and named "A manager’s own device" (its own name is the person's, often a hostname, and lock screens are public).
- **Names.** Order activity names the approver (the API adds `approvedByName` next to `approvedBy` / `discountApprovedBy`; online approvals used to show a raw id): "Discount approved by Meera with their PIN on the till (offline)".
- **Settings › Offline** already had the three limits (OFF-02b); its description now says what the approval covers.
- Migrations `20261122100000_offline_approvals` (`business_users.role_changed_at`) and `20261122110000_offline_approvals_previous_role` (`business_users.previous_role`), both additive, applied to `pos_test` and the dev DB, **not** to staging/prod.
- **Found on the way:** `adoptUser` (client-core) wiped the SPA's just-issued bearer token on an identity switch, so a second person could never sign in on a plain-browser SPA till after a sign-out; it now keeps the new person's token (the native shells keep tokens in the keystore and weren't affected).
- **Verified:** `sync-approvals.spec.ts` (approved with `approvedBy`; over 50 % / ₹2 000 flagged and alerted; non-manager, not-in-grant and self approvers refused, flagged and alerted; demoted/removed before capture refused, after capture accepted, demoted-then-promoted refused; void after KOT approved, forged refused, stale applied and flagged; cancel refused alone, refused with a STAFF approver, applied with the approver in the order audit; tender over the period cap; period accumulation to ₹10 000; unneeded approval not credited; `approval.at` far from capture flags `clock_suspect`; no second alert on replay); domain tests; Rust and JVM PIN-verify tests; Playwright `offline-07.spec.ts` on the real API and `pos_test`; the §12.5 drill with 5 of the 20 discounts given by a STAFF cashier and approved by the owner's device PIN (999 commands drained in 13.2 s, 0 lost, 0 duplicates, the 5 carry `approvedBy`).
- **Not built:** a suspension history (a manager suspended and reactivated since counts as active for captures during the suspension; `deactivated_at` is cleared on reactivation, older than OFF-07); approval limits on voids and tender overrides (only presence of a valid approver is checked; the brief sets limits for discounts only); the sync sheet's "Discard on anything printed or paid needs a MANAGER (PIN)" (§12.3) still uses the existing manager check, not this sheet.

---

## 10. LAN hub (LAN-01/02, Q7)

### 10.1 Role

- One **wired Windows** Tauri device per outlet, designated by a manager (`POST /devices/:id/hub`, BE-LAN-01). Manual, no auto-election, no dual hubs (D17 stands). **default — confirm**
- Always on, even online: it relays cloud events to LAN clients and keeps the outlet replica warm, so the path is exercised daily.

### 10.2 Discovery and transport

- mDNS `_luna-hub._tcp.local` (`mdns-sd`), plus the last hub IP, plus a typed IP fallback.
- An `axum` HTTPS + WebSocket server on port **47800**, bound to private interfaces only.
- TLS with the hub's **device key** as the certificate key (self-signed cert over the registered public key).

### 10.3 Trust (refines Tauri §3.9)

- Every device is already registered in the cloud with its public key (TAURI-03). While online, each device fetches the outlet's device list with keys and hub flag (`GET /business/:id/devices/keys`, shared devices only).
- Clients **pin the hub's registered key**; the hub **accepts only requests signed by registered, non-revoked devices** of the business. No QR/X25519 pairing step on the LAN.
- A device paired while the cloud is down can't join the hub until the cloud returns. Acceptable.
- Guests on the Wi-Fi reach nothing useful: every call is signed.

### 10.4 What goes through the hub

| Traffic | Hub reachable, cloud up | Hub reachable, cloud down | Hub down |
|---|---|---|---|
| Outbox commands (all kinds) | till → hub → cloud (hub forwards immediately, keeps nothing pending) | till → hub; hub queues in its own durable outbox | till → its own outbox (device autonomy) |
| Order/KDS events | cloud socket + hub relay | hub fans out from its replica | none: KOTs print at the till |
| Reads (menu, tables, open orders) | cloud | hub replica (`GET /hub/state`, `/hub/changes?since`) | local store |
| Grants, PIN checks | local | local; hub verifies grants on its side too | local |
| Invoice numbers | cloud | **none** (provisional bills, W7) | none |

- Commands keep their **original device signature** end to end. The hub adds a `via: hubDeviceId` envelope. The server dedupes by command id, so a command sent both directly and via the hub applies once.
- The hub applies commands to its replica with the same `applyCommand` reducer, in arrival order. That serialises tills during an outage: a second void of the same line is already a no-op on the replica; transfers and merges become possible (LAN-02) because one writer sees all orders.
- Call labels: while the hub is authority it assigns an outlet-wide label sequence (`H` prefix); device prefixes are used only in device autonomy.

### 10.5 Authority and handover

- Cloud unreachable from the hub for **> 40 s**: the hub becomes authority for **new** commands; tills show "Offline — kitchen connected".
- Cloud back: the hub drains its outbox in order (batches of 50) **before** returning authority; tills keep sending to the hub until it reports `drained`, then reads switch back to the cloud. Tills' own outboxes (from device autonomy) drain directly to the cloud.
- Hub dies while offline: tills fall back to device autonomy; KDS shows "Kitchen link lost — KOTs print at the till"; KOT printing at the till is forced on.

### 10.6 KDS and captains

- KDS (Tauri or Android NAT-13) connects to the hub WS; bumps are `kds.itemStatus` commands via the hub.
- Shared captain tablets/phones are hub clients and can write offline. Personal captain phones can't (no grant) and show "Offline".
- Browser KDS: cloud only, loses the kitchen in an outage (D17 stands).

### 10.7 Printing as the safety net

When offline, the till always prints KOTs to the station printers, KDS or not. **default — confirm** (on by default while offline; a setting can turn it off when a hub is healthy).

### 10.8 As built (LAN-01, 2026-10-16)

The online part only; authority, the 40 s takeover, drain and handback are LAN-02.

- **Designation (BE-LAN-01).** `POST|DELETE /business/:id/devices/:deviceId/hub` (MANAGER+, audited `device.hub_designated` / `device.hub_cleared`): only an active **shared Windows** device (`HUB_DEVICE_INELIGIBLE` otherwise; "wired" is the manager's call, said in the UI). Designating another device moves the role in the same transaction; a partial unique index (`devices_one_hub_per_business`, `is_hub AND revoked_at IS NULL`) makes a concurrent second designation fail (`HUB_DESIGNATION_CONFLICT`). A revoke clears the flag. `DeviceDto` gains `isHub` and `hubStatus` (what the hub reports with its heartbeat: running, LAN clients, replica time, mDNS, relayed count; `devices.hub_status`, kept only from the live hub's own row).
- **Trust list.** `GET /business/:id/devices/keys` (STAFF+ bar accountants, `private, no-store`): the business's shared devices (active, and removed in the last 30 days) with their registered public key, `revoked` and `isHub`, plus `hubDeviceId`. Public keys only. The hub and the tills fetch it from Rust with their own session and cache it in the store (`hub_link`), refreshed every minute on the hub and before every search on a till.
- **The hub (Rust, `apps/desktop/src-tauri/src/hub`).** An axum HTTPS + WebSocket server on **47800**, bound to every private IPv4 interface (RFC 1918 + link-local; new addresses get a listener within a minute), TLS 1.3 only. Routes: `GET /hub/v1/hello` (unsigned: `hubDeviceId`, `businessId`), `POST /hub/v1/commands`, `GET /hub/v1/state`, `GET /hub/v1/changes?since=<hubSeq>`, `GET /hub/v1/ws`. Every route but `hello` needs the TAURI-03 device headers of an active device in the trust list, signed for that method and path (±5 min); unknown → `HUB_DEVICE_UNKNOWN`, revoked → `DEVICE_REVOKED`, bad signature → `DEVICE_SIGNATURE_INVALID`. A WebSocket client is dropped when its device is revoked or the PC stops being the hub. mDNS: `_luna-hub._tcp.local.` (`mdns-sd`), instance `luna-hub-<8 of the device id>`, TXT `did=<hub device id>`, `v=1`, on the private interfaces only.
- **TLS key = the CNG device key.** The hub's registered P-256 key (non-exportable, CNG) signs the TLS 1.3 handshake through a rustls `SigningKey` that calls `NCryptSignHash` (raw `r‖s` → DER), and self-signs the certificate (rcgen with a remote signer), so the certificate carries exactly the registered key. Chosen over a separate hub TLS key bound to the device key: CNG already signs with the non-exportable key on every API request, so a second key would only add a binding statement to issue, rotate and verify plus a key file on disk; one key is one thing to pin. Tills pin it: the client verifier accepts the server only when the certificate's SPKI equals the hub's registered SPKI from `devices/keys`, then rustls verifies `CertificateVerify` with that key (proof of the private key); names and CA chains are ignored. After the handshake `hello` must name the expected hub and business.
- **Online relay.** A till hands its outbox batch (the stored canonical bytes, `{ commands }`) to `POST /hub/v1/commands`; the hub checks that every command is the caller's own and this business's, stores them durably in `hub_outbox` (`forwarding`), forwards them **at once** to `POST …/sync/commands` as `{"via":"<hub device id>","commands":[…]}` (spliced, so each command's bytes and capture signature pass untouched), marks them `forwarded` and answers with the cloud's own body. **The till doesn't take the hub's word for it:** on a relayed batch the API adds `receipt: { kid, sig }`, an Ed25519 signature with the offline grant key over this business, the hub and the `results` (`syncReceiptSigningInput` / `verifySyncReceipt` in `@ocopus/domain`), and `createHubFirstTransport` accepts the hub's answer only when the receipt verifies against the grant keys the till already trusts and answers every command it sent; otherwise it sends the same bytes directly (a buggy or compromised hub can't make a till drop unsent sales). No grant key on the server, or no stored grant on the till, means the batch simply goes direct. Forwarded/released relay records are purged after a day. If the cloud refuses the hub (502 `HUB_CLOUD_REFUSED`) or is unreachable (503 `HUB_CLOUD_UNREACHABLE`) the rows go `released` and the till sends the same bytes directly (`createHubFirstTransport`, client-core): nothing stays pending on the hub online. The server (`SyncService`): a batch with `via` must come from that device, which must be this business's live hub (`HUB_NOT_DESIGNATED`, before the batch is read); each command is verified with **its capturing device's** key (an active shared device of the business; personal devices never relay), and keeps its own chain, grant and actor checks. A relayed `grantId: 'online'` command can't use the hub's session as "the person signed in": the actor must hold a live, non-support session **on the capturing till** and be an active member whose role sells at the till. Dedupe is the existing `sync_commands` primary key, so a command sent directly and via the hub applies once (also when racing). `sync_commands.via_device_id` and the audit row's `via` record the relay (§13.5).
- **Cloud events to the LAN.** The hub keeps its own `/orders` Socket.IO connection (Engine.IO v4 spoken directly over one WebSocket, the same device auth as the apps), joins `business:<id>` and relays `order:created|updated|completed`, `item:status`, `table:updated`, `catalog:stock_state` to its WebSocket clients as `{ type: 'cloud', event, data }` (already PII-free, `toSocketOrder`), plus `{ type: 'link', cloud: 'up'|'down' }` and `{ type: 'replica', hubSeq }`. In the app, `useOrdersLive` (orders, KDS) hears the hub's copy too; each event reaches `onEvent` once whichever path brings it first (`orderEventKey`).
- **Replica.** Warmed from `GET …/pos/changes?view=staff` (new `view=staff`: always the STAFF projection, whoever is signed in on the hub PC, so the replica never holds more than any till may see), starting at `sync-state.changes.minCursor`, on every relayed event or batch (coalesced 300 ms) and every 30 s; a 410 clears it and starts again. Rows are the newest per entity with a hub-local, ever-increasing `hubSeq` (`hub_replica`, `hub_meta`), served as `/hub/v1/state` and `/hub/v1/changes?since=`.
- **Store v3.** `statements.json` v3 adds `hub_replica`, `hub_meta`, `hub_outbox`, `hub_link` and 16 `hub.*` statements, with conformance cases (TS, Rust, JVM). The page can't run `hub.*` (refused in `store_run`/`store_batch`): only the Rust hub reads the trust cache or writes the replica. A wipe counts `hub_outbox` rows in flight (`forwarding`, later `queued`) as unsent.
- **Session.** The hub's cloud calls use `Session::token_background()`, not gated by the app lock (like NAT-12's background drain): it forwards commands each device already signed (each checked against its own actor), reads the feed as STAFF and reports its status, and must keep running while the hub PC sits locked.
- **Web.** Settings › Devices: a "Hub" badge, "Make this the hub" / "Stop being the hub" in a Windows device's menu (MANAGER+), a Kitchen hub section with the hub's reported status and, in the Windows app, this device's own link ("connected to the hub at 192.168.1.20:47800, found on the network") and a typed hub address. `$lib/hub/hub.svelte.ts` runs only in the Windows app on a shared device: it follows the hub (`hub_client_start`; a no-op with no hub), or serves on the hub PC (`hub_serve_start`). The browser never talks to the hub.
- **Tests.** Rust (`cargo test`): trust and signatures (P-256, Ed25519), the pinned TLS (right pin, impostor key, wrong business), unknown/revoked/forged devices refused, relay with `via` and the original bytes, cloud refused/unreachable → released, replica catch-up incl. 410, a LAN KDS receiving `order:created` through the hub from a fake cloud socket, the heartbeat status, only the designated hub starts, the mDNS record (a live advertise/browse round trip is `#[ignore]`: binding UDP 5353 on a private interface can raise a firewall prompt), store conformance. API: `device-hub.spec.ts`, `sync-hub-relay.spec.ts` (20 cases incl. races and relayed online commands), `change-feed.controller.spec.ts`. **End to end** (`apps/api/test/lan-hub.e2e-spec.ts`, opt-in, a running API on `pos_test`): pairs a hub PC and a till with deterministic keys, designates the hub, captures a till command in the client-core outbox, runs the real Rust hub (`hub::it_real`) against the real API: the till's command goes through the hub to the cloud with `via`, the order's `order:created` comes back to a LAN KDS through the hub, the replica catches up, the same batch sent directly is `replayed`, one order.
- **Audits (2026-10-16).** Tenant isolation: no high/medium; the hub routes are gated on `pos` like the sync and feed routes, and the trust list lists active devices first. Money path: no high; the medium (the till trusted the hub's 200) is fixed by the receipt above; a cash payment racing directly and via the hub records once on Postgres (e2e). UI conventions: no blockers; the address field is a form with a loading button. Left open (low): the per-device sync throttle counts the whole outlet against the hub (a 429 makes the tills fall back to direct, no money effect); a relayed command from a till revoked since the hub's last trust refresh is answered `OFFLINE_SIGNATURE_INVALID` per command (the till's replayer parks it `failed`) rather than the whole-batch `DEVICE_REVOKED` a direct send gets; the relayed online check doesn't look at a platform ban (bans delete sessions).
- **Not built here:** authority, the hub's own outbox drain, outlet call labels, transfers/merges under the hub (LAN-02); the Android hub client (NAT-13); firewall rules in the installer for TCP 47800 and mDNS (Windows asks the first time the hub listens on a private network); a configurable port.

### 10.9 As built (LAN-02, 2026-10-17)

- **Authority** (`apps/desktop/src-tauri/src/hub/authority.rs`). The hub tracks whether the cloud answers it (`cloud::Reach`: any HTTP answer from the API = reachable; a refused or timed-out connection, or a 502–504 from a gateway in front of it = not; it starts as "down since start", so a hub started with the internet already down takes over 40 s later). A probe (`GET /health/live`, every 5 s) and every other cloud call feed it. States: `cloud` (LAN-01 relay), `hub` (the cloud unreachable for **≥ 40 s**, `HUB_TAKEOVER_MS`), `draining` (the cloud is back and the hub holds commands). A hub that restarts still holding commands starts as `hub` and never drops them. Every change is announced to LAN clients (`{ type: 'authority', authority, queued }`, also sent first on every WebSocket connect, and in `hello`).
- **Holding commands.** While `hub`/`draining`, `POST /hub/v1/commands` checks every command first (envelope; the caller's own commands, as LAN-01; and its **capture signature** with the caller's registered key, the signing input computed by the domain runtime), then, under one lock (**arrival order**: this serialises the tills), for each command not already held: applies it to the replica orders it involves with the domain reducer, writes the command (`queued`, its canonical bytes untouched), the changed orders (each version one past the copy it replaced, so the cloud's copies, versioned in epoch ms, win later) and the hub seq in **one** store transaction, and fans the changed orders out as `{ type: 'hub', event: 'order:created'|'order:updated', data }` plus a `replica` event. It answers **202** `{ hub: { authority, hubDeviceId, queued }, results: [{ id, outcome: 'held' }] }`. A command the hub already has (`queued`, or `forwarded` online) isn't applied again; a `released` one (the cloud didn't answer before the 40 s) is taken back. A bad signature refuses the whole batch (400 `HUB_BATCH_INVALID`, nothing stored); the hub never rejects a sale for business reasons (the server judges at replay). A command applied to the replica but that changes nothing (a second void of a line, a bump the kitchen is past) produces no event.
- **The reducer on the hub.** The hub runs `@ocopus/domain`'s `hub-runtime` (`hubApply` over `applyCommand`, `reducerContextFrom`, `hubMenuProjection`, the signing input) in an embedded **QuickJS** (`rquickjs`, `hub/reducer.rs`), bundled to `hub/hub-runtime.js` by `scripts/build-hub-runtime.mjs` (checked in; `test/hub-runtime.test.ts` fails when it is stale). Chosen over a Rust port: the reducer prices with the server's own pricing code, so one implementation keeps the hub, the tills and the server in step, and the parity fixture (`test/fixtures/hub-runtime-parity.json`, written by the Node module) is replayed by the Rust test through the engine. The engine gets the bundle and nothing else (no loader, filesystem, network or timers), runs on one thread with a 96 MiB heap cap, JSON text in and out. The menu (`GET …/menu`, STAFF projection: no cost, no commission) and the pricing kit (`GET …/sync/pricing`) are fetched every 5 min while online and kept in `hub_state`, so a hub restarted offline prices from them; without a menu (or for an item it doesn't know) the order is still built from the names and prices the till put in the payload, so the kitchen always gets it.
- **Outlet call labels.** `POST /hub/v1/labels { day }` (signed) answers the next `H<n>` for that business day while the hub is authority (`hub_labels`, one counter per day, taken under the same lock; 409 `HUB_NOT_AUTHORITY` otherwise). The till asks at capture of an offline create (`hubCallLabel`, ≤ 1.5 s, else its own device label). Device codes never use H.
- **Drain and handback.** In `draining` the hub sends its `queued` commands oldest first, **50 a batch**, with `via` (LAN-01 envelope, the original bytes): `applied`/`applied_with_flags`/`replayed`/`rejected` mark them `forwarded`; `deferred`/`retry` leave them queued (backoff 0.5 s → 30 s). New commands still queue behind the outbox. When it is empty the hub catches its replica up with the change feed (the cloud's copies replace the hub's), marks deleted any order row still carrying a hub-made version (a create the cloud refused), and only then says `cloud` ("drained"). The replica isn't read from the feed while the hub is authority.
- **Tills** (client-core). `createHubFirstTransport` passes a 202 held answer to the replayer only when it covers exactly the commands sent (`isHubHeldAnswer`); the replayer marks them `pending` with code `HUB_HELD` (never synced, never dropped) and, while `holdHeld()` (the hub is authority and this device reaches it), doesn't send them again. Once the hub says `cloud` (or is lost, and the till reaches the cloud itself), held commands are sent like any other and come back `replayed` with their refs; a till that reaches the cloud while the hub keeps draining for 2 minutes (`HUB_DRAIN_WAIT_MS`) stops waiting and sends them directly. The server dedupes by command id across every path (sync-hub-authority spec, e2e).
- **Cross-till dependencies.** An order the hub applied carries `origin` (the command that created it, the command that added each line, and the merges into it, in the replica DTO and the till's projection). A till acting on an order it didn't create cites those commands in `dependsOn` (a void or KDS bump: the line's; anything else: the create; a merge: the source's create too). A payment, discount or status change on an order also cites the merges into it (its own unsent ones and those in `origin`), so cash never lands on the target before the source's lines do. If the hub dies and the tills reach the cloud on their own in any order, the server defers instead of refusing (`DEPENDENCY_PENDING`), so nothing is lost. Money taken is never refused because a merge it waited for was refused: a payment whose only refused dependencies are merges applies on its own order (the refused merge is in the merging till's review).
- **Reads under authority** (web). `$lib/hub/replica.svelte.ts` reads `/hub/v1/state` once (rows and the STAFF menu) and `/hub/v1/changes?since=` on every `replica` event, applies `hub` events at once, and adopts every order into the device's projection (`offlineOutbox.adopt`), so the offline screens act on every till's orders. The KDS board comes from it (filtered by the station's categories); bumps are `kds.itemStatus` commands through the hub. When the hub hands back the replica is dropped and screens read the cloud again. The hub PC's own screens follow the hub it runs (`source: local`, over one of its own private addresses with its own pinned key).
- **Transfer and merge under the hub.** New kinds `order.transfer` (`orderId`, `targetTableId`, `targetTableNumber?`) and `order.merge` (`orderId` = target, `sourceOrderId`), both with `offline.hub` (the hub device id). The offline order dialog offers Move table (tables free as the hub sees them) and, for a manager, Merge order (open, unpaid orders). The reducer moves the order / folds the unpaid source into the target (lines keep their ids) and cancels the source with `mergedIntoOrderId`. The API applies them through `transferOrder` (now under the order's lock in one transaction, `sync_commands` row with it; a transfer already in effect = `replayed`, no table-session churn) and `mergeOrders` (row in the merge transaction; a source already merged into that target, directly or through a chain of merges, = `replayed`, nothing repriced); offline they need `offline.hub` naming a Windows device paired as shared to this business, not removed before the capture, and **the hub at the capture** (the latest `device.hub_designated` at or before the capture names it, and no `device.hub_cleared` for it since); a transfer needs a role that sells at the till, a merge MANAGER+ (the grant's role offline). A round on a merged source is redirected (existing), and a merge into an order merged since folds into where it went. A transfer to a table taken or out of service since is refused at replay (the server validates). The move commits with its `sync_commands` row; the table sessions are then updated outside that transaction (as online), and on the sync path a session that fails there is logged rather than turned into a refusal of a move that's done.
- **Failover to autonomy.** With the hub unreachable while offline the till runs on its own (its own outbox, device labels; held commands wait), the indicator says "Kitchen link lost · n to send" and the KDS "Kitchen link lost — KOTs print at the till". When the hub returns it re-syncs on its own store (it was authority with commands still held) and drains; everything the tills already sent comes back `replayed`.
- **Printing (§10.7).** Offline the till prints every KOT. Settings › Devices on a till with a hub: "Print kitchen tickets here when offline" (default on, `hubSkipTillKot`); off, a KOT while the hub is authority and connected is recorded (`order.kot`) but not printed (the kitchen screens have it). With the hub lost printing is forced on; a reprint always prints.
- **Indicators (§12.2).** "Offline — kitchen connected" (info; warning tone when the grant runs out soon) with "n waiting for the internet"; "Kitchen link lost · n to send"; the sync sheet shows the hub's state (in charge / sending what it held, n left / not reachable / connected). The hub PC's Settings › Devices says who is in charge and how many it holds.
- **Store v4.** `hub_state` (per business: the menu and pricing kit), `hub_labels` (per business day) and `hub.state_get/put`, `hub.label_get/put/purge`, `hub.outbox_get`, `hub.replica_get`, with conformance cases (TS, Rust, JVM). Page-refused like every `hub.*`.
- **Tests.** Rust (`cargo test`, 80, clippy `-D warnings`): the parity of the embedded engine with Node over the drill fixture; partition drills on loopback with a cuttable proxy in front of the fake cloud (`hub::it_authority`): the takeover only after the threshold and a released command taken back; two tills and a KDS serialised (the same void twice changes nothing and sends no event), outlet labels across tills, events fanned out; drain in arrival order with a deferral and a command arriving mid-drain, handback only when empty, a phantom order dropped; the hub killed mid-outage and restarted on its store (held commands kept, re-offered ones not applied twice, a command the till already sent comes back replayed, each applied once); a forged capture signature refused. API (`sync-hub-authority.spec.ts`, 14): a drained arrival with cross-till rounds, the double void `replayed`, bumps, H labels and **hub ↔ server parity** of the bill; transfer applied/replayed/refused (no hub, not a hub, a hub replaced or cleared before the capture, table taken) and a hub moved since; transfer and merge already in effect under another command id (`replayed`, no session churn, nothing repriced); merge by a manager, refused for staff and for a paid source, replayed, a later round redirected; a payment that waits for the merge into its order and still lands when that merge is refused; dedupe across the hub, direct and autonomy paths, including a race. client-core: held answers, no resend while held, handback replays, hub lost then direct, labels, transfer/merge capture and dependencies (origin, merges), the indicator. Domain: reducer transfer/merge, `hubApply` (fallback priced from the captured prices, never "paid"), the bundle fresh and equal to the module. **End to end** (`apps/api/test/lan-hub.e2e-spec.ts`, second block): see the drill note below (§12.5).
- **Audits (2026-10-17).** Money path: the two highs are fixed (the hub's fallback prices from `capturedUnitPrices` and is never "paid"; payments wait for merges, and a refused merge doesn't refuse the cash), and so are the mediums except the table-session one (see above), with tests for the no-op branches; lows fixed: merge no-op through chains, the transfer role check. Left open (low): a drain whose remaining commands are all deferred keeps the hub `draining` until the tills stop waiting (2 min) and send their copies, which resolves it. Tenant isolation: no high/medium; `hub.label_purge` is now business-scoped; left open (low): `hub_outbox` is keyed by command id alone (two businesses on one hub PC sharing a client-minted UUID; unreachable in practice). UI conventions: no blockers; copy, the double KDS banner, the pickers' visible prompts and the icon size fixed.
- **Not built here:** the Android hub client (NAT-13); a hub verifying tills' grants (the server does at replay); relayed `grantId: 'online'` commands held past 15 min are still refused as stale at replay (the till's own direct path has the same rule); the heartbeat doesn't report the authority state to the cloud yet; browser KDS stays cloud-only (D17).

---

## 11. Android offline (NAT-12/13, Q8)

| Topic | Android difference |
|---|---|
| Store | `@ocopus/capacitor-store` (built): SQLCipher, Keystore-wrapped key; add the v2 statements |
| Replayer | Runs in the app process while foreground; a WorkManager one-shot job with a network constraint drains the outbox after the app is killed or backgrounded (Doze-friendly). The JS and the worker take the same native lock. |
| Process death | Every capture is one atomic native `batch`; nothing lives only in JS memory |
| Device key | Android Keystore (StrongBox where present), Ed25519 or P-256 (recorded on the device row) |
| Clock | Cheap tablets drift more: the high-water rule (§6.4) matters most here |
| Printing | Built-in Sunmi/iMin, BT SPP, LAN (NAT-05) |
| Tenders and numbering | Under W7 there's no device series, so offline cash/terminal/UPI can run on Android shared counters too. **default — confirm** (native brief D-N14 kept them Tauri-only because of series) |
| Hub client (NAT-13, built §11.2) | Native WebSocket in a plugin with the pinned hub key; mDNS via `NsdManager`; network-security config for the LAN host |
| Kiosk | Screen pinning + wake lock; unlocking another user = device PIN |

### 11.1 As built (NAT-12, 2026-10-16)

- **Store.** `@ocopus/capacitor-store` runs every v2 statement unchanged (it runs whatever `statements.json` holds, typed); the asset copy is byte-identical to client-core's (JVM test). The shared conformance suite and `unsynced()` pass on the JVM (`KvStoreTest`, Gradle `testDebugUnitTest`). One process-wide connection (`LocalStore`) serves the plugin and the worker under one monitor; a capture is one `batch` = one SQLite transaction, so a kill mid-capture leaves nothing (no row, no seq bump). **Changed (review):** the store used to delete itself on any open or key error (it was a disposable cache, A1); now that it holds unsent sales and the worker opens it at boot, a transient Keystore or I/O error throws `STORE_UNAVAILABLE` and touches nothing (`StoreOpener`), a key that is definitely gone (missing alias, `KeyPermanentlyInvalidatedException`, bad tag) or a file SQLCipher calls not-a-database/corrupt is renamed to `local.db.unreadable` (never deleted), and `wipe` refuses when it can't count the unsent commands.
- **Background drain: a native Kotlin replayer, not a headless WebView.** `OutboxDrainer` is the JS replayer's send-and-record loop over the same named statements (`outbox.unfinished`, `outbox.mark`): seq order, never skipping an unseen command, ≤ 50 commands / ≤ 1 MB, the same outcome mapping, the same stored result JSON (known refs, server figures and flags only; a JVM test keeps `OFFLINE_FLAGS` and the device-bug codes equal to the TS lists). It never builds or signs a command: the stored canonical bytes are the commands the device key signed at capture, joined into `{"commands":[…]}` exactly as the JS sends them. It only authenticates the request (`HttpSyncClient`): bearer token + `x-ocopus-device*` signature over `deviceSigningPayload` with the Keystore key, timestamp corrected by the last server offset. Why not headless JS: a second WebView (or `@capacitor/background-runner`) can't reach our plugins reliably after a kill, costs a renderer in a 10-minute job window, and would still need the token and key; the drain is ~300 lines with nothing new to sign, so a Kotlin twin with shared-list tests is smaller and testable on the JVM. Left to the app when it opens: the `orders_local` projection (the worker reports the order ids it touched, `takeBackgroundDrainReport`; the JS rebuilds them), poison detection on whole-request 5xx, the stuck retry window (the worker never sends `stuck`).
- **Scheduling.** `OutboxDrainWorker` (WorkManager `Worker`, unique work `ocopus-outbox-drain`, `KEEP`, `NetworkType.CONNECTED` = Android's validated internet, linear backoff, 30 s per attempt) is enqueued when the app is paused or stopped with unsent commands, and 60 s after every capture batch (so a kill right after a sale still drains). Doze/App Standby defer it to a maintenance window. Outcomes: drained, 401, any 403, revoked, 426, signed out, or the JS replayer holding the lock (the app is open and sending) → done; network, 5xx, 429, no progress → retry. A 5xx or 413 on a batch of several drops to one command at a time for the rest of the run (an unseen command can still never be skipped; the app marks a poison head stuck). A user force-stop cancels WorkManager jobs (Android's rule); the next app start drains.
- **One replayer.** `DrainLock` is a lease in the app process: the JS replayer takes it around every pass (`drainLock`/`drainUnlock`, 2 min lease, client-core `ReplayerLock`; busy → look again in 3 s, not a failure), the worker around every batch (3 min lease, renewed right before the request and before recording; the whole request is capped at 90 s). A WebView that dies holding it loses it after the lease; a JS request that hangs past its lease can overlap the worker, which the server absorbs (below). Proven: JVM (both draining one store at once, 0 commands in flight twice), and on Postgres (`apps/api/test/android-drain.e2e-spec.ts`): with the lock 48 commands each answered once, chain whole; without it 25 commands in flight twice at once, still one `sync_commands` row, one order, one KOT, one payment each.
- **Credentials.** `@ocopus/capacitor-device` `DeviceCredentials` (public, Kotlin only): device id, session token, `sign`, clock offset. The token is read without the PIN lock's `LOCKED`/`OTHER_USER` gate: the drain only uploads commands already captured and signed, each naming its own actor, which the server checks against the grant at capture (OFF-03a); the token never reaches JS from here. The app module (`LunaApplication`) composes the two plugins; neither depends on the other. **The API origin is pinned in the APK**: `capacitor.config.ts` writes the SPA's `PUBLIC_API_BASE` into `plugins.OcopusStore.apiBase` at `cap sync`, and the drain sends only there (`configureBackgroundDrain` refuses any other origin), so script in the WebView can't point the device's session at another host. The JS runtime supplies only the business and device (no secrets); a wipe clears that and the report. After sign-out (no token) or unpair (another device id) the worker sends nothing; another person signing in on the till may upload earlier captures, exactly as the JS does (each command is checked against its own actor). The report (counts, order ids) is tied to its business and device and dropped for any other.
- **Signing.** P-256 in the Keystore, StrongBox when present, `keyAlgorithm: 'p256'` on the device row (Ed25519 needs Android 13 KeyMint; minSdk is 26). The API verifies raw `r||s` (what `sign()` returns) and DER (unit test with a P-256 env). **Fixed:** `sign()` refused payloads over 4 096 characters on Android (and the Windows app over 4 096 bytes), so any order whose canonical command passed 4 KB (≈ 10+ lines) couldn't be captured in the apps; the limit is now the command limit (64 Ki UTF-16 units; 192 KiB UTF-8 on Windows). The e2e captures and applies a 6.7 KB command.
- **PIN, lock, clock.** `OfflineVault` already matched `session.rs` rule for rule (Argon2id m = 64 MiB t = 3, 6 digits, `isWeakPin`, 5 wrong → 15 min, a second lockout needs an online sign-in, per-staff PINs, `OTHER_USER`). Added JVM cases for cheap tablets: slow drift over 72 h keeps working with `now` = device + last offset; a reboot to 1970 (no RTC battery) is `back` until the server answers, with expiry on the high-water mark.
- **Kiosk.** NAT-06 pinning and `FLAG_KEEP_SCREEN_ON` unchanged; the lock screen lists everyone in the grant with a PIN here, so another person unlocks with their own PIN.
- **Not built here:** an instrumented (on-device) test suite in Gradle (the device run is scripted over adb/CDP, see the PR); offline tenders and approvals on Android wait for OFF-06/07 like the desktop; the hub client (NAT-13, built: §11.2).

### 11.2 As built (NAT-13, 2026-10-17)

- **A new plugin, `@ocopus/capacitor-hub`** (`packages/capacitor-hub`, Kotlin + OkHttp 4.12), not part of `capacitor-device`: it carries its own HTTP/WebSocket stack and tests, and like the store it composes with the device plugin only in `apps/mobile`'s `LunaApplication` (`HubRuntime.credentials` = the Keystore key, device id, session and clock offset of `DeviceCredentials`). It is the Android twin of the Windows `hub_client_*` commands behind the same web `HubBridge`: `clientStart/Stop/Status`, `send`, `label`, `read`, `setAddress`, events `hubEvent` / `hubStatus`. `send`, `label` and `read` name their business and act only on that business's link. Android is only ever a client (only a shared Windows device can be designated); `serveStart` refuses (`HUB_UNSUPPORTED`).
- **Trust.** The plugin reads `devices/keys` itself, with the device-bound bearer session, only from the API origin pinned in the APK (`plugins.OcopusHub.apiBase`, the SPA's `PUBLIC_API_BASE`, as the NAT-12 drain), so the page can't name the hub or its key. Only a listed, non-revoked, P-256 hub counts (the Windows `TrustList`). The list is saved (app-private, public keys only) for an offline start; a **refusal** (401/403, signed out, unpaired) forgets the saved copy and means "no hub", never "offline". Saved state is tied to the device id (re-paired as another device: forgotten) and is cleared by a store wipe (`BackgroundDrain.onClear`).
- **Pinned TLS.** HTTPS and the WebSocket go through OkHttp with `PinnedHubTrustManager` as the only trust: the leaf certificate's SPKI must equal the hub's registered SPKI byte for byte (constant-time), then the TLS 1.3 `CertificateVerify` proves the private key; CA chains, names and dates are ignored, so no system or user-installed CA counts. TLS 1.3 only, HTTP/1.1 (the hub's ALPN), `Proxy.NO_PROXY`, no redirects, the name `luna-hub.local` (SNI, `Host`, the hostname check) resolved by the plugin's own DNS to exactly the discovered address. Android has TLS 1.3 from 10 (API 29): below it `clientStart` answers `HUB_UNSUPPORTED` and the device works as before (the minSdk is 26).
- **Network security config.** `luna-hub.local` gets its own `domain-config` in the release and debug configs: no cleartext and an **empty** `trust-anchors`, so nothing in the app but the plugin's pin can reach "the hub" (the WebView, a plain client). No blanket cleartext; the hub is always HTTPS.
- **Signing.** Every request but `hello` carries `x-ocopus-device`, `-ts`, `-sig` over `deviceSigningPayload` for that method and path, signed by the Keystore key (DER; the hub accepts DER and raw), the timestamp corrected by the last server offset; the bearer session never goes to the hub.
- **Discovery.** `NsdManager` browse of `_luna-hub._tcp` (2.5 s), resolve, keep answers whose TXT `did` names the hub on a private IPv4 (`NsdRecords`; the service type as Android returns it with dots around it); then the last address that worked; then the address typed in Settings › Devices. Private IPv4 (or loopback) only. The system mDNS responder does the multicast (no multicast lock).
- **The loop** (`HubClientLoop`, the Windows `hub_client_start` task): re-read the trust list before every search but the first (a moved hub is followed, a cleared one is `none` and rechecked every minute), search, connect through the pin and `hello` (must name the expected hub and business), then follow `/hub/v1/ws`; the link is `connected` only once the hub accepts the **signed WebSocket upgrade** (proof it trusts this device). OkHttp pings every 15 s. A drop → `searching`, then 2 s doubling to 30 s, back to 2 s after a connection. The link is process-wide (`HubRuntime`): a WebView reload keeps it, and the hub's last `authority` event is replayed to a page that starts following a link already up (the hub only announces it on connect and change). The page going away (plugin destroyed) stops the link. A stopped loop never writes the shared link state (generation check).
- **Web wiring.** `hubLink` (`$lib/hub/hub.svelte.ts`) now runs in the Windows **and** Android apps (`hubRuntime()`; the plugin chunk is a dynamic import in the Android app only). Everything above it is unchanged and shared: `createHubFirstTransport` (receipts checked against the grant keys), held answers and `holdHeld`, replica reads, H labels, KDS bumps through the hub, "Offline — kitchen connected", "Kitchen link lost — KOTs print at the till", printing forced on with the hub lost. Only devices paired as **shared** follow a hub: the hub's trust list holds shared devices only and the server never takes a relay from a personal device, so an OFF-04b personal device sends directly, as on Windows. Copy fixed for kitchen screens: the sync sheet's lost line ("This device works on its own until the hub is back. Kitchen tickets print at the till."), "n from this device", the "Also print kitchen tickets here" description; a device that can't be the hub says so.
- **No double send with the NAT-12 drain.** `HubLinkState` (process-wide) says whether the hub is authority (or draining, within `HUB_DRAIN_WAIT_MS`) and this device is connected to it, for this business. `LunaApplication` hands it to the drain (`BackgroundDrain.hubHold`): `OutboxDrainer` checks it under the drain lock before every batch and **yields** (`HUB_HOLDS` → WorkManager retry): the JS replayer sends through the hub, which serialises the tills, and the worker never puts commands on the cloud beside (or ahead of) the ones the hub holds. With no hub link (a killed process, the hub lost, the page gone) it sends everything in seq order, held commands included, exactly as the JS replayer does once the hub is lost; the server dedupes by command id. When the hold ends (handback, link lost) a drain is scheduled at once (`onRelease`, `REPLACE`), so a worker backed off during a long outage doesn't wait it out.
- **Tests.** JVM (`pnpm turbo run mobile:test`, 116 across the plugins, 0 failures): `PinnedHubTlsTest` (8: the registered key accepted over TLS 1.3 with signed requests and no headers on `hello`; an impostor's self-signed key and a chain from a CA the platform would trust refused before any request; TLS 1.2 refused; wrong hub/business; non-EC keys; can't sign → nothing sent; labels), `HubSigningTest` (5: the payload byte for byte, signature verified, skew, the trust list rules, the API origin rule), `HubDiscoveryTest` (4: NSD records, addresses, mDNS → last → typed), `HubReconnectTest` (9: backoff 2 → 30 s and reset, drop and reconnect, moved/cleared hub, the link state and its release, a hub that refuses the upgrade is never connected, a replaced loop can't clear or fake the hold, refused vs unreachable trust list, a real pinned WebSocket that the hub closes and the loop reconnects to), `HubHoldDrainTest` (4: the worker sends nothing while the hub holds, then drains with one effect per command; a process with no link sends held commands once; the hold read before every batch; the JS lock still wins). Web (`hub-android.test.ts`, 12): shared-only, authority/lost/indicator/KOT policy, held answers, a signed receipt trusted and a wrong one refused, labels and reads, no hub/unsupported. **End to end** (`apps/api/test/lan-hub.e2e-spec.ts`, NAT-13 block, `-t NAT-13`): a REAL API on `pos_test`, the REAL Rust hub process, a Node till, and the KDS as the plugin's Kotlin in a JVM (`HubKdsDrillProcess`, trust from the real API, pinned TLS, signed WebSocket) driven like its WebView: online order heard through the relay; internet cut, the hub took over after **40.9 s**; an order under the hub (H1) heard from the hub; two KDS bumps held by the hub; the hub killed → the KDS link `searching` at once and the hold gone; internet back, the till and KDS drained directly; the hub restarted, drained (replayed) and handed back; the KDS reconnected and heard the next order. **5 commands, 5 `sync_commands` rows, 0 rejected, 0 duplicates**, the dosa `ready`.
- **On the device** (Lenovo TB-X306X, Android 10, a `.nat13` test copy, uninstalled afterwards; API and hub on this PC through `adb reverse`): the plugin read the trust list from the API; a TLS server on another P-256 key at the typed address got a TCP connection and **no request** (refused in the handshake, Conscrypt), the link stayed `searching`; the real hub at the typed address → `connected` (typed), its `authority: hub` and `hub order:created` events arrived; a cold start with the API down used the saved trust list and the **last** address, and the KDS showed "Offline — kitchen connected" with the hub's order; a page reload kept it (authority replayed); the hub killed → "Kitchen link lost — KOTs print at the till"; everything restored → reconnected (last), 2 commands synced, 0 rejected.
- **Audits (2026-10-17).** Tenant isolation: no high; the mediums are fixed (`send`/`read`/`label` bound to a named business and a switch stops the old link before anything else; a refused trust list is forgotten, not used offline); lows fixed: stale-loop writes, saved state cleared on wipe/re-pair, connected only after the signed upgrade. Money path: no high; both mediums fixed (the page gone stops the link so the drain doesn't wait on nobody; stale-loop writes) and the low on backoff growth (drain scheduled when the hold ends). UI conventions: no blockers; the medium (till-only "KOTs print here" on a kitchen screen) and the lows fixed.
- **Not built here:** mDNS discovery verified on a device against a real advertised hub (the JVM tests cover the record handling, the device run used a typed and the last address; advertising on this PC risks a firewall prompt); Android 16+ local-network permission (not enforced at target 36); a hub-side check of the device kind (the page only starts the link on shared devices, and the hub refuses others at the WebSocket); an instrumented Gradle suite; the Windows client has the same "authority not repeated after a page reload" gap the Android runtime now covers.

---

## 12. UX (Q9)

### 12.1 What is disabled offline

Everything not in §2.2 stays disabled with the existing offline reason. The read-only offline boot (READ-08) becomes "write-enabled offline" when a valid grant exists and the user has unlocked with their PIN.

### 12.2 Indicators

| State | Shown (in the existing connection indicator) |
|---|---|
| Live, outbox empty | nothing extra |
| Live, sending | "Sending 3…" |
| Offline, grant valid | "Offline · 4 to send · until Thu 14:00" (grant expiry in business tz) |
| Offline, hub authority | "Offline — kitchen connected" |
| Grant < 6 h left | warning tone + "Connect before 14:00 to keep billing" |
| Grant expired | "Offline billing stopped. Connect to continue." New orders blocked. |
| Needs review > 0 | badge on the indicator; tap opens the sync sheet |

Order rows and tickets show `localRef` and a "Not sent" mark until synced, then the server number.

**OFF-04b (2026-10-16): one calm offline state.** "Offline" is `offlineState.active` (`$lib/offline/status.svelte.ts`): the app builds started cold without the API (READ-08) or lost it while open (`reachability`, never `navigator.onLine`). The shell shows **one** banner, "Offline · showing what this device saved at 10:42 · 4 to send", then one sentence on selling (who can sell until when, or why not; red only when offline billing actually stopped). Below it no section shows an error: `ErrorState` reads the shell's `setOfflineView` and becomes the neutral "Not saved on this device yet — connect once to save it" (no Retry; the banner has Try again); `SectionView` with saved data renders it under "Saved 10:42"; a refresh that fails keeps saved rows on screen (POS tables, open orders, the orders overview). In the app builds queries run with `networkMode: 'always'` and don't retry while the API is unreachable, so a screen settles at once instead of a skeleton paused on `navigator.onLine`. Writes that can't work offline keep their existing offline reason.

### 12.6 Live local figures offline (OFF-04b)

Commands captured offline are reflected at once wherever saved server figures are shown, through `localDayFigures` (client-core `offline/local-overlay.ts`, pure and unit-tested) over the outbox's local orders, re-read on every capture and sync answer (`useLocalFigures`):

- **Counted:** an order whose create hasn't synced (no server number) counts as a new order; money counts as the amount recorded on the device minus what the server is known to hold for that order (its last full copy, or the figures it answered the last synced command with); a bill counts as settled only when the device settled it and the server hasn't seen it settled. An order with nothing unsent adds nothing.
- **Where:** Owner home "today" (orders, open, bills, net sales, average, sales by hour), the dashboard (`home`: counts, the hour bars and "Waiting to send" recent rows, no money; `overview`: net, gross, bills, average, money taken; MANAGER+ only), the orders overview ("On this device"), the floor and the till's table picker (a table seated here shows taken). Only onto a snapshot of the same business day.
- **No double counting:** after sync the outbox invalidates the owner, analytics and payments families with the till's; the server's figures (which now hold the order) replace the saved ones, and the order has nothing unsent left.
- **Staff:** the overlay adds money only to `overview` and Owner home, which STAFF never request (server-enforced); their dashboard counts move, their money figures don't exist.

### 12.3 Sync sheet (every staff member, own device)

Pending / sending / done today / needs review. A rejected command shows the plain reason and **Edit and resend** or **Discard**. Discard on anything printed or paid needs a MANAGER (PIN), writes `audit.event`. Sign-out with pending commands is blocked for that user's commands until they sync or a manager takes them over (FND-FR-74).

### 12.4 Manager review screen (online)

`Orders › Offline review` (MANAGER+): the §4.8 queue grouped by device and day: re-priced orders with both totals, oversells, items sold while unavailable, late cash, UPI to verify, discounts over cap, broken chains, suspect clocks. Each item: Acknowledge / Fix / Confirm. Settings › Devices shows per device: last seen, outbox pending, last sync, chain status.

### 12.5 The 4-hour outage drill (acceptance test for OFF-04, OFF-06, NAT-12, LAN-02)

Setup: 2 tills (Windows, Android), 1 KDS, 2 printers, test DB, real menu. Script (automated with the fuzz harness, then once by hand in a pilot):

1. Start online; 10 orders.
2. Cut the internet (router WAN). Run 4 h of scripted service: 150 orders, 2–3 rounds each, 40 voids (10 after KOT), 20 discounts (5 needing approval), payments (OFF-06 builds: 60 % cash, 25 % terminal, 15 % UPI, some split cash + card), table completions. The drawer is open with a float; half-way the manager closes it online, counting the cash in it, and opens a new one.
3. During the outage, online changes from a phone on 4G: 3 price changes (one up, one down, one item deleted), 2 items 86'd, one table out of service, one order merged.
4. Kill and restart each till twice; reboot one with the network still down; set one device clock back 2 h (expect writes blocked on that device).
5. Restore the internet.

Pass criteria:

- **0 lost:** every captured command is `synced` or visible in review; server order count = captured orders.
- **0 duplicates:** one server row per command id; payment sum per order = captured payment sum.
- Every order with a kitchen line printed a KOT; every void after KOT printed a VOID slip.
- Price changes produced the expected outcomes (honoured from R, or re-priced + flagged); no guest-facing total changed on a paid order.
- Drain finishes in < 2 min for ~600 commands; no `RATE_LIMITED`.
- Every flag appears in the manager review.
- OFF-06: every card payment is `manual` with its last 4 only, every UPI `unverified`; the closed drawer took the earlier offline cash as late cash and its difference is 0; the new session holds exactly the later cash; every offline cash payment is in exactly one drawer; a UPI confirmed and a UPI disputed (the order partial, flagged, the invoice kept).
- With LAN-02: the KDS received every order during the outage.
- As run (LAN-02, `apps/api/test/lan-hub.e2e-spec.ts` second block, real API on `pos_test`, the real Rust hub as a process, its cloud behind a cuttable proxy): 2 tills and a KDS in Node over the hub's pinned TLS; an online order relayed; the internet cut, the hub took over after **40.5 s**; under the hub two orders with outlet labels **H1/H2**, a cross-till round, the same void from both tills, two KDS bumps, a transfer, a merge by a manager and a cash payment, all held (10), the KDS reading every change from the hub; the hub killed; a till took an order on its own (device label); the internet back, the tills drained directly (cross-till commands deferred, then applied); the hub restarted on its store and drained what it held (all `replayed`), then handed back. **12 commands, 12 `sync_commands` rows, 0 rejected, 0 duplicates**; 4 orders; the merged source cancelled into the target, which carries the dosa `ready`, the voided line once, the round and the source's line; the source's transfer in its audit trail; one payment.
- As run (OFF-06, `apps/api/test/offline-drill.e2e-spec.ts`, real API on `pos_test`): 999 commands drained in 10.4 s, 0 lost, 0 duplicates, 0 rejected; cash 66, card 30, UPI 15, split 6 paid orders; closed session late cash ₹44,538.69, expected ₹46,538.69, difference ₹0.00; new session ₹25,108.69.

---

## 13. Security and privacy (Q10)

### 13.1 What is stored on a device

| Data | Stored | Notes |
|---|---|---|
| Menu, tables, open orders (projected), stations | yes (read layer) | no customer fields (`toPersistedOrder`) |
| Outbox commands, local orders | yes | no Customer PII by construction: offline orders can't carry a customer (§2.2); free-text notes carry the existing PII warning |
| Grant | yes | display names and roles only |
| Device PIN hashes | yes | Argon2id |
| Money aggregates | no for STAFF; the device's own offline cash total for MANAGER, computed on demand, not stored | |

### 13.2 Encryption

SQLCipher on both native stores, keys in Credential Manager (DPAPI) / Android Keystore (built). Session token and device key in the OS keystore (built).

### 13.3 Wipe

- Sign-out: user rows (PIN stays only if the user chose "keep my PIN on this device"; default: removed). **default — confirm**
- Unregister / revoke with wipe: everything **except unsynced commands**, which sync first unless the owner chose "discard unsynced" (audited server-side as discarded, with counts and the last `seq`).
- Lost device that never returns: SQLCipher + grant expiry; its unsynced sales are lost, and the server shows the `seq` gap.

### 13.4 Tamper resistance

| Threat | Control |
|---|---|
| Edit grant to extend expiry or raise caps | Server signature, verified against pinned keys |
| Edit or delete commands locally | Capture signatures + `prevHash` chain + `seq` gaps → `chain_broken` |
| Forge commands from another machine | Device key is non-exportable in the keystore |
| Set the clock back to stay inside the window | High-water mark; server `clock_suspect` |
| Inflate offline prices | Price book check (§4.1) |
| Abuse discounts or UPI | Caps in the grant, re-checked at replay; review queue; owner alert |
| Replay old commands | `seq` and command id dedupe |

### 13.5 Audit replay

Every replayed command writes the normal audit entries with `source: 'offline'`, `capturedAt`, `deviceId`, `actorUserId`, `grantId`, and `via` (hub). `audit.event` carries local-only facts (reprints, drawer kicks, PIN lockouts, discards). Order audit trails show the captured time, not the sync time.

### 13.6 DPDP / legal

The device stores staff display names and the device PIN hash. **Legal — confirm** that the staff privacy notice covers device PINs and offline order data on outlet devices (extends D21/D-R18).

---

## 14. Server changes (summary)

| ID | Change | Item |
|---|---|---|
| BE-OFF-02 | `change_log` + `recordChange` in the order/table/menu/stock/settings/member writers; `GET …/pos/changes`; `sync-state.changes` | OFF-02a |
| BE-OFF-07 | `menu_revisions` price book (30 days), `tax_settings_history` | OFF-02a |
| BE-TAURI-04 | `POST /devices/:id/offline-grant`, `GET /devices/grant-keys`, `device_pin_users`, offline settings on the business | OFF-02b |
| BE-OFF-03 | `POST …/sync/commands`, `sync_commands` table, `device_sync_state (device_id, last_seq, last_hash)`, command verification, `OfflineContext` through the order/payment services | OFF-03a |
| BE-OFF-04 | Order: client ids on the sync path, `client_captured_at`, `offline_device_id`, `offline_ref`, `call_label`, `offline_flags`, `merged_into_order_id`; price-book pricing; `allowUnavailable` for offline lines; table-unseatable path; KOT `printedAt`/`source` | OFF-03a |
| BE-OFF-04b | Payment idempotent replay with fingerprint (F2), client `paymentId`, `verification` column | OFF-03a (replay), OFF-06 (verification) |
| BE-OFF-08 | `business_users.deactivated_at`; actor-at-capture check | OFF-03a |
| BE-OFF-09 | `GET …/sync/reviews` + actions | OFF-04 |
| BE-OFF-10 | Drawer: session-at-time lookup, late cash; heartbeat `outboxPending` | OFF-06 |
| BE-OFF-11 | UPI to verify list, confirm/dispute | OFF-06 |
| BE-OFF-05/06 | Device series + Table 13 per series (only for OFF-05b) | OFF-05b |
| BE-LAN-01 | Hub designation; `GET …/devices/keys` | LAN-01 |

All new queries filter by `restaurantId`. All codes go into `ERROR_CODES`. Migrations are hand-authored (CLAUDE.md), applied to `pos_test` and dev, **not** to staging/prod in these PRs.

```sql
-- OFF-02a
CREATE TABLE change_log (...);                       -- §5.2
CREATE TABLE menu_revisions (restaurant_id uuid NOT NULL, revision int NOT NULL,
  published_at timestamptz NOT NULL, pricing jsonb NOT NULL, PRIMARY KEY (restaurant_id, revision));
CREATE TABLE tax_settings_history (restaurant_id uuid NOT NULL, version int NOT NULL,
  effective_at timestamptz NOT NULL, settings jsonb NOT NULL, PRIMARY KEY (restaurant_id, version));
-- OFF-02b
CREATE TABLE device_pin_users (device_id uuid NOT NULL REFERENCES devices(id) ON DELETE CASCADE,
  user_id text NOT NULL, restaurant_id uuid NOT NULL, set_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (device_id, user_id));
ALTER TABLE restaurants ADD COLUMN offline_settings jsonb;  -- window, caps, toggles (or inside settings, versioned)
-- OFF-03a
CREATE TABLE sync_commands (restaurant_id uuid NOT NULL, command_id uuid NOT NULL, device_id uuid NOT NULL,
  seq bigint NOT NULL, kind text NOT NULL, fingerprint text NOT NULL, outcome text NOT NULL,
  result jsonb, captured_at timestamptz NOT NULL, applied_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (restaurant_id, command_id));
CREATE INDEX ON sync_commands (device_id, seq);
CREATE TABLE device_sync_state (device_id uuid PRIMARY KEY, last_seq bigint NOT NULL, last_hash text NOT NULL,
  chain_broken_at timestamptz);
ALTER TABLE orders ADD COLUMN client_captured_at timestamptz, ADD COLUMN offline_device_id uuid,
  ADD COLUMN offline_ref text, ADD COLUMN call_label text, ADD COLUMN offline_flags text[] NOT NULL DEFAULT '{}',
  ADD COLUMN merged_into_order_id uuid;
CREATE INDEX ON orders (restaurant_id, offline_ref) WHERE offline_ref IS NOT NULL;
ALTER TABLE payments ADD COLUMN idempotency_hash text, ADD COLUMN client_captured_at timestamptz;
ALTER TABLE business_users ADD COLUMN deactivated_at timestamptz;
-- OFF-06
ALTER TABLE payments ADD COLUMN verification text;
```

`sync_commands` is pruned after 30 days (the outbox keeps synced records 7 days, so 30 is ample). Tauri §5.3's generic `idempotent_commands` table is folded into `sync_commands`.

---

## 15. Testing

| Layer | What |
|---|---|
| Domain unit (Vitest) | `canonical`, command signing/verification, reducer parity with server pricing for every fixture, `localRef`/`callLabel`, grant verification, clock high-water, `invoiceNumberFor` device series (OFF-05b only) |
| client-core unit | outbox ordering with `fast-check` (random captures, crashes between enqueue and send, duplicate sends), dependency blocking, failure classes, poison detection, 401 pause, rebase on server copies |
| API unit (Jest, money path mandatory) | every command kind applied/replayed/rejected; price book honour vs re-price; `allowUnavailable` only on the sync path; payment replay + fingerprint; drawer session-at-time and late cash; actor-at-capture; tenant isolation of `sync/commands` and `pos/changes` (another business's ids → generic error); change-log xid read under concurrent transactions |
| Sync fuzz (nightly) | real API on `pos_test` behind a chaos proxy; 10 000 iterations; invariants: one row per command id, payment sums match, nothing vanished, no `seq` reused |
| Native | `cargo test` and JVM tests for the new statements; Tauri WebDriver offline E2E; Android instrumented test with airplane mode and process kill |
| Hub | 1 hub + 3 clients in-process; kill the hub mid-order; partition; clock skew ±10 min; drain while new commands arrive |
| Drill | §12.5 |

---

## 16. Build plan (Q11)

One agent per item, in order. Effort: S 1–2 agent-days, M 3–5, L 6–10. Every item ships tests and passes `pnpm turbo run typecheck test build`; API items run the `money-path-reviewer` and `tenant-isolation-auditor` agents.

| # | ID | Scope | Depends on | Tests | Acceptance | Effort |
|---|---|---|---|---|---|---|
| 1 | **OFF-02a** Change feed + price book | `change_log`, `recordChange` in all writers (same tx), xid-safe `GET …/pos/changes`, `sync-state.changes`; `menu_revisions`, `tax_settings_history` written with every revision/save; pruning jobs | — | API unit incl. concurrent-commit test; tenant tests | A device offline 2 h catches up with one `changes` read per 500 rows; 410 path refetches | M |
| 2 | **OFF-02b** Offline grant (BE) | grant endpoint, signing key + rotation, `grant-keys`, `device_pin_users`, offline settings (window 24 h–5 d, caps), grant contents per §6.2 | TAURI-03 (built) | signature, contents per role, revoked/suspended refusal, personal device refusal | Grant issued only to shared, non-revoked devices; STAFF caps exclude approval | M |
| 3 | **OFF-02c** Client feed, grant, PIN | client reconcile through the feed; grant fetch/verify/store; device PIN set/unlock/lockout (Argon2id in Rust/Kotlin); clock high-water; `canWriteOffline()` beside `canReadOffline()`; offline user switch | 1, 2 | client-core unit; native tests for PIN | Reboot offline → PIN unlock → POS opens writable within the window; clock set back → writes blocked | L |
| 4 | **OFF-03a** Sync endpoint (BE, money path) | `POST …/sync/commands`, `sync_commands`, `device_sync_state`, capture signature + chain checks, `OfflineContext` into `createOrder`/`addItemsToOrder`/`cancelItem`/`applyDiscount`/`updateOrderStatus`/`bulkUpdateItemStatuses`/`recordKotPrint`/`createPayment`; client ids; price-book pricing; offline flags; merged redirect; actor-at-capture; payment replay fix (F2); move `priceSubmittedLines`/`priceOrder`/`canonical` to `@ocopus/domain` | 1, 2 | API unit for every row of §3.2 and §4 | Fuzz harness (API side) passes 1 000 iterations | L |
| 5 | **OFF-03b** Outbox + replayer (client) | statements v2; outbox, `device_seq`, `orders_local`; `applyCommand` reducer; replayer (batching, backoff, dependencies, poison, 401 pause); echo suppression; one path online and offline | 3, 4 | client-core unit + property tests; native conformance | Fuzz harness end to end, 10 000 iterations nightly green | L |
| 6 | **OFF-04** Offline POS flows | POS create, rounds, voids (+ VOID slip), discounts ≤ 20 %, complete/cancel, local KOT print with `localRef`/`callLabel`, provisional bill, KDS local bump; indicators, sync sheet, manager review screen (BE-OFF-09); Tauri first | 5 | Playwright + Tauri WebDriver offline E2E | §12.5 drill without payments: 0 lost, 0 duplicates | L |
| 7 | **OFF-05a** Invoice at sync | invoice date vs supply date on invoice/receipt, FY rule per CA answer, provisional bill copy, tracking-link invoice, receipts reprint; **gate: W7 answered by research (§18.2a); bucket offline sales by capture date** (a sale captured in one month and synced in the next is not handled: user decision 2026-10-16) | 6, CA | API unit (FY boundary in business tz) | CA reviews a sample provisional bill and synced invoice | S |
| 7b | OFF-05b Device series (only if the CA requires) | §7.6 | 6, CA | as Tauri OFF-05 | CA reviews Table 13 export | M |
| 8 | **OFF-06** Offline tenders | cash/terminal/UPI-unverified on device; caps; drawer session-at-time + late cash + heartbeat `outboxPending`; UPI to verify (BE-OFF-10/11); write-off line fallback | 7 | money-path unit; drill with payments | §12.5 drill with payments passes; drawer variances correct | L |
| 9 | **OFF-07** Offline approvals (built, §9.1) | manager device-PIN approval, limits in the grant, server re-check, owner alert over cap | 8 | unit + E2E | Approved discount syncs with `approvedBy`; over-cap flagged | M |
| 10 | **NAT-12** Android offline | v2 statements in `capacitor-store`, WorkManager drain, Keystore signing, PIN, all OFF-04/06/07 flows on Android | 6 (8, 9 for tenders/approvals) | instrumented tests, process kill | Drill on Android passes | L |
| 11 | **LAN-01** Hub server | `axum` HTTPS/WS, mDNS, trust from the cloud registry (`devices/keys`), designation, hub replica + durable outbox, online relay | 5 | Rust integration | LAN KDS receives orders via the hub while online | L |
| 12 | **LAN-02** Authority and failover (built, §10.9) | 40 s takeover, drain-then-handback, tills/KDS as hub clients, outlet call labels, transfer/merge under the hub, failover to autonomy | 11, 6 | hub partition drills | Internet down, LAN up → kitchen keeps receiving; 0 lost/duplicate | L |
| 13 | **NAT-13** Android hub client (built, §11.2) | native WS with pinned key, `NsdManager`, failover banner | 10, 12 | instrumented | Android KDS works through a hub outage drill | M |

Serial ≈ 15–21 agent-weeks plus the CA cycle and a pilot. Parallel pairs where safe: 1 ∥ 2; NAT-12 ∥ OFF-07; LAN-01 ∥ OFF-06 (different code). Remember the standing rule: one build agent at a time on the dev machine.

---

## 17. Risks

| # | Risk | Mitigation |
|---|---|---|
| R1 | CA rejects "invoice at sync" | OFF-05b is designed and sized; only OFF-05a waits on the answer |
| R2 | Price book misses an edge (combos, modifier groups changed) | Fallback is re-price + flag; fuzz with menu edits mid-outage |
| R3 | Duplicate or lost money records | Command-id dedupe in the same tx, signatures, fuzz harness as an exit criterion |
| R4 | Change-feed gaps | xid filter; 410 fallback to full refetch |
| R5 | Offline approval abuse | Caps, review queue, owner alert, audit |
| R6 | UPI marked paid that never arrived | Per-txn cap, verify list, receivable |
| R7 | Late cash confuses drawer counts | Session-at-time attach + visible recompute + close-time device warning |
| R8 | Hub complexity | Last; cloud-registry trust; manual designation; KOT printing fallback; skip if pilots don't need it |
| R9 | Android background limits drop syncs | WorkManager; drain also on next foreground |
| R10 | Grant window too long for a fired employee | Per-business window; `member:changed` clears PINs when online; replay checks role at capture |

---

## 18. Decisions for the user

### 18.1 default — confirm

1. **W1:** command log + one batch sync endpoint from day one.
2. **W2:** client-minted UUIDv7 ids for orders, lines and payments on the sync path (no id rewrite).
3. **W3:** commands signed at capture and hash-chained per device.
4. **W4:** honour verified offline prices from a 30-day menu price book; re-price + write-off only as the fallback (changes D15).
5. **W5:** drop the monolithic POS snapshot endpoint; use the read-layer families + the change feed.
6. **W11:** no offline writes in the web/PWA (changes D7).
7. Online and offline share one path on writing devices (the outbox even online).
8. Offline grant per device; window 72 h, per business 24 h–5 d (D4 kept).
9. Device PIN: 6 digits, Argon2id on the device, 5 tries → 15 min lock; removed on sign-out unless kept.
10. Past grant expiry: no new orders; reprints, KDS bumps and syncing still allowed.
11. Rounds offline only on this device's orders or pre-outage orders, with a confirm when another till last touched it.
12. Tenders: cash, standalone card terminal (last 4 + approval code), UPI as `unverified`; no integrated card or gateway.
13. Caps: ₹50 000 per device per offline period; ₹10 000 per UPI-unverified transaction.
14. UPI unverified settles the order and goes to a verify list; not received → receivable.
15. Drawer open/close/payout online only; offline cash attached to the session open at capture, late cash recomputes a closed session.
16. No refunds offline.
17. **W9:** offline approval with the manager's own device PIN; limits ≤ 50 % and ≤ ₹2 000 per order, ≤ ₹10 000 per device per offline period (changes D14).
18. Hub: one wired Windows PC, manual designation, trust from the cloud device registry, never numbers invoices (refines D17).
19. KOTs always print at the till while offline.
20. Offline tenders allowed on Android shared counters if W7 is confirmed.

### 18.2 CA — confirm

1. **W7 (central):** for restaurant service, may an outlet hand the guest a provisional bill during an outage and issue the tax invoice at sync (within days), relying on Rule 47's 30 days for services? Does this hold for takeaway too?
2. Invoice date = issue (sync) date with the supply date printed; and which FY's series an invoice for a 31 March supply synced on 1 April belongs to.
3. Tax rate applied = the rate in force at the supply (capture) time.
4. If W7 is refused: the device series format `INV2627/A100045` (≤ 16), one series per device per FY in Table 13, and how to report a lost device's unissued numbers (D8 amended).
5. An unconfirmed offline UPI payment treated as a receivable, not a cancelled invoice (D11).
6. B2B invoices online-only, IRN at issue; no B2B-heavy outlet above ₹5 cr until a real IRP integration exists (D12).
7. OFF-00's transition rule (`COMPACT_INVOICE_FORMAT_FROM`, D9) is still pending; unchanged by this brief.

### 18.2a CA questions: researched answers (2026-10-16)

These answers come from the statute, the rules and CBIC circulars, researched in place of waiting for a CA. They unblock OFF-05a, OFF-06 and OFF-07. **A CA should still sign them off before the first paying outlet goes offline in production.** The one narrow point (2b) is left unhandled by the user's choice.

1. **W7 holds, for dine-in and takeaway alike.**
   - Restaurant food is a supply of *services* (CGST Act Sch. II para 6(b)).
   - "Restaurant service" covers food consumed "on or away from the premises" (Notification 11/2017-CT(R) cl. (xxxii), as amended by 20/2019-CT(R)). CBIC Circular 164/20/2021-GST confirms it includes takeaway and door delivery.
   - For services, the tax invoice may be issued "before or after the provision of service" within **30 days** of the supply (s.31(2) read with Rule 47). The grant window (≤ 5 days) sits well inside that.
   - The law already allows not handing over an invoice at the moment of sale in one case: s.31(3)(b) with Rule 46's fourth proviso lets B2C supplies under ₹200 go without one, covered by a consolidated invoice at the end of the day.
   - **Limit:** bought-out goods sold on their own (bottled water or packaged snacks over a counter, not as part of the meal) are *goods*. A goods invoice is due at delivery (s.31(1)), so W7 doesn't cover them. Launch is restaurant-only, so this matters only for a future retail vertical. That vertical either uses the device series (2c) or doesn't sell offline.
2. **Dates and FY.**
   - (a) **Invoice date = issue (sync) date**, with the supply (capture) date printed on the invoice.
   - **Time of supply** = the earlier of the invoice date and the date payment is received (s.13(2)(a)). Offline cash is received at capture, so **tax is due in the capture period**, whatever the sync date. Our GST summaries must therefore bucket offline sales by `paidAt`/`client_captured_at`, not by invoice date.
   - The invoice takes the number from the series of the FY it is *issued* in (Rule 46(b): "unique for a financial year").
   - (b) A sale captured on 31 March and synced on 1 April has its tax in March (3B) but its invoice in the new FY's series, and GSTR-1 generally follows the invoice date. B2CS is reported as rate-wise totals, so either reporting month is mechanically possible.
   - **Not handled (user decision, 2026-10-16):** no flag and no special handling for a sale captured in one month and synced in the next; it is reported by its time of supply like every other offline sale.
   - (c) If ever needed, Rule 46(b) expressly allows numbering "in one or multiple series", so a per-device series (OFF-05b) is lawful as long as each series is consecutive and unique per FY within 16 characters. `INV2627/A100045` (15) complies.
3. **Rate = the rate at capture.** If the supply and the payment both came before a rate change and the invoice comes after it, the time of supply is the payment date and the **old rate** applies (s.14(a)(iii), the "two of three" rule). That matches the price book and `tax_settings_history`. If a later UPI payment reaches the bank more than 4 working days after a rate change, the bank credit date governs (s.14 proviso). That is rare, and handled by flagging, not by repricing.
4. **Device series:** not needed, because W7 holds. If it's ever wanted, 2(c) covers it. Report a lost device's unused numbers as cancelled in Table 13 for that series (the conservative reading). This is low stakes because the numbers were never issued.
5. **An unconfirmed or disputed UPI payment is a receivable (D11 confirmed).**
   - Indian GST has no bad-debt relief.
   - A s.34 credit note can't be issued only because the payment didn't arrive (CBIC FAQ 48). The output tax stays payable.
   - So the invoice stands, the balance re-opens as a receivable, and any write-off happens only for income tax.
6. **B2B online-only (D12 confirmed).**
   - Restaurants are not exempt from e-invoicing; Notification 13/2020-CT exempts only insurers, banks, NBFCs, GTAs, passenger transport and multiplexes.
   - B2B e-invoicing applies above **₹5 cr AATO**. The IRN must exist before the invoice is issued, and above **₹10 cr AATO** an invoice must be reported to the IRP within 30 days.
   - The B2C dynamic QR applies above ₹500 cr AATO. It's out of scope.
   - Keep "no B2B-heavy outlet above ₹5 cr until a real IRP integration" as a product rule.
7. **The OFF-00 transition rule (D9)** is a product decision, not a CA one. Rule 46(b) allows several series as long as each stays unique within the FY. We're pre-launch with no production invoices, so **use the compact format from launch**. For existing tenants the safe switch is at the next FY start. *(Built in OFF-05a: §7.4a.)*

Sources: [Rule 46 (CBIC)](https://taxinformation.cbic.gov.in/content/html/tax_repository/gst/rules/cgst_rules/active/chapter6/rule46_v1.00.html), [Section 31 (CBIC)](https://taxinformation.cbic.gov.in/content/html/tax_repository/gst/acts/2017_CGST_act/active/chapter7/section31_v1.00.html), [Circular 164/20/2021-GST](https://cbic-gst.gov.in/pdf/Circular-No-164-2021-GST.pdf), [Rule 47](https://gstzen.in/a/time-limit-for-issuing-tax-invoice-cgst-rule-47.html), [s.13 time of supply](https://gstgyaan.com/section-13-time-of-supply-of-services-for-levy-of-tax), [s.14 rate change](https://gstgyaan.com/section-14-time-of-supply-on-change-in-rate-of-tax), [restaurant service definition](https://taxguru.in/goods-and-service-tax/complete-guide-applicability-gst-restaurant-services.html), [no bad-debt relief](https://taxguru.in/goods-and-service-tax/non-payment-disputes-gst-seek-relief-portal.html), [e-invoice scope](https://tallysolutions.com/accounting/e-invoicing-rules-in-india/), [B2C QR](https://einvoice6.gst.gov.in/content/e-invoice-b2c-qr-code-applicability-penalty-contents-generation-exemption-list/).

### 18.3 Legal — confirm

1. Staff notice covers device PINs and offline order data on outlet devices (extends D21, D-R18).

### 18.4 User decisions (2026-10-16, OFF-04b)

Both reverse earlier decisions of this brief, after the owner's own tablet showed error stacks offline and couldn't sell (it was signed in as a personal device, so the gate said `not-shared`, and only class-A families were saved).

1. **Owner and manager personal devices can sell offline** (reverses §2.1 "no grant on personal devices"). A MANAGER+ member's own device in the app builds (Capacitor/Tauri, never the browser or the PWA) gets an offline grant like a shared device, listing only that person, with the same caps, signing, chain, replay and review. The device PIN is that person's own device PIN, set online. STAFF personal devices stay read-only offline. Unsent sales are protected through unpair/sign-out exactly as on shared devices. As built: §6.9.
2. **Owner and manager devices may persist class-B business figures** (reverses read-layer-brief §3 "money is never persisted"), encrypted at rest in the same device store, for the dashboard and Owner home: today's sales and orders, hourly buckets, the approvals list, alerts, outlets today, the payments list and summary. MANAGER+ roles only, never a STAFF device; the projection runs before persist (the payments list drops the guest's name and payment references); Owner home stays behind the owner lock offline. As built: read-layer-brief §3.4.

---

## 19. Amendments to existing specs (when the build starts)

- **tauri-offline-brief:** §3.5 rule 4 (id rewrite) → W2; §3.6 tables row (TABLE_OCCUPIED) → §4.3; §3.7 device series → conditional OFF-05b with the new format; §3.8 UPI via self-report → §8.2; §3.9 LAN pairing → §10.3; §5.1 BE-OFF-01 dropped, BE-OFF-03 required; §5.3 `idempotent_commands` → `sync_commands`; §8 phases 3–5 → §16 here; D7, D8, D10, D14, D15, D17 as marked.
- **native-apps-brief:** D-N14 (offline payments on Android) reopened by W7; NAT-12/13 scope per §11.
- **read-layer-brief:** §11 seams used as designed; `canWriteOffline` added beside `canReadOffline`.
- **PRD 00 §10:** FND-FR-65..74 rewritten for native-only offline writes (A2), command schema per §3.2.
- **PRD 03/04:** offline column per §2.2.

---

## 20. References

Reused from the Tauri brief (same numbers): [25] Rule 46, [27] e-invoice threshold, [28] 30-day IRN limit, [29] Table 13 mandatory, [30]–[36] vendor offline behaviour (Toast, Square, Petpooja, Loyverse, Restroworks), [38] `mdns-sd`, [39] axum WebSocket.

- [25] CGST Rule 46. https://taxinformation.cbic.gov.in/content/html/tax_repository/gst/rules/cgst_rules/active/chapter6/rule46_v1.00.html
- [27] E-invoicing at ₹5 cr. https://taxguru.in/goods-and-service-tax/invoicing-applicable-1st-august-2023.html
- [28] 30-day IRN reporting limit for AATO ≥ ₹10 cr from 1 April 2025 (e-invoice portal). https://einvoice6.gst.gov.in/content/revised-time-limit-for-e-invoice-reporting-for-businesses-with-aato-of-%E2%82%B910-crores-above/
- [29] Table 13 mandatory. https://www.taxscan.in/attention-gstr-1-1a-filers-new-filing-rules-you-must-follow/522913
- [30] Toast offline mode. https://support.toasttab.com/en/article/Using-Toast-in-Offline-Mode
- [31] Toast local sync hub. https://doc.toasttab.com/doc/platformguide/platformOfflineModeLocalSync.html
- [32] Square offline payments. https://squareup.com/help/us/en/article/7777-process-card-payments-with-offline-mode
- [34] Petpooja POS Local. https://blog.petpooja.com/industry-business-guides/petpooja-pos-local-that-keeps-data-in-house/
- [35] Loyverse offline. https://support.loyverse.com/en/articles/3178196-offline-use-of-loyverse-pos
- [40] GSTN advisory 1 May 2025: HSN in Table 12, Table 13 mandatory. https://www.taxmann.com/post/blog/hsn-dropdown-table-13-mandatory-in-gstr-1 · https://taxo.online/latest-news/02-05-2025-gstn-issued-advisory-relating-to-reporting-of-hsn-codes-in-table-12-and-list-of-documents-in-table-13-of-gstr-1-1a/
- [41] CGST Rules, Rule 47 (time limit for issuing a tax invoice for services). https://cbic-gst.gov.in/pdf/cgst-rules-30122017.pdf · https://gstzen.in/a/time-limit-for-issuing-tax-invoice-cgst-rule-47.html
- [42] CBIC Handbook on Invoicing under GST (June 2025). https://d23z1tp9il9etb.cloudfront.net/download/pdf25/Handbook_on_Invoicing_under_GST17-06-2025.pdf
- [43] Late invoice interest (secondary). https://www.taxilla.com/gst-invoice-time-limit-guide
- [44] Section 31(3)(b) and Rule 46 fourth proviso (consolidated invoice under ₹200). https://gstgyaan.com/rule-46-of-the-cgst-rules-tax-invoice · https://taxguru.in/goods-and-service-tax/tax-invoice-gst-section-31-cgst-act-2017.html
- [45] Petpooja offline billing and Captain app sync. https://www.petpooja.com/poss/captain-ordering-app · https://www.indifi.com/blog/how-are-payments-managed-on-petpooja/
- [46] Transactional outbox reads with `pg_snapshot_xmin` (PostgreSQL docs, snapshot functions). https://www.postgresql.org/docs/current/functions-info.html#FUNCTIONS-PG-SNAPSHOT

Not found in sources (flagged for the CA, not assumed): any circular or ruling applying Rule 47's 30 days specifically to restaurant service under Schedule II para 6(b).
