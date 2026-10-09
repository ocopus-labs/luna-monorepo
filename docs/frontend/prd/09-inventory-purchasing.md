# PRD 09 — Inventory and purchasing

- **Status:** Draft · **Owner:** product · **Last updated:** 2026-10-09
- **Scope:** parity with the current app plus every audit fix and launch decision. Planned features that don't exist yet are out of scope (see GAPS.md "Out of scope", including its 2026-10-06 update). **Supplier CRUD is in launch scope** (FIX-LOG Decision 2026-10-06, BE-21).
- **Widened 2026-10-09 (inventory-brief D1, §10.1):** recipes per catalog item, size, add-on and library option, unit conversion, consumption at commit with exact reversal, auto-86, stock counts with tolerance and variance, wastage and refund restock are **in scope**. The build spec is [inventory-brief.md](../design/inventory-brief.md) (phases A–C, `BE-INV-*`); where this PRD and the brief disagree, the brief's §10 decisions win. Inventory is optional at every level (D24): the business feature, sales deduction, availability per channel, "Stop selling when out" per catalog item, and `track_stock` per ingredient.
- **Builds on:** [00-foundations.md](00-foundations.md) for personas, roles, tenancy, errors, data-fetching, design system and shared packages. Shorthand: **F§2** roles & permissions, **F§4** capability map, **F§6** data fetching, **F§7** errors, **F§12** formatting/timezone, **F§13** design system.

## 1. Problem and goals

Inventory tracks stock of ingredients and goods, the movements that change it, and the purchase orders (POs) that replenish it. Today no PO can be created (the suppliers call 404s inside the same load, FE-06), suppliers have no backend at all, export always 404s (FE-02), receive can over-credit stock (CAT-08), STAFF can set arbitrary stock (CAT-24), and most of the API (low stock, expiring, barcode receive, movement history, auto-reorder) has no UI.

| # | Goal (measurable at launch) |
|---|---|
| G1 | A manager can create a supplier, raise a PO against it, send it and receive it in full or in parts, end to end. |
| G2 | Stock only changes through a recorded transaction, and a received PO line can never credit more than ordered (double-submit and concurrent tests). |
| G3 | Every role sees exactly the actions the backend allows (0 action-level 403s in the role e2e matrix). |
| G4 | No inventory list shows stale data after its own mutation, and no load failure renders as "no items". |
| G5 | Export downloads a CSV in production (URL built from the API base). |

## 2. Personas and roles

> **VIEWER role removed (decision 2026-10-07).** The business `viewer` role no longer exists (existing members were migrated to `staff`). VIEWER columns, rows and criteria below are void; where a read-only rule also names ACCOUNTANT it still applies to ACCOUNTANT.

Personas per F§2. All routes require feature `inventory` (`@RequireBusinessFeature('inventory')` on inventory and purchase-order controllers; the new suppliers controller must carry it too).

| Capability | Backend `@BusinessRoles` | Rebuild UI |
|---|---|---|
| List items, stats, item, SKU, movement history, low stock, expiring, barcode lookup | any member | any member |
| Create / edit item | BUSINESS_OWNER, FRANCHISE_OWNER, MANAGER | same |
| Stock movement `add` (`POST …/inventory/:id/movements`) | owner, franchise owner, manager, STAFF; **STAFF without a cost** (403 `STOCK_ACTION_NOT_ALLOWED` on `unitCost`) | same |
| Stock movement `waste` | STAFF+ with a required reason code (422 `REASON_REQUIRED`) | same |
| Stock movement `remove`, `adjust` | MANAGER+ (403 `STOCK_ACTION_NOT_ALLOWED` for STAFF; BE-INV-06, CAT-24) | MANAGER+ |
| Costs, values, food cost | OWN/FO/MGR/ACCT; left out of every response for STAFF (D19) | same |
| ACCOUNTANT | read everything (with costs) and export; no writes (`inventory:read`, `inventory:view_cost`, `inventory:export`) | same |
| Receive against a **sent** PO | MGR+ today; STAFF to be added in phase C (D14) | same |
| Scan-receive | owner, franchise owner, manager, STAFF | same |
| Delete item | BUSINESS_OWNER, FRANCHISE_OWNER **only** | owners only |
| Export CSV | SUPER_ADMIN, FRANCHISE_OWNER, owner, MANAGER | same |
| Reorder suggestions, demand prediction | owner, franchise owner, manager | same; hidden for others (no swallowed 403) |
| PO list / view | any member | any member |
| PO create, send, receive, cancel; auto-reorder rules | owner, franchise owner, manager | same |
| Suppliers read | **new (BE-21):** any member | any member |
| Suppliers create / edit / archive / delete | **new (BE-21):** owner, franchise owner, manager | same |

Sources: [stock](../current/pages/(protected)/[business]/[slug]/inventory/stock/page.md#access), [purchase-orders](../current/pages/(protected)/[business]/[slug]/inventory/purchase-orders/page.md#access), [purchase-orders/new](../current/pages/(protected)/[business]/[slug]/inventory/purchase-orders/new/page.md#access), [suppliers](../current/pages/(protected)/[business]/[slug]/inventory/suppliers/page.md#access); CAT-24. Gates via `can(action)` (F§4).

## 3. Scope

- **In:**
  - Stock: [inventory/stock](../current/pages/(protected)/[business]/[slug]/inventory/stock/page.md): items, stats, movements, low stock, expiring, barcode lookup and scan-to-receive, export, reorder suggestions and demand table.
  - Suppliers: [inventory/suppliers](../current/pages/(protected)/[business]/[slug]/inventory/suppliers/page.md), built for real (model, migration, controller, UI).
  - Purchase orders: [inventory/purchase-orders](../current/pages/(protected)/[business]/[slug]/inventory/purchase-orders/page.md) and [new](../current/pages/(protected)/[business]/[slug]/inventory/purchase-orders/new/page.md): create, send, receive, cancel, auto-reorder rules.
  - Inventory nav entries for stock, POs and suppliers.
- **Out / non-goals:**
  - `transfer` transactions between outlets (no destination model).
  - Stock valuation/COGS reports, supplier invoices/payments, per-supplier totals (`INVENTORY-SUPPLIERS-SA-03`, GAPS §5 P2).
  - ~~Recipe deduction changes (combo expansion, modifier deductions, refund restock; CAT-29).~~ **In scope** since 2026-10-09 (D1): see inventory-brief §6.3, §8.
  - ~~Recipe editing itself (PRD 08 `CAT-FR-20`).~~ **In scope** (D1, D6): recipes are edited on the catalog item (PRD 08 `CAT-FR-20` as amended).
  - Non-GST supplier tax ids (VAT numbers, EIN, ABN): hidden at launch, validator stays regime-generic (FIX-LOG 2026-10-06, India-only launch).
  - A create-then-send two-call PO path (replaced by the atomic call; Q23).

## 4. User stories

- `INV-US-01`: As a manager, I want to keep a supplier list, so that POs name a real supplier and I can contact them.
- `INV-US-02`: As a manager, I want to raise a PO from low-stock items or reorder suggestions and send it.
- `INV-US-03`: As staff receiving a delivery, I want to scan items and record what arrived, so that stock is right without typing.
- `INV-US-04`: As a manager, I want to record waste and corrections with a reason and see each item's movement history.
- `INV-US-05`: As an owner, I want to see what's low or expiring, and export stock for my accountant.
- `INV-US-06`: As a manager, I want auto-reorder rules so routine items reorder themselves as draft POs.

## 5. Functional requirements

### 5.1 Stock list and items

| ID | Requirement | Acceptance criteria (testable) | Traces to |
|---|---|---|---|
| `INV-FR-01` | Inventory pages and nav are gated on `inventory` via the capability map; `FEATURE_DISABLED` renders the feature-disabled state. | With `inventory` off: no nav entries; direct URL renders feature-disabled; no list request succeeds. | GAPS-36; stock "Redirects and guards" |
| `INV-FR-02` | Settled independent loads (F§6): items, stats, reorder suggestions, demand prediction. Suggestions/demand load only for MGR+. | Items 500 → error with retry while stats render; STAFF make no prediction requests. | `INVENTORY-STOCK-MF-04`; GAPS-13 |
| `INV-FR-03` | Stats cards come from `GET /inventory/stats`, never from the loaded page. | With 3 pages of items, "low stock" count equals the stats response. | `INVENTORY-STOCK-MF-03` |
| `INV-FR-04` | Server-side filters in the URL: `category`, `lowStock`, `status`, `active`, `limit`, `offset`. Name/SKU search needs BE-47; until then the search box is hidden (SKU exact match via `GET sku/:sku` is offered). | A low-stock item on page 3 appears with `lowStock=true`; reload keeps filters. | `INVENTORY-STOCK-MF-06`, `-SA-06`; GAPS-17; BE-47 |
| `INV-FR-05` | Per-action gating exactly as §2. | Role matrix e2e: STAFF see adjust (add/waste) and scan-receive only; MANAGER no delete; owner all; VIEWER read-only; no export for STAFF/VIEWER. | `INVENTORY-STOCK-MF-05`; GAPS-35 |
| `INV-FR-06` | Item create/edit schema (`packages/validation`): name and SKU trimmed non-empty; category and unit from `packages/domain` lists shared with the backend; `minimumStock` ≥ 0; `costPerUnit` money ≥ 0; `currentStock` ≥ 0 on create only; `trackExpiry` ⇒ `expiryDate` (business-timezone date). Edit never sends `currentStock`. | Edit body has no `currentStock`; unit outside the enum can't be chosen; expiry date stored is the business-tz date picked. | `INVENTORY-STOCK-MF-08`; GAPS-41, GAPS-46 |
| `INV-FR-07` | Stock transaction dialog: type `add` / `remove` / `adjust` (set absolute) / `waste`; quantity > 0 (3 dp); reason required for `remove`, `adjust`, `waste`; preview "current → resulting"; resulting stock ≥ 0 or the confirm is disabled; types offered per role (§2). | STAFF see only Add and Waste; Waste without reason is refused client-side, and a STAFF `waste` with an empty reason gets a 400 from the server (CAT-24); `adjust` to 12 on a stock of 20 sends `{type:'adjust', quantity:12, reason}`. | `INVENTORY-STOCK-SA-01`; CAT-24; Q20 |
| `INV-FR-08` | Movement history from paginated `GET :id/transactions` (type, qty, previous → new, reason, user, time in business tz), not the embedded JSON array. | Item with 120 movements shows page 1 of 3; times render in business timezone. | `INVENTORY-STOCK-SA-02`; CAT-31; F§12 |
| `INV-FR-09` | Low-stock and expiring views (`GET low-stock`, `GET expiring?days=`) with "Add to PO" per row (MGR+). Low stock means **at or below** `minimumStock`, matching the server (`calculateStatus`: `currentStock <= minimumStock`; `low-stock` returns `low_stock` and `out_of_stock` items). | An item at or below `minimumStock` appears in Low stock, including one exactly at `minimumStock` and one at 0; selecting 3 and "Create PO" opens INV-FR-22 prefilled. | `INVENTORY-STOCK-SA-03`, `-SA-05` |
| `INV-FR-10` | Delete item (owners only): confirm lists linked menu items and states their recipes will lose this ingredient and food cost will be recalculated. | Delete an ingredient linked to 2 dishes: confirm names both; after delete, the dishes' recipes no longer list it. | `INVENTORY-STOCK-MF-07`; CAT-02 (fixed, C7) |
| `INV-FR-11` | Export CSV (MGR+) through the client-core URL builder and blob download (401/503 handled), with the current category filter. | Production build downloads `inventory-YYYY-MM-DD.csv` (business-tz date); no string literal `/api/` in source (lint). | `INVENTORY-STOCK-MF-01`; FE-02; GAPS-52, GAPS-53 |
| `INV-FR-12` | Mutations apply their response locally and invalidate `inventory.*` keys (and `catalog.items` when recipes are affected); nothing re-reads through a shared/TTL cache. | Add an item then refetch → it stays; adjust stock → card and stats update without reload. | `INVENTORY-STOCK-MF-02`; GAPS-15; BE-46 |
| `INV-FR-13` | Barcode: lookup by scanner (keyboard-wedge) or camera via `GET lookup?barcode=`; scan-to-receive via `POST scan-receive` with quantity. The matched item's name and SKU are shown for confirmation before stock changes. Unknown barcode offers "Create item with this barcode" (MGR+). | Scanning a known code shows "Flour · SKU-12 · 4 kg in stock"; confirming +5 records an `add` transaction. Unknown code never changes stock. | `INVENTORY-STOCK-SA-04`; CAT-33 |
| `INV-FR-14` | Reorder suggestions and demand table (MGR+), each suggestion with "Create PO". Names come from the server (CAT-36 fix). | Clicking "Create PO" on a suggestion opens a draft with that item and the suggested quantity. | `INVENTORY-STOCK-SA-05`; `INVENTORY-PURCHASE-ORDERS-NEW-SA-02`; CAT-36 |
| `INV-FR-15` | Recipe units **convert** (amended 2026-10-09, BE-INV-03): stock is held in a base unit per family (g, ml, pc); a recipe line is entered in any unit of the ingredient's family or one of its custom units ("Bag" = 25 kg, "Cup" = 120 g) and stored as `qty_base`; a unit outside the family is a 422 `UNIT_INCOMPATIBLE`. The unit lock is dropped. The base family can't change once an item has stock, movements or recipe lines (422 `UNIT_FAMILY_LOCKED`); the display unit can. The item detail shows "Used in" from `recipe_lines`. | 120 g against an item stocked in kg deducts 120 g and costs ₹45.60 at ₹380/kg; "50 ml" on a weight item is refused; changing kg → g display is free; kg → L on an item with stock is refused. | CAT-05; BE-INV-03, BE-INV-10; PRD 08 `CAT-FR-20` |
| `INV-FR-32` | Each item shows a stock status badge from its server `status` (`in_stock` → In stock, `low_stock` → Low, `out_of_stock` → Out, **`count_needed` → Count needed** (negative on hand: sales used more than the last count; amended 2026-10-09), `discontinued` → Discontinued; labels and token mapping from `packages/domain` `STOCK_STATUS_LABELS`), never a client ratio of `currentStock` to `minimumStock`. The server rule is out of stock at `currentStock <= 0`, low at `currentStock <= minimumStock`, else in stock. Tokens: `success` / `warning` / `destructive` / `muted`, always with text (00 §13). | Server `status: low_stock` for an item at `currentStock = minimumStock = 5` shows "Low stock"; at 0 it shows "Out of stock"; at 6 "In stock". No code in `apps/web` compares `currentStock` with `minimumStock` (lint/test). | `INVENTORY-STOCK-SA-07`, design-refs R09 |

### 5.2 Suppliers (built for real, BE-21)

| ID | Requirement | Acceptance criteria (testable) | Traces to |
|---|---|---|---|
| `INV-FR-16` | Suppliers page and nav ship with BE-21; the capability map marks them unavailable until the backend is deployed (never a dead page). | Without BE-21: no nav entry, no 404s. With it: list renders from `GET /suppliers`. | `INVENTORY-SUPPLIERS-MF-01`; GAPS-40; FE-06; Decision 2026-10-06 |
| `INV-FR-17` | List: server pagination, name search, `status` filter (active/inactive) in the URL; error, empty and data states; list derived from load data. | Page 2 shows different suppliers; 500 shows error with retry, not "No suppliers yet". | `INVENTORY-SUPPLIERS-MF-02`, `-MF-04` |
| `INV-FR-18` | Create/edit (MGR+): `name` 1–100 trimmed, unique per business case-insensitively (409 shown on the field); `contactPerson` ≤ 100; `phone` ≤ 30 (normalised by the shared phone util); `email` valid; `address` ≤ 500; `categories` from the inventory category list; `paymentTerms` ≤ 100; `notes` ≤ 1000; `taxId` optional, labelled "GSTIN" at launch and validated as a GSTIN (15 characters: 2-digit state code, 10-character PAN, entity code, `Z`, check character; uppercased before send); `status`. The tax-id validator is chosen by regime in `packages/validation`; only GST is offered at launch. Same schema for create and edit; cleared fields sent as `null`. | Duplicate name → "A supplier named X already exists"; clearing email sends `email: null`. `27AAPFU0939F1ZV` is accepted; `27AAPFU0939F1Z` (14 chars) and lower-case input are normalised or refused with "Enter a valid 15-character GSTIN"; an empty GSTIN saves. The server rejects an invalid GSTIN with 400 (BE-21). | `INVENTORY-SUPPLIERS-SA-01`, `-MF-03`; GAPS-41/42; Q21; FIX-LOG 2026-10-06 (India-only launch) |
| `INV-FR-19` | Archive (status `inactive`) and restore. Delete only when no PO references the supplier; otherwise the 409 offers Archive. Inactive suppliers aren't offered for new POs but still display on existing ones. | Deleting a supplier with 1 PO → 409 → "Archive instead"; archived supplier absent from the PO picker, present on its old PO. | `INVENTORY-SUPPLIERS-SA-01` |
| `INV-FR-20` | Supplier detail: contact details and that supplier's POs (PO list filtered by `supplierId`). | Detail shows the 3 POs raised against it, newest first. | `INVENTORY-SUPPLIERS-SA-01` (history list only; totals out of scope) |
| `INV-FR-21` | Role gating: reads any member, writes MGR+ (§2). | VIEWER sees the list with no Add/Edit/Archive/Delete. | `INVENTORY-SUPPLIERS-MF-03` |

### 5.3 Purchase orders

| ID | Requirement | Acceptance criteria (testable) | Traces to |
|---|---|---|---|
| `INV-FR-22` | Create PO (MGR+, gated before the form renders): supplier picker (active suppliers, searchable, inline "New supplier" for MGR+); item picker server-searched and paged (no 100-item cap); lines `quantity` > 0 (3 dp), `unitPrice` money ≥ 0 defaulting to `costPerUnit`; `orderDate` defaulting to today in the business timezone; `expectedDate` ≥ `orderDate`; notes ≤ 1000; unsaved-changes guard. Items and suppliers load independently. | 150-item business: item 140 is findable. Expected date before order date blocks submit. Navigating away with lines asks to confirm. STAFF opening `/new` get the forbidden state. | `INVENTORY-PURCHASE-ORDERS-NEW-MF-01..06`, `-SA-01`, `-SA-03`; GAPS-46 |
| `INV-FR-23` | "Save as draft" and "Save & send". "Save & send" is one atomic call, `POST purchase-orders` with `status: 'sent'` (Q23, BE-21); there is no create-then-send partial-success path. Create is keyed per attempt (F§6) so a retry never creates twice. | "Save & send" makes exactly one request and the PO is `sent`; a forced 500 leaves no PO (no draft row); retrying with the same key creates one PO. "Save as draft" creates a `draft`. | `INVENTORY-PURCHASE-ORDERS-NEW-MF-07`; GAPS-23; Q23; BE-21 |
| `INV-FR-24` | PO list: server `status` and `supplierId` filters and pagination in the URL; columns show supplier **name**; auto-reorder POs are labelled from `source = auto_reorder` (a source flag, not a supplier; Q22); reachable from inventory nav. | `?status=sent` lists only sent POs; a PO with `source: auto_reorder` shows an "Auto-reorder" badge plus its supplier name or "No supplier"; no supplier named "auto-reorder" exists after migration. | `INVENTORY-PURCHASE-ORDERS-MF-01`, `-MF-06`, `-MF-07`; FE-06 |
| `INV-FR-25` | PO detail: number, supplier, status, order/expected dates (business tz), notes, lines (ordered, received, remaining, unit price, line total) and totals from the server. | Totals equal the server response; no client sum shown as authoritative. | PO "View details" |
| `INV-FR-26` | Send (draft → sent), MGR+. A draft without a supplier (auto-reorder) must get one before send. | Sending a supplier-less draft prompts for a supplier first. | PO "Mark as sent"; INV-FR-31 |
| `INV-FR-27` | Receive (status `sent` or `partially_received`), MGR+: the PO is refetched when the dialog opens; each line's entry is capped at remaining; duplicate lines aren't possible in the payload (422 `RECEIVE_DUPLICATE_LINE`); one in-flight receive per PO with an **idempotency key per attempt** (a retry returns the first result); server 400/409 shown and the PO refetched. **Receiving tolerance (amended 2026-10-09, D14, phase C):** ±2 % closes a weighed line; over-receipt up to +10 % with a reason; beyond is refused (`RECEIVE_OVER_TOLERANCE`); short beyond 2 % stays open or is closed short with a reason; billed on the actual weight; each receive is a receipt row. | Double-click sends one request. Two tabs receiving the full quantity: the second gets an error and a refreshed PO; stock rises once (BE-INV-01 shipped in phase A: PO row lock, increment, conditional status). 9.85 of 10 kg closes the line (phase C). | `INVENTORY-PURCHASE-ORDERS-MF-03`; CAT-08; BE-INV-01, BE-INV-14 |
| `INV-FR-28` | Cancel (not `received`/`cancelled`), MGR+, with confirm stating already-received stock stays. | Cancel a partially received PO → status cancelled, stock unchanged. | PO "Cancel" |
| `INV-FR-29` | Mutations apply their response locally and invalidate `purchaseOrders.*` and affected `inventory.*` keys. | After receive, the stock list shows the new quantity without reload. | `INVENTORY-PURCHASE-ORDERS-MF-04`; GAPS-15 |
| `INV-FR-30` | Only ids from this business's own lists are sent (inventory items, suppliers). | Contract test: PO request item ids all come from the tenant item query. Backend rejects foreign ids (CAT-07). | CAT-07; F§2 tenancy |
| `INV-FR-31` | Auto-reorder rules editor (MGR+): per inventory item, enabled, reorder point ≥ 0, reorder quantity > 0, and default supplier (BE-21 extension). Rules for inactive items are flagged. Auto-created POs arrive as drafts. | Saving a rule upserts via `POST auto-reorder/rules`; the list reflects the response; an inactive item's rule shows "Item inactive; rule won't run". | `INVENTORY-PURCHASE-ORDERS-SA-01`; CAT-22 |

### 5.4 Counts and variance (added 2026-10-09, inventory-brief §5.4, §5.5, §9; phase B)

| ID | Requirement | Acceptance criteria (testable) | Traces to |
|---|---|---|---|
| `INV-FR-40` | Stock counts (full, cycle, spot): MGR+ starts and cancels; STAFF+ enter lines (blind for STAFF by default); uncounted lines are left out of the post, never treated as zero; expected is taken at each line's `counted_at`. | A sale between `counted_at` and post doesn't double count; an uncounted line keeps its stock. | BE-INV-13; D13, D20 |
| `INV-FR-41` | Tolerance band = `max(% of theoretical usage since the last count, absolute)` per item (category defaults, item override). Within the band posts automatically ("absorbed"); outside needs a reason, and MGR+ posts (a manager can't approve lines only they entered, unless the only MGR+). | Brief §9.3 examples A, B and D reproduce to the gram and paisa. | D11, D12, D13 |
| `INV-FR-42` | Variance report (`/inventory/variance`): theoretical vs actual in quantity and ₹, % of sales, by category (diverging bars, no pies), exact only between posted counts. | Report totals equal the sum of their rows. | BE-INV-13; D21, D22 |

### 5.5 Wastage (added 2026-10-09, inventory-brief §5.6; phase B)

| ID | Requirement | Acceptance criteria (testable) | Traces to |
|---|---|---|---|
| `INV-FR-43` | Wastage log with reasons (`WASTE_REASONS` in `packages/domain`; `other` needs a note) including the system reason "Void after prep" from order lines cancelled after the kitchen started. | A line cancelled while `preparing` appears with its order and ₹ value; stock is unchanged by the cancel. | BE-INV-07; D3 |

### 5.6 Prep production (added 2026-10-09, inventory-brief §5.8; phase C)

| ID | Requirement | Acceptance criteria (testable) | Traces to |
|---|---|---|---|
| `INV-FR-44` | `prep` items have their own recipe and batch yield; producing a batch moves ingredients out and the prep item in at cost ÷ actual yield; yield outside ±5 % needs a note. | Brief §9.3 example E. | D15, D18 |

### 5.7 Menu ↔ stock coupling (added 2026-10-09, inventory-brief §5.2, §5.3, §8; phase A)

| ID | Requirement | Acceptance criteria (testable) | Traces to |
|---|---|---|---|
| `INV-FR-45` | Sales consume their recipes **when a line is committed** (POS create, QR/online accept, add items), not at completion; cancel/remove before the kitchen starts returns stock; after it started the stock stays used and is logged as waste; complete and recall change nothing; a recipe edited mid-service affects new lines only. All inside the order transaction, idempotent. | `order-inventory.spec.ts` lifecycle cases. | BE-INV-07; D2, D3 |
| `INV-FR-46` | Auto-86: a dish or option whose recipe can't be made from stock is `out` (≤ 5 portions `low`). QR/online refuse it (409 `ITEM_OUT_OF_STOCK`) and show it sold out; POS warns and sells on confirm (`stockOverride`, audited). Per channel `block`/`warn`/`off`; a manual sold-out always wins. | Paneer 100 g, Tikka needs 120 g → out on QR within one `catalog:stock_state` event. | BE-INV-08; D5 |
| `INV-FR-47` | Optional at every level: with the `inventory` feature off, or `deductFromSales` off, sales write no ledger rows and nothing goes out of stock; reversals of already-consumed lines still post; every toggle is audited. | Feature off → zero ledger rows on create + complete. | BE-INV-32; D24 |

## 6. Data and contracts

**Endpoints** (prefix `/api/v1/business/:businessId`):

| Method + path | Use |
|---|---|
| `GET inventory?category&status&active&lowStock&limit&offset` · `GET inventory/stats` · `GET inventory/:id` · `GET inventory/sku/:sku` | items |
| `POST inventory` · `PATCH inventory/:id` · `DELETE inventory/:id` | item writes |
| `POST inventory/:id/transaction {type, quantity, reason?}` · `GET inventory/:id/transactions` | movements |
| `GET inventory/low-stock` · `GET inventory/expiring` | views |
| `GET inventory/lookup?barcode=` · `POST inventory/scan-receive` | barcode |
| `GET inventory/export?category=` | CSV (blob) |
| `GET analytics/predictions/reorder-suggestions` · `GET analytics/predictions/demand` | MGR+ |
| `GET/POST purchase-orders` · `GET purchase-orders/:id` · `PATCH :id/send` · `POST :id/receive` · `PATCH :id/cancel` | POs |
| `GET/POST purchase-orders/auto-reorder/rules` | rules |
| **BE-21:** `GET suppliers?q&status&limit&offset` · `GET suppliers/:id` · `POST suppliers` · `PATCH suppliers/:id` · `DELETE suppliers/:id` | suppliers |

**BE-21 contract (Supplier, built before launch):**

| Item | Requirement |
|---|---|
| Model `Supplier` | `id`, `restaurantId` (FK, indexed), `name`, `contactPerson?`, `phone?`, `email?`, `address?`, `categories String[]`, `paymentTerms?`, `taxId?` (GSTIN, validated server-side when the business regime is GST; Q21), `notes?`, `status` (`active`/`inactive`), `createdAt`, `updatedAt`, `createdBy`. Unique `(restaurantId, lower(name))`. |
| PO link | `PurchaseOrder.supplierId` becomes a nullable FK to `Supplier` (`ON DELETE RESTRICT`); add `source` (`manual`/`auto_reorder`). `AutoReorderRule.supplierId?` (nullable FK). |
| Migration | Hand-authored (CLAUDE.md drift rule). For each tenant, legacy `supplierId` strings other than `'auto-reorder'` are deduplicated by normalised name (trimmed, whitespace collapsed, case-folded) and each group becomes one `Supplier` row (name = the first-seen original spelling); POs are repointed (Q22); `'auto-reorder'` → `supplierId NULL, source = auto_reorder`. Not applied to staging/prod in the PR. |
| Controller | `business/:businessId/suppliers`, `@RequireBusinessFeature('inventory')`, roles per §2, every query filtered by `restaurantId`, DTO validation per INV-FR-18, audit rows on writes, 409 on duplicate name and on delete-with-POs. |
| PO DTO | `supplierId` must reference an active supplier of the same tenant (400 otherwise); create accepts `status: 'sent'` for an atomic save & send (Q23) and a client idempotency key; list supports `supplierId` filter and returns `supplier {id, name}`. |
| PII | Supplier contacts are business data (not end-customer PII); plaintext storage is acceptable. |

- **`packages/contract`:** `InventoryItem`, `InventoryStats`, `StockTransaction`, `StockTransactionRequest`, `PurchaseOrder`, `PurchaseOrderLine`, `ReceiveRequest`, `AutoReorderRule`, `Supplier`, `SupplierRequest`, `ReorderSuggestion`, `DemandPrediction`.
- **`packages/domain`:** inventory categories, units, transaction types and the role → allowed type map, PO statuses (`draft`, `sent`, `partially_received`, `received`, `cancelled`) and allowed actions per status, supplier statuses.
- **`packages/validation`:** `inventoryItemSchema`, `stockTransactionSchema`, `supplierSchema`, `purchaseOrderSchema` (dates in business tz), `receiveSchema` (≤ remaining).
- **`packages/client-core`:** keys `inventory.list(filters)`, `inventory.stats`, `inventory.item(id)`, `inventory.transactions(id)`, `inventory.lowStock`, `inventory.expiring`, `purchaseOrders.list(filters)`, `purchaseOrders.detail(id)`, `suppliers.list(filters)`, `suppliers.detail(id)`, `autoReorder.rules`. PO draft form state is not persisted (unsaved-changes guard only).
- **Realtime:** none.

## 7. States and errors

| Screen | loading | empty | error (retry) | forbidden | feature-disabled | grace read-only | offline |
|---|---|---|---|---|---|---|---|
| Stock list | Shimmer table | "No items yet" + Add (MGR+) | per section | n/a (any member reads) | yes | writes disabled with billing link | read-only last data, writes disabled |
| Item detail / history | yes | "No movements" | yes | — | yes | adjust disabled | read-only |
| Suppliers | yes | "No suppliers yet" + Add | yes | — | yes | writes disabled | read-only |
| PO list / detail | yes | "No purchase orders" + New (MGR+) | yes | — | yes | send/receive/cancel disabled | read-only |
| PO new | yes | no items: link to Stock | per picker | STAFF and below: forbidden state | yes | not openable | not openable |

| Code / status | Behaviour |
|---|---|
| `FEATURE_DISABLED` / `FEATURE_GRACE_READONLY` | per F§7 states above |
| codeless 403 | role required (GAPS-20) |
| 400 negative stock / invalid quantity | field message |
| 400 receive exceeds remaining (CAT-08) | refetch PO, show message |
| 400 foreign or inactive supplier/item | message; refresh pickers |
| 409 duplicate supplier name | on the name field |
| 409 supplier has POs | offer Archive |
| 404 barcode | "No item with this barcode" + create option |
| `RATE_LIMITED` | retry-after (GAPS-21) |

## 8. Non-functional requirements

- **Performance:** stock first page ≤ 1 s p75; pickers ≤ 50 rows per page with server search; scan-to-confirm ≤ 300 ms after lookup response.
- **Accessibility:** scanner input works without a mouse (focus stays in the scan field after each scan); quantity steppers have labels; dialogs trap and return focus.
- **Tenancy:** only tenant ids are sent (INV-FR-30); supplier queries scoped by `restaurantId`.
- **Integrity:** receive and transaction submits are single-flight; stock is never edited directly.
- **Formatting:** money in the business currency, dates and the "today" default in the business timezone (F§12).
- **Audit:** backend audits every stock transaction, supplier write and PO transition.

## 9. Edge cases

1. Receive while another user cancels the PO: whichever lands second gets a 400/409; the UI refetches and shows the final status (CAT-08 (c)).
2. Partial receive then cancel: received stock stays; remaining lines show "cancelled".
3. Legacy PO whose supplier string became a Supplier row: shows the name; editing the supplier name updates old POs.
4. Auto-reorder draft with no supplier: can't be sent until a supplier is chosen (INV-FR-26).
5. Barcode shared by two items (pre-CAT-33 data): lookup returns one; the confirm shows name and SKU so staff can stop.
6. Item deleted while on an open PO: the line shows "Deleted item"; receive of that line is refused by the server and shown.
7. Expiry date across DST/timezone: stored and compared as a business-tz date, never a browser-local instant.
8. Unit changed on an item with existing stock: warn that stock quantity is not converted.
9. Archived supplier with an active auto-reorder rule: rule flagged "supplier inactive"; drafts are created without supplier.

## 10. Changes vs. today

| Today (cite current doc / MF ID) | Rebuild | Why |
|---|---|---|
| Suppliers page calls nonexistent routes (`INVENTORY-SUPPLIERS-MF-01`) | Real supplier backend + UI (INV-FR-16..21) | Decision 2026-10-06, BE-21 |
| No PO can be created (`INVENTORY-PURCHASE-ORDERS-NEW-MF-01`) | Independent loads, supplier FK (INV-FR-22) | FE-06 |
| Raw `supplierId` shown (`INVENTORY-PURCHASE-ORDERS-MF-06`) | Supplier name, auto-reorder label (INV-FR-24) | |
| Export 404 (`INVENTORY-STOCK-MF-01`) | URL builder + blob (INV-FR-11) | FE-02 |
| `canModify` gating (`INVENTORY-STOCK-MF-05`, PO `-MF-02`, new `-MF-04`) | Per-action matrix (INV-FR-05) | Backend roles |
| STAFF can set absolute stock | Type-by-role, reasons (INV-FR-07) | CAT-24 |
| Receive double-credits (`INVENTORY-PURCHASE-ORDERS-MF-03`) | Single-flight, capped, refetch (INV-FR-27) | CAT-08 |
| Stats from current page (`INVENTORY-STOCK-MF-03`) | `/inventory/stats` (INV-FR-03) | |
| Page-only filters (`INVENTORY-STOCK-MF-06`, PO `-MF-07`) | Server filters in URL (INV-FR-04/24) | GAPS-17 |
| Embedded history JSON | Paged movements (INV-FR-08) | CAT-31 |
| No low-stock/expiring/barcode/auto-reorder UI | INV-FR-09/13/31 | Existing endpoints |
| PO page not in nav (`INVENTORY-PURCHASE-ORDERS-MF-01`) | In nav (INV-FR-24) | |
| 100-item picker cap (`-NEW-MF-02`) | Server search (INV-FR-22) | |
| UTC order-date default (`-NEW-MF-05`) | Business tz (INV-FR-22) | GAPS-46 |
| Client stock ratio (Critical < 0.5, Low < 1) disagrees with the server at `current = minimum` and has no out-of-stock (`INVENTORY-STOCK-SA-07`) | Server `status` badge; low means at or below minimum (INV-FR-32, INV-FR-09) | Design reference R09 (promoted 2026-10-06); one rule with the server |

## 11. Dependencies and open questions

- **Backend dependencies:**

| ID | Status | Needed for |
|---|---|---|
| BE-21 Supplier model, migration (dedup by normalised name, Q22), controller; GSTIN validation (Q21); PO `supplierId` FK + `source`; atomic create with `status: sent` (Q23); rule `supplierId` | queued, **decided: build before launch** | INV-FR-16..24, 26, 31 |
| CAT-08 PO receive locked, incremented, capped | **done** in inventory phase A (BE-INV-01, 2026-10-09) | INV-FR-27 |
| CAT-07 tenant check on PO item ids | queued | INV-FR-30 |
| CAT-24 STAFF limited to `add`/`waste`, `waste` reason required (Q20) | queued (medium) | INV-FR-07 (UI restricts regardless) |
| CAT-05 recipe unit conversion | **done** in inventory phase A (BE-INV-03, 2026-10-09) | INV-FR-15 / PRD 08 `CAT-FR-20` |
| CAT-22 auto-reorder skips inactive items (cron lock done in Infra batch) | queued | INV-FR-31 |
| CAT-33 unique barcode per tenant | queued | INV-FR-13 |
| CAT-36 reorder suggestion names | queued | INV-FR-14 |
| BE-47 inventory name/SKU search | not queued | INV-FR-04, INV-FR-22 |
| BE-46 bust `@HttpCacheTTL` (inventory 30 s, POs 30 s) on writes | not queued | INV-FR-12/29 |

**Open questions:** none; all resolved (see [OPEN-QUESTIONS.md](OPEN-QUESTIONS.md)).
- Resolved: Q20 → STAFF keep `waste` with a required reason; `remove`/`adjust` and receives stay MANAGER+ (INV-FR-07).
- Resolved: Q21 → supplier `taxId` (GSTIN) is optional and validated per regime (INV-FR-18).
- Resolved: Q22 → legacy supplier strings auto-create supplier records per tenant, deduplicated by normalised name; `'auto-reorder'` becomes a `source` flag (§6 migration, INV-FR-24).
- Resolved: Q23 → "Save & send" is one atomic create with `status: sent` (INV-FR-23).

## 12. Release criteria

- [ ] E2E: create supplier → create PO → send → receive partially → receive rest → status `received`, stock +ordered exactly once.
- [ ] Concurrency: double-submit and two-tab receive credit stock once (with CAT-08).
- [ ] Migration test on a copy of dev data: every legacy PO resolves to a supplier or `auto_reorder`; no orphan FK; "Acme " and "acme" become one supplier.
- [ ] "Save & send" is one request; a forced failure leaves no PO. Invalid GSTIN refused client- and server-side.
- [ ] Tenancy: supplier and PO endpoints reject another tenant's ids (backend e2e).
- [ ] Role matrix e2e for owner, manager, staff, viewer, accountant across stock, suppliers and POs.
- [ ] Export downloads in a production build.
- [ ] No "empty" render on forced 500 for list, stats, suppliers, POs, pickers.
- [ ] a11y: scanner flow keyboard-only; axe clean on stock, supplier and PO screens.
