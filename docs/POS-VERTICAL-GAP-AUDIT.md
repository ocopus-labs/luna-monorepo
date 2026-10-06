# Universal-POS Gap Audit — Retail, GST/Compliance, Offline-First

**Date:** 2026-07-15
**Branch:** feat/customer-auth
**Author:** codebase audit (3 parallel deep-dives + synthesis)

## Context

A generic "features a universal POS needs" checklist (sourced from Indian GST-billing
vendor blogs) was reconciled against the actual repo. Finding: **the list largely
describes what is already built.** 38 backend modules cover invoicing, CGST/SGST/IGST,
e-invoice/IRN scaffolding, GSTR export, split payments, inventory, purchase orders,
loyalty, KOT/KDS, tables, reservations, appointments, analytics, an MCP AI-tool surface,
and accounting handoff (Tally/Zoho/Xero/QuickBooks). The plugin/toggle-per-business-type
architecture the checklist recommends already exists in
`apps/api/src/modules/business/config/feature-registry.ts`.

Reading the checklist as a **gap analysis** instead of a to-do list surfaced three areas
worth auditing in depth. Each was audited independently; results and a build-size-vs-payoff
ranking follow.

---

## The three bets, side by side

| | **Tax / GST / HSN** | **Retail path** | **Offline-first** |
|---|---|---|---|
| % already built | ~40% real, ~60% scaffold/stub | ~40% (strong on input side) | ~15% (capture only) |
| Full build to sellable | 9–13 wks | ~2–3 months | 15–22 wks (~4–5 mo) |
| Cheapest shippable slice | **~4 wks** → "GST-ready billing + reports" | None — gated on a migration | None — cross-cutting |
| Structural risk | Low — isolated in `tax/` | **High** — requires breaking the JSON-blob menu into a relational catalog | High — touches the entire money path |
| Breadth of payoff | **Horizontal** — every vertical, every business | New market (retail/grocery) | Enabler, not a revenue module |
| Fits modular-pricing wedge? | **Yes, directly** | Partially — a vertical, not a module | No — it's infrastructure |

## Ranking

1. **Tax/GST — best ratio, do first.** Only bet with a cheap shippable slice (~4 wks to
   "GST-ready billing + internal GST reports + compliant invoice document," i.e. everything
   except the GSP e-invoice integration). Horizontal — lifts every vertical at once. Maps 1:1
   onto the modular-pricing wedge (sell compliance as a paid module). E-invoice/IRN via a real
   GSP (ClearTax/Zoho/NIC) is the 3–5 wk follow-on and the actual competitive moat, sold as an
   upsell once demand exists.
2. **Retail — medium payoff, gated on one risky decision.** Input side (scanners, PO/GRN,
   barcode fields) is done. Remaining 60% hinges on one thing: **the `menu_items.categories`
   JSON blob must become an indexed relational catalog** before variants, per-item SKU,
   batch/lot, or 20k-SKU scale are possible. That migration is the real project; it also
   unblocks large-menu performance for restaurants.
3. **Offline-first — biggest bet, defer unless it's a distribution strategy.** ~4–5 months,
   foundational, an enabler rather than a revenue line. Worth it only if committing to
   tier-2/3 India as a go-to-market wedge. Existing prototype is a fine seed for the "capture"
   half; the "bill + sync + reconcile" half is essentially unbuilt.

## Fix regardless of roadmap: live inter-state IGST bug

`calculateTaxForOrder` decides intra- vs inter-state from `customerRegionCode`, but all three
call sites — `order.service.ts:360`, `customer-order.service.ts:508`,
`online-order.service.ts:764` — pass it as `undefined`, so it always falls back to the
business's own state → **the IGST branch is unreachable and every order is taxed CGST+SGST even
when the buyer is in another state.** Incorrect tax on real invoices today, independent of any
roadmap choice. Per the money-path rules this needs a fix + a unit test.

---

# Audit 1 — Retail vertical readiness

**Verdict:** ~40% of a real retail POS present. Strong on the *input* side (scanners, stock
receiving, PO/GRN, barcode fields on both models). The remaining ~60% is the hard structural
core: the sellable-product model is menu-shaped and the sell side cannot do fractional/weight
billing, variants, or true batch tracking.

### 1. Barcode scanning & barcode field — EXISTS (sell + stock sides)
- `MenuItem.barcode?` / `barcodeFormat?` — `menu/interfaces/menu.interface.ts:53-54`; DTO at
  `menu/dto/menu-item.dto.ts:168-176`, `:284-292`.
- Scan-to-add POS flow real & wired — `frontend/src/lib/components/pos/BarcodeScanner.svelte`
  supports camera (`BarcodeDetector`, lines 105-119) **and** USB keyboard-wedge scanners
  (lines 24-52). Consumed in `pos/new-order/+page.svelte:29,243-280,1052-1059,1363-1367`.
- Backend lookup `menu.service.ts:572-586` `getItemByBarcode`.
- Stock side: `InventoryItem.barcode` + `@@index([barcode])` — `schema.prisma:243-244,271`;
  barcode receiving `inventory.service.ts:576-623` (`findByBarcode`, `scanReceive`).
- **PARTIAL caveat:** sell-side lookup is an O(n) scan of a JSON blob — `MenuItem` is not a
  relational row; the whole menu lives in `menu_items.categories Json`
  (`schema.prisma:223-236`), `getItemByBarcode` does `menu.items.find(...)`
  (`menu.service.ts:577`). Fine for 200 items, a scaling problem for 20k SKUs.

### 2. SKU-based lookup & fast keyboard billing — PARTIAL
- SKU exists only on `InventoryItem` (`schema.prisma:242,266`). Sellable `MenuItem` has **no
  SKU field**. Fast billing = barcode only; no SKU/short-code text lookup, no PLU for loose items.

### 3. Batch / lot / expiry — PARTIAL (single-expiry only); true batching ABSENT
- `InventoryItem` has one `trackExpiry` + one `expiryDate` (`schema.prisma:251-252`). **No
  Batch/Lot model** anywhere. Cannot hold multiple batches with different expiries/costs; no
  FEFO/FIFO. Hard blocker for grocery/pharmacy.

### 4. Weight / loose / variable billing — ABSENT on the sell side
- `OrderItem.quantity` is `Int @default(1)` (`schema.prisma:576`) — cannot represent 0.75 kg.
  No price-by-weight/tare/scale. Asymmetry: stock side is decimal-ready
  (`InventoryItem.currentStock Decimal(10,3)` `:246`, units kg/g/l/ml) but none reaches the
  order line.

### 5. Product variants (size/color) & UoM — ABSENT (as true variants)
- "Variants" are menu **modifiers** (`MenuItemModifiers { sizes, spiceLevels, addOns... }`,
  `menu.interface.ts:9-15`) — price deltas, not variants with own SKU/barcode/stock. No variant
  matrix, no per-variant inventory, no UoM field on the sellable item.

### 6. "Catalog" (relabeled menu) — PARTIAL, still menu-shaped
- Relabel is cosmetic (`feature-registry.ts:67`). Structure is a menu: JSON category blob,
  kitchen routing, courses, spice levels, veg flags, foodCost. No retail catalog seed data
  (`getTemplatesForBusinessType` has no `retail` case → falls back to restaurant templates,
  `menu-templates.ts:1519-1535`). Inventory categories are 100% restaurant-shaped
  (`inventory.interface.ts:78-92`). Missing MRP-vs-selling-price, brand, HSN, pack size.

### 7. Purchase Orders / Supplier / GRN — EXISTS, supplier is a stub
- Full PO lifecycle `PurchaseOrder`/`PurchaseOrderItem` (`schema.prisma:1651-1686`); real
  transactional GRN with row-locks + over-receipt guard `purchase-order.service.ts:161-300`;
  auto-reorder cron.
- **Gap:** no `Supplier` model — `PurchaseOrder.supplierId` is a bare `String`
  (`schema.prisma:1654`) despite a `/inventory/suppliers` route. PO items reference stock
  `InventoryItem`, not sellable products (no cost→sell-price linkage, no landed cost).

### Build-size

| Gap | Size | Schema change |
|---|---|---|
| Fractional/weight billing | Medium | `OrderItem.quantity` Int→Decimal; add `unit`/`saleType`; audit every money-path calc assuming int qty |
| Product variants | Large | New `ProductVariant` model (SKU/barcode/price/stock); breaks the JSON-blob menu |
| True batch/lot + FEFO | Large | New `InventoryBatch`/`Lot`; rework receive + consume |
| Sellable-item SKU + fast code billing | Medium | Add `sku` to MenuItem; migrate menu to indexed rows |
| Supplier entity | Small–Medium | New `Supplier` + FK from PO |
| Retail catalog reshape | Medium | Retail fields (MRP/HSN/brand), retail templates/taxonomy, conditional UI |
| Barcode/USB scanner/PO/GRN/reorder | Done | none |

**Pivot:** the two Large items both require breaking `menu_items.categories Json` into
relational rows — that migration is what the whole retail vertical hinges on.

---

# Audit 2 — GST / Tax / Compliance

**Verdict:** well-structured scaffold with real calculation math but **no government
integration** and a critical wiring bug that disables inter-state tax. Demo-ready, not
filing-ready. ~60% of a sellable compliance module is missing.

### 1. CGST/SGST/IGST calc — PARTIAL (calc real, inter-state dead in practice)
- Math correct in isolation (`tax-calculator.ts:38-56`); multi-rate supported (per-item rate;
  `regime-config.ts:133` standard rates `[0,5,12,18,28]`).
- **Critical bug:** inter-state detection needs `customerRegionCode` (`tax-calculator.ts:25-29`)
  but all call sites pass it undefined (`order.service.ts:360`,
  `customer-order.service.ts:508`, `online-order.service.ts:764`) → IGST branch unreachable;
  every order taxed CGST+SGST.

### 2. E-invoice / IRN — STUB/MOCK
- `irn-generator.ts:26` computes a local `SHA-256(...)` — not a government IRN. `einvoice.service.ts:34-40`
  says "NIC API integration is stubbed"; status hardcoded `'generated'` (`:92`). No HTTP client,
  no GSP/IRP auth, no signed invoice, no QR, no B2B JSON. E-way bill also fake (`:162-164`).
- Missing to sell: real GSP integration (auth flow, IRP payload, IRN+signed-QR persistence,
  cancellation). Single biggest gap.

### 3. GSTR-1 / GSTR-3B export — PARTIAL (summary, not filing JSON)
- `tax-export.service.ts` produces a useful GSTR-1-*shaped* breakdown (B2B/B2C-L/B2C-S/HSN,
  `:292-365`; CSV `:574-693`) but **not** GSTN offline-utility JSON; no GSTR-3B. Derived from
  always-intra-state data (see #1), so inter-state rows never populate; B2C-Large uses a static
  business `placeOfSupply` not the transaction's.

### 4. HSN/SAC codes — STUB (free-text only)
- No HSN/SAC master table (no schema column). `taxCode` is optional free-text on the menu JSON
  (`menu.interface.ts:50`), loose regex only. Reports fall back to `'NA'`. No lookup/search/seed.

### 5. Sequential invoice numbering — PARTIAL-REAL (atomic, gap risk on failure)
- Real per-business per-FY counter `InvoiceCounter` (`schema.prisma:984-995`, unique
  `[restaurantId, financialYear]`), atomic increment `tax.service.ts:166-186` — race-safe.
- **Gap:** `generateInvoiceNumber` opens its own nested `$transaction` (`:166`) inside the
  payment tx; if the outer rolls back after allocation → burned number → gap. Allocated only on
  `paid`; cancel/refund leaves holes. GST needs a gapless series with documented cancellations.

### 6. Place-of-supply + amount-in-words — STUB (both absent on the document)
- POS stored only as a static business setting (`tax.interface.ts:10`), never per-transaction,
  never rendered on invoice/receipt. **Amount-in-words does not exist anywhere** (grep empty).
  PDF invoice (`pdf.service.ts:198-400`) is clean but has no POS, no recipient GSTIN block, no
  amount-in-words, no reverse-charge flag, no "Tax Invoice" caption.

### 7. Tax settings / GSTIN — PARTIAL-REAL
- Settings in `restaurant.settings.tax` JSON, transactional + audit log (`tax.service.ts:51-126`).
- **GSTIN validation is production-grade** — 15-char format, state code 01-38, mod-36 checksum
  (`tax-validators.ts:8-42`).
- **Composition/registration-type is a STUB:** `compositionScheme` boolean exists
  (`tax.interface.ts:9`) but no calc path reads it; a composition dealer must not collect GST yet
  the calculator always applies full CGST/SGST. GSTIN never verified against GSTN (format-only).

### Sellability

| Item | Status | Sellable today? |
|---|---|---|
| CGST/SGST/IGST calc | PARTIAL (inter-state broken) | No — fix wiring first |
| E-invoice/IRN | STUB | No — no GSP |
| GSTR-1/3B export | PARTIAL | Soft — "GST reports", not filing |
| HSN/SAC master | STUB | No |
| Invoice numbering | PARTIAL-REAL | Mostly — close gap risk |
| POS + words on invoice | STUB | No — not a compliant tax invoice |
| Tax settings / GSTIN | PARTIAL-REAL | GSTIN yes; composition missing |

**Sellable today, honestly:** GSTIN validation, per-business tax config, intra-state multi-rate
GST calc, sequential invoice numbers, internal GST summary/CSV. Market as "GST-ready billing,"
not "e-invoicing / return filing."

### Build-size (1 mid-senior backend dev)
- Fix inter-state wiring + per-invoice POS capture: 3–5 days
- Amount-in-words + GST-compliant invoice/receipt template: 3–4 days
- HSN/SAC master import + search + rate suggest: 4–6 days
- Gapless numbering hardening + cancellation register: 2–3 days
- Composition/registration-type handling: 2–3 days
- GSTR-1 (+3B) government-schema JSON export: 1.5–2 wks
- **Real e-invoice/IRN + e-way bill via a GSP:** 3–5 wks (dominant cost; +ongoing GSP fees)
- **Total to a genuinely sellable module: ~9–13 wks;** credible "GST Reports + compliant
  invoicing" tier (everything except e-invoice/IRN): **~4 wks.**

---

# Audit 3 — Offline-first capability

**Verdict:** a thin but genuine offline order-*capture* path exists (IndexedDB queue + reconnect
sync), well beyond asset caching. But it is **not** offline-first billing: you can capture an
unpaid order offline, but cannot take payment / print a receipt offline, there is **no
order-level idempotency** (replays duplicate), **no conflict resolution**, and coverage is a
single mutation type.

### 1. Service worker / PWA caching — EXISTS (read-only)
`frontend/vite.config.ts:12-114` (SvelteKitPWA + Workbox): fonts CacheFirst (`:57-84`),
`/api/auth/*` NetworkOnly (`:86-93`), `/api/*` NetworkFirst 5-min TTL (`:94-111`), nav requests
unhandled (`navigateFallback: null`, `:52-55`). No `workbox-background-sync` — SW does not queue
writes; the app-level queue does.

### 2. Client local persistence — PARTIAL (order create only)
`frontend/src/lib/utils/offline-store.ts` — hand-rolled IndexedDB (DB `restaurantpro-offline`),
stores `offline-orders` (client UUID key) + `menu-cache`. Only new-order creation is queued, only
in the `!navigator.onLine` branch (`pos/new-order/+page.svelte:676-692`); payload has **no
payment**. Tables cached in memory only, not IDB (`pos-cache.ts:57-66`) — table selection breaks
offline after TTL. No queue for add-items/status/discounts/refunds/table sessions/loyalty/payments.

### 3. Sync engine — PARTIAL (blind replay, no conflict handling, no idempotency)
`offline-sync.ts:11-44` replays pending orders via `createOrder`, triggered only by the
`window 'online'` event (`offline-indicator.svelte:20-23`). **No idempotency key sent** (local
UUID not transmitted; `api/order.ts:166-173`) → lost response replays as a duplicate. No conflict
resolution, no retry/backoff, no Background Sync, no sync-on-load; failures vanish into
`console.error`.

### 4. Backend idempotency — Order ABSENT / Payment EXISTS (online-only)
- **Orders: ABSENT.** No `idempotencyKey`/`clientId` in order service/dto/model. `createOrder`
  mints a fresh order number inside `$transaction` (`order.service.ts:262,302,411`); nothing
  dedupes a replay.
- **Payments: EXISTS but online-only.** `Payment.idempotencyKey` unique
  (`schema.prisma:614,639`), enforced `payment.service.ts:57-66,153-167`. But key is generated
  client-side at call time (`api/payment.ts:157`) and payment runs only in the online flow — not
  persisted with the offline order, so useless for offline replay.

### 5. Optimistic UI / offline indicator — EXISTS (basic)
`offline-indicator.svelte` mounted app-wide; orange "offline — saved locally" + pending count,
blue "pending sync" banner. Billing UI (payment dialog, receipt, KOT) all assume a server
round-trip. (Minor: banner uses raw `bg-orange-500`/`bg-blue-500` — violates the design-token
rule.)

### Missing for true offline-first billing
1. Order idempotency — `clientOrderId` column + unique constraint; upsert/no-op on replay.
2. Offline payment + receipt — queue payments (persist idempotency key), allocate numbers /
   reserve ranges per device, render receipts/KOT locally.
3. Full mutation outbox — generalize beyond "new order" with per-op idempotency + ordering.
4. Conflict resolution + server re-validation on sync; recovery UI for rejected orders.
5. Offline read-data — persist tables/customers/tax/loyalty to IDB (only menu today).
6. Sync robustness — Background Sync API, retry/backoff, sync-on-load, pending-orders screen.
7. Multi-terminal consistency — order-number reservation ranges per device.
8. Inventory/loyalty side-effects — deferred/optimistic reconcile at sync.

### Build-size — LARGE (confirmed)
Current footprint ~4 small files (~240 LOC total) — a prototype. Rough sizing (senior full-stack):
backend idempotency/dedup ~1.5–2 wks; client outbox generalization ~3–4 wks; offline
payment/receipt/KOT + number reservation ~2–3 wks; sync engine (Background Sync/retry/conflict/
recovery) ~3–4 wks; offline read-data ~1–1.5 wks; multi-terminal + reconcile ~2–3 wks;
hardening/QA under flaky network ~2–3 wks. **Total ≈ 15–22 person-weeks (~4–5 months solo).**

---

## Recommended sequencing

1. **Now:** fix the inter-state IGST bug (+ unit test). Correctness liability, ~1–2 hrs.
2. **Near-term revenue:** build the ~4-wk "GST compliance" paid slice (everything except GSP
   e-invoice). Best ROI, horizontal, fits the modular-pricing wedge.
3. **Upsell:** e-invoice/IRN via a real GSP (3–5 wks) once demand is proven — the actual moat.
4. **On retail demand:** scope + execute the JSON-blob-menu → relational-catalog migration (the
   gate); then variants, decimal qty, batch/lot, supplier entity.
5. **Only if committing to tier-2/3 distribution:** the offline-first foundational bet (~4–5 mo).
