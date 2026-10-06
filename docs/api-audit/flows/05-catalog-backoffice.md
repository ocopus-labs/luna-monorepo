# 05 — Catalog & Back-office flows (menu, inventory, purchase-order, expense, accounting, analytics, customer/CRM)

> Scope: `apps/api/src/modules/{menu,inventory,purchase-order,expense,accounting,analytics,customer}` plus the cross-module hooks they depend on (`order.service.ts` completion → inventory deduction, `order.gateway.ts` `menu.published`, `lib/queues/order-events.processor.ts` → daily analytics, `lib/common/interceptors/http-cache.interceptor.ts`).
> Endpoint list: `docs/api-audit/01-ENDPOINT-INVENTORY.md` (menu 34, inventory 14, purchase-order 8, expense 16, accounting 3, analytics 19, customer 22 = **116 routes**).
> Audit date: 2026-10-05, branch `feat/customer-auth`. Static read of the code only; nothing was executed. "CONFIRMED" means the code path was read end-to-end; "SUSPECTED" means it depends on runtime/deploy conditions that were not verified.

Path prefix for every route below: `/api/v1/business/:businessId/…`. All of these controllers use the literal `:businessId` param, so `BusinessAccessGuard` membership checking applies to every route in this domain. Route-level role restrictions only apply where the table says so. With no `@BusinessRoles`, **any active role passes**, including VIEWER, STAFF and ACCOUNTANT.

---

## 1. Overview and state machines

### 1.1 Storage model (important for everything below)

| Domain | Storage | Consequence |
|---|---|---|
| Menu (categories, items, modifier groups, groups, POS layout) | **One JSON blob** in `menu_items.categories` per restaurant (`MenuItem` model, no `@@unique([restaurantId])`) | Every edit reads the whole blob, mutates it in memory and writes it back. There is no lock or version check, so concurrent edits overwrite each other (CAT-04). |
| Menu favorites | `staff_favorites` table (`@@unique([userId, restaurantId, menuItemId])`) | No FK to the menu item, because items live inside the JSON blob |
| Inventory | `inventory_items` (Decimal(10,3) stock) + `stock_transactions` table + **also** `transactions Json[]` / `alerts Json[]` arrays on the row | The arrays on the row grow without limit (CAT-31) |
| Purchase orders | `purchase_orders` + `purchase_order_items` (FK to global `inventory_items.id`) | `supplierId` is a free string with no Supplier model |
| Expenses | `expenses` + `expense_categories` | A recurring "template" is an ordinary expense row with `isRecurring=true` |
| Accounting exports | `accounting_exports.fileUrl` holds the **whole file as a base64 data URL** | Large exports bloat the DB and all work happens synchronously in the request (CAT-18) |
| Analytics | Raw SQL over `orders` (JSON `pricing`/`items`) + `analytics_daily` snapshots + `sales_forecasts` | — |
| CRM | `customers` (AES-256-GCM `phone/email/address/taxId` + `phoneIndex/emailIndex` HMAC blind indexes), `customer_segments`, `campaigns`, `campaign_recipients` | No marketing-consent field on `Customer` (CAT-11) |

### 1.2 Menu "draft / published"

There is **no draft state**. Every write (`POST/PATCH/DELETE items|categories|modifier-groups|groups`, `PUT pos-layout`) changes the live blob immediately. `GET /menu` is uncached, so the POS and online ordering see the edit on their next fetch. `POST /menu/publish` only does three things: `menuVersion += 0.1`, `lastPublished = now`, and emit `menu.published`.

```
(edit) ──writes live blob──► live
publish ──► menuVersion+0.1, lastPublished ──► EventEmitter 'menu.published'
          ──► OrderGateway.handleMenuPublished ──► socket.io room business:{id} 'menu:published'
          ──► frontend pos/new-order refetches menu
```

### 1.3 Item availability (86)

| From | Trigger | To | Notes |
|---|---|---|---|
| available | `POST items/:id/toggle-availability`, `POST items/bulk-availability`, `PATCH items/:id {isAvailable}` | unavailable | **No socket event is emitted**. POS only sees the change on its next refetch or after a publish. |
| any | stock reaches 0 | *(unchanged)* | Inventory never flips `isAvailable`. There is no automatic 86. |
| — | order placement (POS / online) | rejected if `isAvailable === false` | Enforced server-side in `order.service.ts:191`, `customer-order.service.ts:422`, `online-order.service.ts:631` |

### 1.4 Inventory status and stock movements

Status is computed by `calculateStatus` (`inventory.service.ts:631`) as `<=0 → out_of_stock`, `<=min → low_stock`, else `in_stock`. `DELETE` sets `discontinued` with `isActive=false` (soft delete). `PATCH {status}` can override the status by hand until the next transaction recomputes it.

| Movement | Entry point | Locking | Negative allowed? |
|---|---|---|---|
| `add` / `remove` / `waste` / `adjust` (absolute) | `POST inventory/:id/transaction` (OWNER/FRANCHISE/MANAGER/**STAFF**) | `SELECT … FOR UPDATE` in tx | no (except auto-deduct) |
| scan receive (`add` per barcode) | `POST inventory/scan-receive` (incl. STAFF) | per item, separate tx | n/a |
| auto-deduct on order **completion** | `order.service.ts:1054-1090` → `deductForOrder(..., tx)` | joins order tx | **yes** (`allowNegative=true`) |
| PO receive | `POST purchase-orders/:id/receive` | `FOR UPDATE` per item in tx | n/a |
| refund / cancel after completion | — | — | **no restock path exists** (CAT-29) |

### 1.5 Purchase order

```
draft ──PATCH :id/send──► sent ──POST :id/receive (partial)──► partially_received ──receive (rest)──► received
  │                         │                                       │
  └────────PATCH :id/cancel─┴───────────────────────────────────────┘──► cancelled
```

- There is no `closed` state and no update or delete for drafts. A wrong draft can only be cancelled.
- Cancelling from `partially_received` leaves the stock that was already received in place, which is correct.
- The cron (`0 */6 * * *`) creates `draft` POs with `supplierId: 'auto-reorder'` and `createdBy: 'system'`. Nothing sends them automatically.

### 1.6 Expense (incl. recurring)

```
pending ──approve──► approved ──mark-paid──► paid (terminal, undeletable)
   └──reject──► rejected (terminal; still counted in /summary totalAmount)
DELETE allowed in any status except paid.
Recurring template (isRecurring=true) ──1AM cron──► clone {isRecurring:false, status:pending}
```

### 1.7 Campaign

```
draft | scheduled ──POST :id/send──► sending ──BullMQ campaign-sends──► sent | failed
failed ──POST :id/send──► sending (allowed again)
scheduled ──(nothing)──► stays scheduled forever (no scheduler exists)
sending + job exhausted 3 attempts ──► stays 'sending' forever (cannot delete, cannot resend)
```

### 1.8 Accounting export job

```
POST export ──► generating ──(sync, same request)──► ready ──first GET download──► downloaded (cannot be downloaded again)
                     └──throw──► failed (error stored)
process killed mid-generation ──► generating forever
```

---

## 2. Flows

### F1. Build menu → modifiers → publish → POS reflects

| # | Call | Who | Side effects / tx |
|---|---|---|---|
| 1 | `POST /menu/seed-categories` | SA/FO/RO/MGR | Creates default categories only if none exist (idempotent). |
| 1′ | `POST /menu/seed-template {template}` | SA/FO/RO/MGR | Calls `createCategory` and `createItem` in a loop, one blob rewrite and one audit log per row. **Not idempotent**: running it twice duplicates the menu. `durationMinutes` from the template is dropped (CAT-03). |
| 1″ | `POST /menu/import {items[]}` | SA/FO/RO/MGR | **No DTO validation**. Sequential `createItem`, no transaction, so a failure leaves a partial import (CAT-25). |
| 2 | `POST /menu/categories` | SA/FO/RO/MGR | Blob rewrite. **Wipes `groups` and `posLayout`** (CAT-01). Image is uploaded to Cloudinary when given as base64. |
| 3 | `POST /menu/modifier-groups` | SA/FO/RO/MGR | Adds an entry to the `modifierGroups` library. **Items never reference groups.** Items carry their own inline `modifiers{sizes,addOns,…}`, so the library has no effect on items. This also means a group referencing itself is impossible. |
| 4 | `POST /menu/items` (with `ingredients[]`, `modifiers`) | SA/FO/RO/MGR | Validates that `categoryId` exists in the blob. Resolves ingredients by `restaurantId` (tenant-safe). Syncs `inventory_items.linkedMenuItems` in a **separate** non-atomic transaction whose errors are swallowed (`menu.service.ts:201`). **Drops tax, barcode, combo, duration, staff, resource and commission fields** (CAT-03). |
| 5 | `PUT /menu/pos-layout`, `POST /menu/groups` | SA/FO/RO/MGR | Written with `{...menuData, posLayout/groups}`, so the existing blob is kept. Lost again on the next item edit (CAT-01). |
| 6 | `POST /menu/publish` | SA/FO/RO/MGR | Bumps version, which is `Decimal(4,2)` and overflows at 99.99 (CAT-26). Emits `menu.published`. The gateway sends `menu:published` to `business:{id}` and `pos/new-order/+page.svelte` refetches. |
| 7 | `GET /menu`, `/menu/items`, `/menu/categories` | any member | Uncached, so changes show at once. `GET /menu/categories/:id` and `GET /menu/modifier-groups` are cached for 60s (§3c). `items` is paginated in memory from the full blob. |

Loop check: `menu.published` → gateway → `socket.emit` only. The gateway does not re-emit and there is no server-side listener chain, so there is **no server loop**. Each publish causes N connected POS clients to each run one uncached `GET /menu`. Publish has only the global throttle, so a manager spamming publish causes a refetch storm (Low, CAT-40).

### F2. Item 86'd / out of stock

| # | Call | Who | Effect |
|---|---|---|---|
| 1 | `POST /menu/items/:id/toggle-availability` | SA/FO/RO/MGR (**not STAFF**) | Reads the item, then `updateItem`. Two blob reads, so toggles can race. Wipes groups and posLayout (CAT-01). No socket event. |
| 2 | `POST /menu/items/bulk-availability {itemIds,isAvailable}` | SA/FO/RO/MGR | Body type is an inline TS type with no validation. If `itemIds` is a string, `.includes` does a substring match. If it is missing, the call throws a 500. |
| 3 | POS / online order with that item | — | Rejected server-side (good). The POS UI shows it as available until it refetches. |
| 4 | Inventory hits 0 through deduction | System | Status becomes `out_of_stock` and an `alerts` entry is appended. **The menu item stays available.** No event, notification or 86 is triggered. |

STAFF cannot 86 an item even though the line cook is usually the one who knows it has run out. This is a product gap; no code bug is involved.

### F3. Order completed → inventory deducted → low stock → PO suggested/auto → PO received → stock restored

| # | Step | Code | Notes |
|---|---|---|---|
| 1 | `PATCH /orders/:id/status {completed}` | `order.service.ts:932-1090` | Status is checked **outside** the transaction and updated by `id` only. Two concurrent completes can both deduct (CAT-30, SUSPECTED). |
| 2 | Recipe lookup | `order.service.ts:1056-1078` | Uses the **live** menu (`getMenu`), not an order-time snapshot. Skips cancelled lines. Ignores modifiers and combo components (CAT-29). Ingredient `unit` is collected and then **ignored** (CAT-05). |
| 3 | `deductForOrder(..., tx)` | `inventory.service.ts:509-574` | Aggregates per inventory item, then `processStockTransaction(remove, allowNegative=true)` with `FOR UPDATE`. **Throws 404 if the inventory item is inactive or soft-deleted, which rolls back the whole completion** (CAT-02). |
| 4 | Low stock | `inventory.service.ts:304-325` | Only appends a JSON alert to the row. Nothing reads it to raise a notification. `out_of_stock` appends an alert on **every** transaction (CAT-31). |
| 5a | Suggestion | `GET analytics/predictions/reorder-suggestions` (cache 120s) | 14-day `remove` consumption. Linked item names always show as "Unknown" (CAT-36). |
| 5b | Auto PO | `PurchaseOrderService.checkAutoReorder` `@Cron('0 */6 * * *')` | Scans all tenants. No lock. Ignores open `partially_received` POs. Fires for inactive items and suspended tenants (CAT-22). |
| 6 | `PATCH /purchase-orders/:id/send` | OWNER/FO/MGR | Status check and update are not atomic. |
| 7 | `POST /purchase-orders/:id/receive {items[]}` | OWNER/FO/MGR | One transaction with `FOR UPDATE` on each inventory row, writing `StockTransaction` and the PO status. The PO is **read outside the transaction**. The received-quantity cap uses that stale snapshot, and duplicate lines in one request are not merged (CAT-08). Does not write the row's `transactions[]` JSON or the audit log inside the transaction (audit is written after). |
| 8 | Order completion side-effects | `order.listener.ts:51,74` → `order-events.processor.ts:82-108` | Each completion enqueues both `order.completed` and `order.status_changed(completed)`, and both run `generateDailyAnalytics`, a full-day recompute run twice per order (CAT-21). |

### F4. Order cancelled / refunded → stock returned?

| Case | Behaviour |
|---|---|
| Cancelled **before** completion | Nothing was deducted, so nothing is returned. Correct. |
| Completed order | The state machine has `completed: []`, so it cannot be cancelled afterwards. |
| Payment refund on a completed order | **No restock.** No refund handler touches inventory. Usually correct for food (consumed), wrong for retail/salon product sales (CAT-29). |
| Item voided (`cancelItem`) after completion | Not deducted at completion if it was already cancelled. A void after completion does not restock. |

### F5. Recurring expense generation (`ExpenseSchedulerService` `@Cron(EVERY_DAY_AT_1AM)`, server TZ)

| Step | Code | Issue |
|---|---|---|
| Load all `isRecurring` expenses across all tenants | `expense-scheduler.service.ts:15` | Includes rejected templates and suspended tenants. No lock (CAT-23). |
| `computeNextDueDate(createdAt, freq, tz)` | `:110-154` | Anchored on `createdAt`, not `expenseDate`. Month-end overflow: Jan 31 + 1 month becomes Mar 3, so the due day drifts (CAT-23). |
| Dedup: same `title+categoryId` with `expenseDate ∈ [due − 1 period, due]`, excluding the template | `:50-61`, `:156-175` | **The window is inclusive on both ends.** The previous clone sits exactly at `due − 1 period`, so every other period is skipped. The template is excluded by id, so the **first period duplicates the original** (CAT-06). |
| Create clone `pending` | `:69-90` | Not in a transaction with the check. Two instances can both create it. |

### F6. Accounting export → download

| # | Call | Who | Behaviour |
|---|---|---|---|
| 1 | `POST /accounting/export {provider,startDate,endDate}` | RO/FO/MGR/ACCOUNTANT | Validates `start < end`. **No cap on the range.** Synchronously loads every order, payment, expense and refund in range (`findMany`, full rows), builds the file in memory, base64-encodes it and stores it in `fileUrl` (CAT-18). `lte endDate` with a date-only string drops the last day; uses UTC, not the outlet TZ. Expenses go out in **any status** (CAT-09). Orders go out in any status except deleted (providers filter payments to `completed`). |
| 2 | `GET /accounting/exports` | same | Paginated with `clampPagination`. |
| 3 | `GET /accounting/exports/:id/download` | same | Requires `status==='ready'` and then sets `downloaded`, so **a second download returns 400**. A dropped connection loses the file (CAT-18). CSV formula-injection escaping is present in generic/xero; IIF and XML are escaped. |

### F7. Analytics dashboard / custom report / forecast

| Endpoint | Roles | Cache | Data window | Notes |
|---|---|---|---|---|
| `GET analytics/dashboard` | **any** | 30s | today/yesterday in outlet TZ | Revenue counts every non-cancelled order, including unpaid, active and soft-deleted ones (CAT-15) |
| `GET analytics/sales`, `payments`, `top-items` | **any** | 60/60/120s | `period` or `startDate/endDate`, **uncapped** | `top-items?limit=abc` → `LIMIT NaN` → 500 (CAT-38) |
| `GET analytics/hourly?date=` | **any** | 30s | 1 day, outlet TZ | Invalid date → 500 |
| `GET analytics/staff`, `report` | RO/FO/MGR | 120s | uncapped | `report` runs 5 aggregate queries. Daily trend buckets by **UTC** `DATE(created_at)` (CAT-20) |
| `GET analytics/daily/:date` | **any** | 600s | 1 day | **GET with a write**: generates and persists `analytics_daily` if missing (CAT-35) |
| `POST analytics/daily/generate` | RO/FO/MGR | — | 1 day | Upsert (check-then-create race tolerated) |
| `POST analytics/reports/query`, `saved…` | RO/FO/MGR (class) | none (POST) | **uncapped**; no date filter means all time | `$queryRawUnsafe` with hand-escaped literals. Dimensions, metrics and sort are whitelisted. `SUM(DISTINCT)` bug (CAT-19) |
| `GET predictions/forecast?days=` | RO/FO/MGR | 300s | days clamped 1..30 | Reads `analytics_daily` (8 weeks). With no data it returns zeros at confidence 0.1. Days with no orders have no snapshot row, so averages skew upward. |
| `GET predictions/demand?date=` | RO/FO/MGR | 300s | 4 same-weekday days, server TZ | Invalid date → 500 |
| Cron `0 3 * * *` forecasts | system | — | all `status:'active'` restaurants, serial | Upsert, so idempotent across instances |

### F8. CRM: create/import customer → segment → campaign send → unsubscribe

| # | Call | Who | Behaviour |
|---|---|---|---|
| 1 | `POST /customers` | SA/FO/RO/MGR/STAFF | Dedups by normalized-phone blind index. P2002 → 409. Audit row in the same transaction, with no PII in the audit. **There is no import endpoint.** |
| 2 | `GET /customers?search=` | same | Name `contains` works. Phone/email search uses `blindIndex(rawInput)`, but stored indexes are HMACs of the **normalized** phone, so phone search misses unless the input is already E.164 (CAT-10). |
| 3 | `GET /customers/search/phone/:phone` | same | Same normalization bug, so the POS till lookup fails for local-format numbers. The phone number also appears in the URL path and therefore in access logs. |
| 4 | `GET /customers/export` | SA/FO/RO/MGR | Decrypts all rows, capped at 10,000 and silently truncated past that. CSV-injection safe (`generateCsv`). |
| 5 | `POST /customers/segments {rules}` | SA/FO/RO/MGR | `rules` is `@IsObject` with **no `@ValidateNested`**, so its inner validators never run (CAT-27). Evaluation loads every matching id into memory. 100k customers works but is heavy. |
| 5′ | `GET /customers/segments` | — | **Shadowed by `GET /customers/:customerId`**, because CustomerController is registered first, so the call returns 404 (CAT-14). |
| 6 | `POST /customers/segments/preview` | SA/FO/RO/MGR | Returns `phone`/`email` **ciphertext** (no decrypt) (CAT-27). |
| 7 | `POST /campaigns`, `POST /campaigns/:id/send` | SA/FO/RO/MGR | Recipients = segment ids, or all `active` customers. **No consent or opt-out filter, and no consent field exists on `Customer`.** Status check, `createMany` and enqueue are not atomic. There is no unique `(campaignId, customerId)`, so `skipDuplicates` does nothing (CAT-12). |
| 8 | BullMQ `campaign-sends` → `CampaignProcessor` | worker | **Stub**: sends nothing, marks recipients `sent` and stats `delivered=sent` (CAT-11). |
| 9 | Unsubscribe | — | **Does not exist.** No endpoint, no field, no link. |
| 10 | 0-customer segment | — | `send` → 400 "No customers match". Correct. |

---

## 3. Findings

Severity scale: **Critical** = data loss or revenue blocking at launch · **High** = wrong money or financial records, cross-tenant exposure, compliance · **Medium** = incorrect behaviour or abuse vector with limited blast radius · **Low** = hygiene.

### 3a. Summary

| ID | Sev | Status | Title |
|---|---|---|---|
| CAT-01 | Critical | CONFIRMED | Any category/item/modifier write wipes menu `groups` and `posLayout` |
| CAT-02 | Critical | CONFIRMED | A deleted/inactive inventory item linked to a recipe makes every order containing that dish uncompletable |
| CAT-03 | High | CONFIRMED | `createItem` silently drops tax, barcode, combo, service-duration, staff/resource and commission fields |
| CAT-04 | High | CONFIRMED | Menu JSON blob: lost updates under concurrent edits; possible duplicate menu rows |
| CAT-05 | High | CONFIRMED | Ingredient unit ignored in auto-deduction (g vs kg) |
| CAT-06 | High | CONFIRMED | Recurring expenses skip every other period and duplicate the first one |
| CAT-07 | High | CONFIRMED | PO create accepts another tenant's `inventoryItemId` and returns that tenant's inventory row |
| CAT-08 | High | CONFIRMED | PO receive over-credits stock (duplicate lines, concurrent receives, stale snapshot) |
| CAT-09 | High | CONFIRMED | Accounting exports post pending and rejected expenses to QuickBooks/Xero/Tally/CSV |
| CAT-10 | High | CONFIRMED | Customer phone lookup/search uses un-normalized blind index, so POS can't find customers |
| CAT-11 | High | CONFIRMED | Campaign sending is a stub that reports success; no consent field, no unsubscribe, scheduled campaigns never fire |
| CAT-12 | High | CONFIRMED (latent) | Campaign double-send: non-atomic send and no unique recipient constraint |
| CAT-13 | High | CONFIRMED header / SUSPECTED leak | `Cache-Control: public` on authenticated responses; decrypted PII cached in Redis |
| CAT-14 | Medium | CONFIRMED (static) | `GET /customers/segments` unreachable, shadowed by `GET /customers/:customerId` |
| CAT-15 | Medium | CONFIRMED | Analytics "revenue" includes unpaid, open and soft-deleted orders; inconsistent definitions |
| CAT-16 | Medium | CONFIRMED | STAFF/ACCOUNTANT read revenue analytics; STAFF/VIEWER read all expenses |
| CAT-17 | Medium | CONFIRMED | Unbounded date ranges + cache-busting query strings = DB DoS on analytics, reports, expense summary, exports |
| CAT-18 | Medium | CONFIRMED | Accounting export: synchronous, base64-in-DB, one-shot download, stuck `generating`, end-date off-by-one |
| CAT-19 | Medium | CONFIRMED | Report builder: `SUM(DISTINCT)` undercounts, `paymentMethod` filter ignored, raw-unsafe SQL |
| CAT-20 | Medium | CONFIRMED | Daily trend, report builder, demand and forecast bucket by UTC/server TZ, not outlet TZ |
| CAT-21 | Medium | CONFIRMED | Daily analytics fully recomputed twice per completed order |
| CAT-22 | Medium | CONFIRMED / multi-instance SUSPECTED | Auto-reorder cron: no lock, ignores partial POs, fires for inactive items and suspended tenants |
| CAT-23 | Medium | CONFIRMED / multi-instance SUSPECTED | Recurring-expense cron: no lock, month-end drift, createdAt anchor, rejected templates still generate |
| CAT-24 | Medium | CONFIRMED | STAFF can set any absolute stock level (`adjust`) or write off stock |
| CAT-25 | Medium | CONFIRMED | Menu import / bulk-availability / seed-template bypass validation; non-idempotent, non-transactional |
| CAT-26 | Medium | CONFIRMED | `menuVersion Decimal(4,2)` overflows after ~990 publishes, after which publishing is impossible |
| CAT-27 | Medium | CONFIRMED | Segment rules unvalidated (500s); preview returns ciphertext; `autoRefresh` never implemented |
| CAT-28 | Medium | CONFIRMED | Campaign stuck in `sending` after retries exhaust; per-attempt stats reset |
| CAT-29 | Medium | CONFIRMED | Deduction uses live recipe and ignores modifiers/combos; no restock on refund/void |
| CAT-30 | Medium | SUSPECTED | Double stock deduction on concurrent "complete" (TOCTOU) |
| CAT-31 | Low | CONFIRMED | `transactions`/`alerts` JSON arrays grow without limit; PO list ships full inventory rows |
| CAT-32 | Low | CONFIRMED | Deleting item/category/group leaves dangling refs; modifier-group library not linked to items |
| CAT-33 | Low | CONFIRMED | Duplicate barcodes allowed (menu + inventory), so lookup returns an arbitrary match |
| CAT-34 | Low | CONFIRMED | Invalid date strings → 500 across analytics, predictions and expense filters |
| CAT-35 | Low | CONFIRMED | `GET analytics/daily/:date` writes rows (any role, any date) and caches today's partial snapshot for 10 min |
| CAT-36 | Low | CONFIRMED | Reorder suggestions show "Unknown" for every linked menu item |
| CAT-37 | Low | CONFIRMED | Expense summary counts rejected; creator can approve own expense; ACCOUNTANT permission/route mismatch |
| CAT-38 | Low | CONFIRMED | `analytics/top-items?limit=` NaN/negative → 500; no upper bound |
| CAT-39 | Low | CONFIRMED | Deleting a customer with campaign recipients → FK 500; phone in URL path |
| CAT-40 | Low | CONFIRMED | Publish has no real draft; 86/edits not broadcast; publish spam causes POS refetch storm |

**Counts: Critical 2 · High 11 · Medium 17 · Low 10 (total 40).**

### 3b. Details

#### CAT-01 — Critical — CONFIRMED — Menu writes wipe `groups` and `posLayout`
- **Where:** `menu.service.ts:279-289` (`saveMenuData` writes `categories: menuData` as the *entire* JSON column). Every caller passes only `{categories, items, modifierGroups}`: `:351, :408, :456, :505, :649, :751, :816, :877, :935, :1033, :1097, :1139`. Groups and POS layout are written separately with `{...menuData, …}` (`:1392, :1419, :1446, :1469`).
- **Scenario:** A manager builds POS tabs (`PUT /menu/pos-layout`) and quick-groups, then changes one price (`PATCH /menu/items/:id`) or toggles an item to 86. The blob is rewritten without `groups`/`posLayout`, so every till loses its custom layout. This repeats on every edit, toggle, import and seed.
- **Fix:** Make `saveMenuData` merge, e.g. `{...existingBlob, categories, items, modifierGroups}`, or pass the full `menuData` through.
- **Test:** Create a group and a POS layout, then `createItem`, `toggleItemAvailability`, `deleteModifierGroup`. Assert that `getMenu().groups` and `.posLayout` are unchanged.

#### CAT-02 — Critical — CONFIRMED — Inactive inventory blocks order completion
- **Where:** `inventory.service.ts:252-258` (`findFirst({id, restaurantId, isActive: true})` → `NotFoundException`), called through `deductForOrder` with `tx` (`:559-563`, "let errors propagate") from `order.service.ts:1081-1089` inside the completion transaction. `inventory.service.ts:455-467` (soft delete) and `PATCH {isActive:false}` never unlink recipes. `menu.service.ts:111` only blocks *new* links to inactive items.
- **Scenario:** An owner discontinues the ingredient "Mozzarella". Every order containing a pizza that still lists it now fails `PATCH /orders/:id/status {completed}` with 404 "Inventory item not found", and the whole completion rolls back: tables stay occupied and loyalty is not awarded. Restaurants delete stale ingredients all the time.
- **Fix:** In the deduction path, skip (and log) inactive or missing inventory items instead of throwing. When an inventory item is deactivated, also strip it from recipes.
- **Test:** Link an ingredient, soft-delete the inventory item, complete an order. Expect the completion to succeed with no stock change and a warning logged.

#### CAT-03 — High — CONFIRMED — `createItem` drops fields
- **Where:** `menu.service.ts:626-645` builds `newItem` from an explicit list. The DTO (`dto/menu-item.dto.ts:128-220`) accepts `taxCode`, `taxCategory`, `customTaxRate`, `barcode`, `barcodeFormat`, `isCombo`, `comboComponents`, `durationMinutes`, `bufferBefore/AfterMinutes`, `eligibleStaffIds`, `requiresResource`, `eligibleResourceIds` and commission fields, but none of them are copied. `updateItem` spreads `...dto`, so they only persist via PATCH. `seedTemplate` passes `durationMinutes` (`:1237`), which is then lost.
- **Scenario:** A manager creates "Liquor 28% GST" with `customTaxRate: 28`, and the item is taxed at the default rate. A salon onboarding template creates services with no duration, which breaks appointment scheduling. A scanned barcode set at creation is lost, so `GET /menu/lookup` 404s.
- **Fix:** Build `newItem` as `{...dto, id, image, ingredients, foodCost, sortOrder, isAvailable, createdAt, updatedAt}`, or explicitly copy the missing fields.
- **Test:** `createItem` with every optional field set → `getItemById` returns all of them. Add a tax-calc test for `customTaxRate` on a freshly created item (money path).

#### CAT-04 — High — CONFIRMED — Lost updates on the menu blob; duplicate menu rows
- **Where:** All mutators follow the same read → mutate → write pattern with no transaction, row lock or version check (`menu.service.ts:253-289`). `MenuItem` has only `@@index([restaurantId])` and no unique constraint (`schema.prisma`, model `MenuItem`). `getOrCreateMenuRecord` can race and create two rows, and `findFirst` has no `orderBy`.
- **Scenario:** Two managers edit at once, or a bulk import runs while someone toggles availability. One write overwrites the other and items silently reappear or vanish. On a brand-new business, two first writes create two rows, and later reads return either one.
- **Fix:** Wrap mutations in `$transaction` with `SELECT … FOR UPDATE` on the menu row, or add an optimistic `updatedAt`/version check. Add `@@unique([restaurantId])` (hand-authored migration).
- **Test:** Fire two `createItem` calls in parallel (`Promise.all`) and expect both items present. Run concurrent first-time `createCategory` and expect one menu row.

#### CAT-05 — High — CONFIRMED — Unit conversion ignored
- **Where:** `order.service.ts:1073-1077` pushes `unit: ingredient.unit`. `inventory.service.ts:523-557` aggregates `{totalQuantity, unit}` and then uses only `totalQuantity`. The recipe unit is a free string (`MenuItemIngredientDto.unit`), while the inventory unit is an enum.
- **Scenario:** Inventory "Flour" is tracked in `kg`; the recipe says `200 g`. Each completed order deducts 200 kg, so stock goes deeply negative, auto-reorder fires and accounting/valuation is garbage.
- **Fix:** Either restrict the recipe unit to the inventory item's unit at `resolveIngredients`, or convert it (g↔kg, ml↔l, pcs) and reject incompatible units.
- **Test:** Recipe 200 g with an inventory item in kg → completion deducts 0.2.

#### CAT-06 — High — CONFIRMED — Recurring expenses: every other period, plus first-period duplicate
- **Where:** `expense-scheduler.service.ts:50-61` (window `expenseDate gte getPeriodStart(due) AND lte due`, `id != template`) and `:156-175` (`getPeriodStart = due − 1 period`). Clones are dated exactly `due` (`:77`).
- **Scenario (monthly, template created Jan 15):**
  - Jan 16, 1AM: due = Jan 15. The window [Dec 15, Jan 15] excludes the template, so a clone dated Jan 15 is created. **That duplicates the original expense.**
  - Feb 16: due = Feb 15. The window [Jan 15, Feb 15] contains the Jan 15 clone, so the run is **skipped**.
  - Mar 16: a clone is created.

  Rent is booked in Jan (twice), then Mar, May… Daily and weekly templates behave the same way (generated every other day/week).
- **Fix:** Make the window half-open `(due − period, due]`, i.e. `gt` instead of `gte`, and treat the template's own `expenseDate` as the first occurrence (start from `expenseDate + 1 period`). Better still, store `lastGeneratedFor` on the template and use a unique `(templateId, periodDate)`.
- **Test:** Using fake timers, run the cron daily across 90 days for daily, weekly and monthly templates. Assert exactly one expense per period and no clone for the template's own period.

#### CAT-07 — High — CONFIRMED — Cross-tenant inventory item via PO
- **Where:** `purchase-order.service.ts:47-68` writes `items.create[].inventoryItemId` straight from the DTO (`create-purchase-order.dto.ts`, only `@IsString`), followed by `include: { items: { include: { inventoryItem: true } } }`. `PurchaseOrderItem.inventoryItem` is an FK to the global `inventory_items.id`. `findAll`/`findById` (`:99-123`) include the same relation.
- **Scenario:** A manager in tenant A creates a PO with tenant B's inventory item id. The response, and every later `GET /purchase-orders`, returns B's item name, SKU, cost, stock, `linkedMenuItems` (B's menu item names) and the full `transactions[]` history. `receive` fails later, but by then the data has already leaked. The attacker needs B's UUID; any leak of an id (logs, a shared franchise, support screenshots) makes this exploitable.
- **Fix:** Before creating, `inventoryItem.count({ where: { id: { in: ids }, restaurantId } }) === ids.length`, otherwise 400.
- **Test:** Create a PO with a foreign `inventoryItemId` → 400, and no PO row written.

#### CAT-08 — High — CONFIRMED — PO receive over-credits stock
- **Where:** `purchase-order.service.ts:169` reads the PO **outside** the transaction. `:183-206` computes `newReceivedQty` from the stale `poItem.receivedQuantity` and sets it absolutely. `:226-242` increments stock each time.
- **Scenarios:**
  - (a) A single request `{items:[{id:X,qty:10},{id:X,qty:10}]}` for an ordered quantity of 10 passes the cap twice (0+10 ≤ 10 each time). `receivedQuantity` is set to 10, but **stock goes up by 20**.
  - (b) Two receivers scan the same delivery at once: both read 0 received and both add stock.
  - (c) A receive racing a cancel credits stock on a cancelled PO.
- **Fix:** Inside the transaction, `SELECT … FOR UPDATE` the PO row, re-read items, aggregate duplicate lines, and use `receivedQuantity: { increment }` with a conditional cap check.
- **Test:** Duplicate-line payload → 400 or merged, with stock +10. Run two parallel receives of the full quantity and expect one to succeed.

#### CAT-09 — High — CONFIRMED — Unapproved expenses exported to the ledger
- **Where:** `accounting.service.ts:231-238` (no status filter). Providers loop over all expenses: `quickbooks.provider.ts:55`, `xero.provider.ts:87`, `tally.provider.ts:73`, and generic CSV. Payments *are* filtered to `completed`.
- **Scenario:** STAFF submits a ₹50,000 expense and the manager rejects it. The month-end Tally/QBO import still books it as an Operating Expense with a credit to Cash, so the P&L and tax are wrong.
- **Fix:** Filter to `status: { in: ['approved','paid'] }`, or let the provider choose, defaulting to paid.
- **Test:** Seed pending, rejected, approved and paid expenses → the export contains only approved and paid.

#### CAT-10 — High — CONFIRMED — Phone lookup blind-index mismatch
- **Where:** On write, `customer-pii.ts:54-58` computes `phoneIndex = blindIndex(normalizePhone(phone))` (E.164). On lookup, `customer.service.ts:215` uses `blindIndex(phone)` (raw), and `:75` uses `blindIndex(search)` (raw). The correct helper `customerPhoneIndex` (`customer-pii.ts:115`) is used only for dedup. In plaintext mode, `findUnique({phone})` compares the raw input against the stored normalized value.
- **Scenario:** A cashier types `98765 43210` or `9876543210`. The stored index is for `+919876543210`, so the lookup returns 404. The cashier tries to create the customer and gets 409 "already exists". The POS customer picker is effectively broken in production, where encryption is on.
- **Fix:** Use `customerPhoneIndex(phone)` in `findByPhone` and in `buildSearchOr` (when the search parses as a phone). Normalize in plaintext mode too.
- **Test:** Create with `+91 98765 43210`. `findByPhone('9876543210')` and `findAll({search:'09876543210'})` should both find it, with encryption both on and off.

#### CAT-11 — High — CONFIRMED — Campaigns: stub sender, no consent, no unsubscribe, no scheduler
- **Where:** `campaign.processor.ts:55-65` ("In production, this would dispatch… For now we mark as sent") and `:97-102` (`delivered: sentCount`). `campaign.service.ts:109-121` (recipients = segment or all active customers). `Customer` has no consent field (`marketingOptIn` exists only on `EndCustomer`). There is no unsubscribe route anywhere (`grep unsubscribe` finds nothing). `status: 'scheduled'` (`:46`) has no cron or delayed job. The processor reads `phone`/`email` **ciphertext** (`:42`), so wiring in a real provider would send to ciphertext.
- **Scenario:** A merchant sends a campaign and the UI shows "1,200 delivered" when nothing was sent. Once someone wires in SMS/email, it goes to customers who never consented (TRAI DLT / GDPR / CAN-SPAM exposure), with no opt-out.
- **Fix:** Hide or feature-flag campaigns for launch. Before enabling: add `marketingConsent` + `unsubscribedAt` to `Customer`, filter recipients on them, decrypt in the processor, add a signed unsubscribe link/endpoint, and add a scheduler for `scheduled`.
- **Test:** A recipient without consent is excluded. The processor calls the provider mock with decrypted contact details. An unsubscribe token flips the flag.

#### CAT-12 — High — CONFIRMED (latent until a real sender is wired) — Campaign double-send
- **Where:** `campaign.service.ts:102-170`: status check, update to `sending`, `createMany({skipDuplicates})` and `queue.add` are not atomic and have no `jobId`. `CampaignRecipient` has only `@@index([campaignId, status])` with no unique constraint (`schema.prisma`), so `skipDuplicates` is a no-op. The processor's `findMany({status:'pending'})` → send → `update` sequence is not claim-based. A crash between send and update re-sends on retry (3 attempts).
- **Scenario:** A double-click on "Send" means two requests both see `draft`, insert 2× recipient rows and enqueue two jobs. Two workers send the same customers twice. With paid SMS that is real money and real complaints.
- **Fix:** Use `updateMany({where:{id,status:{in:['draft','scheduled','failed']}}, data:{status:'sending'}})` and require `count===1`. Add `@@unique([campaignId, customerId])`, `jobId: campaignId`, and a per-recipient claim (`updateMany pending→sending`) before calling the provider.
- **Test:** Two `sendCampaign` calls in parallel (`Promise.all`) → exactly one job enqueued and N recipient rows.

#### CAT-13 — High — header CONFIRMED / exposure SUSPECTED — `Cache-Control: public` and PII in Redis
- **Where:** `http-cache.interceptor.ts:58-72` sets `public, max-age=ttl, stale-while-revalidate` on every cached authenticated GET. The store is Redis when `REDIS_URL` is set (`app.module.ts:92-109`). `GET /customers/insights` (`customer.controller.ts:130-133`, 60s) caches `topCustomers[].name` and the **decrypted** `phone`.
- **Scenario:** A CDN or corporate proxy that honours `public` (e.g. a Cloudflare cache rule on `/api/*`) serves one tenant's dashboard or customer insights to whoever requests the same URL, with or without a session. Separately, decrypted phone numbers sit in plaintext in Redis, outside the encryption-at-rest boundary (CLAUDE.md: "Anything that copies `Customer` data elsewhere must encrypt it too").
- **Fix:** Use `private, max-age=…` (or `no-store` for PII routes). Drop `@HttpCacheTTL` on `customers/insights`, or cache only the aggregates.
- **Test:** Assert that the header on cached routes contains `private`. Assert that no route under `customers/*` has `HTTP_CACHE_TTL_KEY` metadata.

#### CAT-14 — Medium — CONFIRMED (static) — Segment list unreachable
- **Where:** `customer.module.ts` registers `controllers: [CustomerController, SegmentController, CampaignController]`. `customer.controller.ts:194` `@Get(':customerId')` is registered before `segment.controller.ts:36` `@Get()` on `customers/segments`. Express matches the first registered route, so `findById(…, 'segments')` runs and returns 404 "Customer not found". It also applies CustomerController's roles, so STAFF gets through to the 404.
- **Fix:** Move segments to `business/:businessId/segments`, or put `SegmentController` first in the module. Optionally add a UUID pipe on `:customerId`.
- **Test:** e2e `GET /customers/segments` → 200 with an array.

#### CAT-15 — Medium — CONFIRMED — Revenue definition
- **Where:** `analytics.service.ts:73-91, 184-193, 272-284, 315-324, 356-367, 404-417` all use `status != 'cancelled'` with **no `deleted_at IS NULL`** and no `payment_status` filter. Compare `order.service.ts:2366-2370` (`completed AND paid`) and `customer.service.ts:436-437` (`completed AND deleted_at IS NULL`).
- **Scenario:** Open tabs, unpaid `pending_approval` online orders, refunded orders and soft-deleted test orders inflate "today's revenue". The dashboard and `/orders/analytics/revenue-trends` disagree.
- **Fix:** Define one `REVENUE_ORDER_PREDICATE` (e.g. `status='completed' AND deleted_at IS NULL`, minus refunds) in `src/lib` and use it everywhere.
- **Test:** Fixture with active, unpaid, deleted and completed orders → dashboard revenue equals the sum of completed ones only.

#### CAT-16 — Medium — CONFIRMED — Financial reads by roles without permission
- **Where:** `analytics.controller.ts:26, 36, 60, 84, 110, 184` have no `@BusinessRoles`. STAFF lacks `ANALYTICS.VIEW` (`roles.constants.ts:303-318`). `expense.controller.ts:181, 259, 292` (`GET expenses`, `summary`, `:id`) have no roles, so STAFF and VIEWER, neither of which has `EXPENSE.READ`, see every expense including vendor contact and creator emails (`expense.service.ts:253-254`).
- **Fix:** Add `@BusinessRoles(SA, FO, RO, MGR, VIEWER, ACCOUNTANT)` to the analytics reads and `(SA, FO, RO, MGR, ACCOUNTANT)` to the expense reads. Keep STAFF limited to their own expenses if needed (`createdBy = me`).
- **Test:** A STAFF session → 403 on `analytics/dashboard` and `expenses/summary`.

#### CAT-17 — Medium — CONFIRMED — Unbounded ranges and cache-busting
- **Where:** `date.util.ts:523-531` (`rangeForDateStrings`) has no maximum span and does not check `start <= end`. Also: `report-builder.service.ts:414-452` (no default range, so all time), `expense.service.ts:496-499` (`getSummary` loads every expense row), `accounting.service.ts:58-60`. The cache key is the raw `originalUrl` (`http-cache.interceptor.ts:52`).
- **Scenario:** A user (any member for `sales`/`top-items`) loops over `GET analytics/top-items?startDate=2000-01-01&endDate=2030-12-31&_=<rand>`. Each request bypasses the cache and runs `jsonb_array_elements` across the tenant's whole order history, so a single tenant can saturate the shared DB within the global throttle.
- **Fix:** Cap spans (e.g. 366 days for analytics, 31–92 days for exports and report builder) and 400 beyond. Normalize the cache key (sorted whitelisted params only).
- **Test:** `startDate` 3 years before `endDate` → 400. `?_=1` and `?_=2` hit the same cache key.

#### CAT-18 — Medium — CONFIRMED — Accounting export job design
- **Where:** `accounting.service.ts:77-126` (synchronous, full `findMany`), `:92-94` (base64 data URL stored in the DB row), `:166-180` (`ready` → `downloaded`, after which a re-download is rejected), `:212/:222/:234/:244` (`lte endDate`, where `new Date('YYYY-MM-DD')` is UTC midnight, so the last day is excluded). There is no reaper for `generating`.
- **Fix:** Allow download in `ready|downloaded`. Use the outlet-TZ half-open range from `rangeForDateStrings`. Cap the range. Move generation to BullMQ with object storage. Mark `generating` rows older than N minutes as `failed`.
- **Test:** Download twice → both 200. A 2026-01-01..2026-01-31 export includes an order at 2026-01-31 20:00 IST.

#### CAT-19 — Medium — CONFIRMED — Report builder correctness and SQL hygiene
- **Where:** `report-builder.service.ts:373, 389, 400`: `SUM(DISTINCT pricing->>'total' / discountAmount / taxAmount)` when an item join is active collapses different orders with equal totals. `ReportFilterDto.paymentMethod` is accepted but never used (`:414-452`). `:166` uses `$queryRawUnsafe` with string-interpolated values guarded only by `escapeString` (`:542-544`, which doubles quotes and strips `;`/`--`). That is safe under `standard_conforming_strings=on` (the PG default) but fragile. No `deleted_at` filter.
- **Fix:** Pre-aggregate orders in a CTE before the item join. Implement or remove `paymentMethod`. Switch to `Prisma.sql` with bound parameters (`$queryRaw`).
- **Test:** Two orders both totalling 500, grouped by category → `taxTotal` equals the sum of both. A filter value containing `'\` round-trips safely.

#### CAT-20 — Medium — CONFIRMED — Wrong time zone in buckets
- **Where:** `analytics.service.ts:408, 415` (`DATE(created_at)` is UTC). `report-builder.service.ts:298, 328, 334` (date/hour/DOW in UTC). `prediction.service.ts:51-53, 68-69, 189-200` (server-local `setHours`/`getDay`). `customer.service.ts:389-391` ("new this month" in server TZ). `expense-scheduler.service.ts:161-170` (`setDate` in server TZ).
- **Scenario:** For an IST outlet, sales between 00:00 and 05:30 fall on the previous day's bar and the "peak hour" chart in the report builder is shifted by 5.5h. The forecast weekday is off around midnight.
- **Fix:** Use `created_at AT TIME ZONE 'UTC' AT TIME ZONE $tz` as already done in `getHourlyBreakdown` (`:316`), and the `date.util` helpers.
- **Test:** An order at 2026-03-10 01:00 IST appears under 2026-03-10 in daily trend and the report builder.

#### CAT-21 — Medium — CONFIRMED — Daily analytics recomputed 2× per completion
- **Where:** `order.service.ts:1100-1123` emits both `order.status_changed` and `order.completed`. `order.listener.ts:51, 74` enqueues both. `order-events.processor.ts:82-108`: `handleOrderStatusChanged(completed)` calls `handleOrderCompleted`, which runs `generateDailyAnalytics` (5 aggregates + a table scan) a second time. The same doubling hits `awardPointsForOrder`, which `order.service.ts:1126` also calls inline (cross-ref: loyalty domain).
- **Scenario:** 1,000 orders/day → 2,000 full-day recomputes, each costing O(orders today), so total work is quadratic. Peak-hour DB load.
- **Fix:** Handle completion in exactly one job type. Debounce analytics regeneration (e.g. a delayed BullMQ job with `jobId: daily:{biz}:{date}`).
- **Test:** Processor spec: one completion → `generateDailyAnalytics` called once.

#### CAT-22 — Medium — CONFIRMED (multi-instance SUSPECTED) — Auto-reorder cron
- **Where:** `purchase-order.service.ts:403-503`. No lock exists anywhere in the repo (`grep advisory|redlock` finds nothing). Open-PO check `status in ['draft','sent']` (`:439`) misses `partially_received`. Rules are not filtered by `inventoryItem.isActive`, restaurant status, or the `inventory` feature flag. Every rule is loaded with `include: inventoryItem` (all JSON arrays) across all tenants. `supplierId: 'auto-reorder'` is a magic string.
- **Scenario:** With 2 API replicas, each run creates 2 identical draft POs. An item with a partially received PO gets a new reorder every 6h. Discontinued items keep spawning POs.
- **Fix:** Add a `pg_try_advisory_lock` (or BullMQ repeatable job) around the cron, include `partially_received`, and filter on active items, active tenants and an enabled feature.
- **Test:** Run `checkAutoReorder()` twice concurrently → one PO. A partial PO exists → no new PO.

#### CAT-23 — Medium — CONFIRMED (multi-instance SUSPECTED) — Recurring-expense cron robustness
- **Where:** `expense-scheduler.service.ts:15-23` (no lock; includes `rejected` templates). `:119-125` (anchor `createdAt`). `:141-144` (`setUTCMonth` overflow on the 29th–31st). `:49-90` (check-then-create race).
- **Fix:** Advisory lock. Anchor on `expenseDate`. Clamp to the last day of the month. Skip `status='rejected'`. Use a unique `(templateId, periodDate)` (see CAT-06).
- **Test:** Template dated Jan 31, monthly → clones on Feb 28/29, Mar 31, Apr 30.

#### CAT-24 — Medium — CONFIRMED — STAFF can set arbitrary stock
- **Where:** `inventory.controller.ts:309` (`POST :id/transaction`, roles include STAFF) → `inventory.service.ts:279-281` (`adjust` sets stock to an absolute value). STAFF has only `INVENTORY.READ` (`roles.constants.ts:311`).
- **Scenario:** A staff member zeroes stock or writes off (`waste`) high-value items to hide theft. Only an audit row records it.
- **Fix:** Limit STAFF to `add` (receiving) and possibly `waste` with a reason; `adjust`/`remove` should require MANAGER+.
- **Test:** STAFF `adjust` → 403.

#### CAT-25 — Medium — CONFIRMED — Unvalidated bulk menu endpoints
- **Where:** `menu.controller.ts:620` (`body: {itemIds; isAvailable}`), `:691` (`{template}`), `:715-723` (`items[]`). These are inline types, which `ValidationPipe` cannot validate. `menu.service.ts:1299-1310` casts `as CreateMenuItemDto`, so `price: -100`, `"abc"` or `NaN`, and names of any length, are stored. Each row costs a full blob rewrite plus an audit row (O(n²)). No transaction, and no dedup on re-run.
- **Fix:** Add `BulkImportDto` (with `@ValidateNested`, `@Min(0)` price, `@ArrayMaxSize(1000)`), `BulkAvailabilityDto`, and `SeedTemplateDto` (`@IsIn(keys)`). Build all rows in memory and write once inside a transaction. Make seed-template refuse if items exist.
- **Test:** Import with `price:-1` → 400. Import of 500 rows → one blob write. Second seed-template → 409.

#### CAT-26 — Medium — CONFIRMED — `menuVersion` overflow
- **Where:** `schema.prisma` `menuVersion Decimal @db.Decimal(4, 2)` (max 99.99); `menu.service.ts:1165-1174` (`+0.1`).
- **Scenario:** A busy outlet that publishes ~3×/day hits 99.99 within a year. From then on `POST /menu/publish` throws numeric overflow (500), and POS clients no longer get `menu:published`.
- **Fix:** Change to `Int` and increment by 1 (migration), or widen the precision.
- **Test:** Set version to 99.9, publish → expect success (after the fix).

#### CAT-27 — Medium — CONFIRMED — Segment rule validation and preview
- **Where:** `create-segment.dto.ts`: `rules: SegmentRulesDto` with only `@IsObject()`. No `@ValidateNested/@Type`, so `minOrders: "x"`, `lastVisitDays: "abc"` (`setDate(NaN)`, Invalid Date, Prisma 500) or `tags: "vip"` (`hasSome` with a string) all get through. `segment.service.ts:201-213` returns `phone`/`email` without `decryptCustomerPii`. `autoRefresh` is stored but nothing reads it.
- **Fix:** Add `@ValidateNested() @Type(() => SegmentRulesDto)` plus numeric validators. Decrypt the preview. Implement or remove `autoRefresh`.
- **Test:** `lastVisitDays:"abc"` → 400. The preview phone equals the plaintext.

#### CAT-28 — Medium — CONFIRMED — Campaign terminal-state gaps
- **Where:** `campaign.processor.ts` has no `@OnWorkerEvent('failed')`. If all 3 attempts throw (e.g. a DB error), the status stays `sending`, and `deleteCampaign` (`campaign.service.ts:247-251`) and `sendCampaign` (`:102`) then refuse forever. `sentCount`/`failedCount` reset on every attempt (`:29-30`), so the final stats only cover the last attempt. `status: failedCount === totalRecipients ? 'failed' : 'sent'` compares an attempt-local count against the total.
- **Fix:** Add a failed-event handler that sets `failed`. Compute stats from `campaign_recipients` with `groupBy` when finalizing.
- **Test:** Processor throws 3× → campaign `failed`. A retry after partial progress → stats equal the recipient table counts.

#### CAT-29 — Medium — CONFIRMED — Deduction model gaps
- **Where:** `order.service.ts:1056-1078` (live `getMenu`, `menuItem.ingredients` only). There is no handling of `orderItem.modifiers` (e.g. "extra cheese") and no expansion of `comboComponents`. Refunds and `cancelItem` have no inventory call (`grep inventoryService` in `payment/` finds nothing).
- **Scenario:** A recipe edited mid-shift changes the deduction for orders placed before the edit. Combos deduct nothing. Retail or salon product refunds never restock.
- **Fix:** Snapshot `ingredients` onto the order line at creation. Expand combos. Add an opt-in restock on refund for non-perishable categories.
- **Test:** Change the recipe after order creation → deduction uses the original recipe. A combo order deducts its component ingredients.

#### CAT-30 — Medium — SUSPECTED — Double deduction on concurrent completion
- **Where:** `order.service.ts:932` (`existing.status === dto.status` checked outside the transaction), `:1001` (`tx.order.update({where:{id}})` with no status guard).
- **Scenario:** Two terminals (POS and KDS) mark the same order complete at the same moment. Both transactions deduct inventory and both emit `order.completed`.
- **Fix:** Use `updateMany({where:{id, status: existing.status}})` and abort if `count===0` (cross-ref: order domain audit).
- **Test:** Two `updateStatus(completed)` calls in parallel → one `StockTransaction` per ingredient.

#### CAT-31 — Low — CONFIRMED — Row bloat
- **Where:** `inventory.service.ts:300, 333` (every transaction is appended to `transactions Json[]` in addition to the `stock_transactions` table). `:317-325` (an `out_of_stock` alert is appended on *every* transaction while at ≤ 0; there is no acknowledge endpoint because `AcknowledgeAlertDto` is unused). `purchase-order.service.ts:102, 116` include full inventory rows (with those arrays) in list responses (cached 30s).
- **Fix:** Stop writing the JSON arrays (the table is authoritative). Dedupe alerts. Use `select` instead of `include` on PO lists.

#### CAT-32 — Low — CONFIRMED — Dangling references and disconnected modifier library
- **Where:** `menu.service.ts:784-832` (`deleteItem` leaves `staff_favorites`, `groups[].itemIds`, `posLayout` tabs and other items' `comboComponents`). `:1118-1157` (`deleteModifierGroup`, harmless because items never reference groups). `addFavorite` (`:1487`) accepts any `menuItemId` string. Category delete is correctly blocked when items exist (`:447-452`). There is no category `parentId`, so category cycles are impossible.
- **Fix:** On item delete, clean favorites, groups and layout. Validate `menuItemId` on favorite add. Decide whether modifier groups should be attached to items (`modifierGroupIds`) or remove the library.

#### CAT-33 — Low — CONFIRMED — Duplicate barcodes
- **Where:** Menu: `menu.service.ts:574` (`find` → first match; no uniqueness check on update). Inventory: `schema.prisma` `@@index([barcode])` with no unique constraint; `inventory.service.ts:580` `findFirst`.
- **Fix:** Reject a duplicate barcode within the tenant on create/update. Add a partial unique index `(restaurant_id, barcode) WHERE barcode IS NOT NULL`.

#### CAT-34 — Low — CONFIRMED — Invalid dates → 500
- **Where:** `analytics.controller.ts:191` (`daily/:date`), `:117` (`hourly?date`), `prediction.controller.ts` (`demand?date`), `expense.controller.ts:196-197, 268-269` (`new Date(str)` passed into Prisma). The ParseDate failure surfaces as a Prisma/RangeError 500.
- **Fix:** Use `@IsDateString` query DTOs or a `ParseDatePipe` and return 400.

#### CAT-35 — Low — CONFIRMED — GET with write side-effects
- **Where:** `analytics.controller.ts:184-206`. Any role can `GET daily/2099-01-01` and persist a snapshot for an arbitrary date. Today's snapshot is generated mid-day and then served for 600s (cached), while CAT-21 keeps regenerating it behind the cache.
- **Fix:** Make the GET read-only (return computed-on-the-fly for today and 404 otherwise), or restrict generation to past dates and managers.

#### CAT-36 — Low — CONFIRMED — Reorder suggestion names
- **Where:** `prediction.service.ts:334-336` reads `link.name || link.menuItemName`, but links are written with `itemName` (`menu.service.ts:178-183`, `inventory.interface.ts:40`).
- **Fix:** Read `link.itemName`.

#### CAT-37 — Low — CONFIRMED — Expense controls
- **Where:** `expense.service.ts:512-514` (`totalAmount` includes `rejected`). `:326-365` (`approve` does not check `approvedBy !== createdBy`). The ACCOUNTANT role holds `EXPENSE.APPROVE/REJECT` (`roles.constants.ts:340-341`), but `expense.controller.ts:329, 356` exclude ACCOUNTANT.
- **Fix:** Exclude rejected from the total. Optionally enforce separation of duties. Align route roles with the permission map.

#### CAT-38 — Low — CONFIRMED — top-items limit
- **Where:** `analytics.controller.ts:104` (`parseInt(limit)` → `LIMIT ${NaN}` in `analytics.service.ts:284` → PG error 500; there is no upper bound).
- **Fix:** Clamp to 1..100 and default to 10 on NaN.

#### CAT-39 — Low — CONFIRMED — Customer delete / URL PII
- **Where:** `customer.service.ts:357-368` only checks orders. `CampaignRecipient.customer` is a required relation (default Restrict), so `tx.customer.delete` raises P2003 and the user gets a 500. `customer.controller.ts:186` puts the phone number in the path, so it lands in access, proxy and APM logs.
- **Fix:** Also block or cascade on recipients and loyalty. Move phone lookup to `POST /customers/lookup {phone}` or a query string that is excluded from logs.

#### CAT-40 — Low — CONFIRMED — Publish semantics
- **Where:** `menu.service.ts:1162-1194`; `order.gateway.ts:87-97`. Edits are already live, so "publish" means nothing to the online menu. 86/price changes emit nothing. Publish has no per-route throttle.
- **Fix:** Emit `menu:updated` (debounced) from every mutator, or implement real draft/publish. Add `@Throttle` on publish.

### 3c. Caching table (every `@HttpCacheTTL` in this domain)

Guards run before the interceptor, so a cached body is only ever served to someone who passed `RolesGuard` and `BusinessAccessGuard` for that URL. The key contains `:businessId`, so **no cross-tenant or cross-role leak via the Redis key**. None of these responses vary by role or user, apart from `favorites`, which is not cached. Writes never invalidate the cache. Every route also sends `Cache-Control: public` + `stale-while-revalidate=ttl/2`, so browser staleness can reach 1.5× the TTL (CAT-13).

| Endpoint | TTL | Varies by role/user? | Staleness risk | Cache-bust DoS? | Verdict |
|---|---|---|---|---|---|
| `GET analytics/dashboard` | 30s | No | Low (KPIs) | Low (fixed window) | OK; switch to `private` |
| `GET analytics/sales` | 60s | No | Low | **Yes**, uncapped range | Cap range + normalize key (CAT-17) |
| `GET analytics/payments` | 60s | No | Low | **Yes** | same |
| `GET analytics/top-items` | 120s | No | Low | **Yes**, jsonb expansion; `limit` 500 | same + CAT-38 |
| `GET analytics/hourly` | 30s | No | Low | Low (1 day) | OK |
| `GET analytics/staff` (MGR+) | 120s | No | Low | Yes | Cap range |
| `GET analytics/report` (MGR+) | 120s | No | Low | **Yes**, 5 queries/request | Cap range |
| `GET analytics/daily/:date` | 600s | No | **Medium**: today's snapshot frozen 10 min; GET writes | Yes (each new date = generation + write) | Don't cache today; make it read-only (CAT-35) |
| `GET predictions/forecast` | 300s | No | Low | Low (days clamped 1..30) | OK |
| `GET predictions/demand` | 300s | No | Low | Medium (any `date`) | Validate date |
| `GET predictions/reorder-suggestions` | 120s | No | Low | Low | OK |
| `GET customers/insights` | 60s | No | Low | Low | **Remove**: decrypted PII stored in Redis (CAT-13) |
| `GET inventory` | 30s | No | **Medium**: a manager doing stock-take sees pre-adjust counts for 30s and may adjust twice. No oversell risk, because deduction is server-side under `FOR UPDATE` and order placement does not gate on stock. | Low (paginated) | Lower to 5–10s or invalidate on transaction |
| `GET inventory/stats` | 30s | No | Low | Low | OK |
| `GET inventory/low-stock` | 60s | No | Low | Low | OK |
| `GET inventory/expiring` | 60s | No | Low | Low (`days` unbounded but cheap) | OK |
| `GET menu/categories/:id` | 60s | No | **Medium**: inconsistent with uncached `GET menu/categories`; rename or deactivate invisible for 60s | Low | Remove (blob read is cheap) |
| `GET menu/modifier-groups` | 60s | No | Low–Medium: edits invisible 60s (library isn't linked to items, CAT-32) | Low | Remove or invalidate |
| `GET purchase-orders` | 30s | No | Medium: a just-received PO still shows `sent`, inviting a double receive (CAT-08) | Low | Remove or invalidate on receive |

### 3d. Incomplete flows and stubs

| Area | Gap | Ref |
|---|---|---|
| Campaign send | Processor marks sent without sending; no consent, no unsubscribe | CAT-11 |
| Campaign `scheduled` | No scheduler; stays scheduled forever | CAT-11 |
| Campaign `sending` | No exit on job failure | CAT-28 |
| Segment `autoRefresh` | Stored, never used | CAT-27 |
| Customer import | No endpoint (only single create) | F8 |
| Accounting export | `generating` never reaped; one-shot download | CAT-18 |
| Purchase order | No edit/delete of draft; no `closed`; no supplier entity; auto-POs not sent | §1.5 |
| Inventory alerts | Written, never acknowledged or notified (`AcknowledgeAlertDto`, `BulkStockUpdateDto` unused) | CAT-31 |
| Low stock → 86 | Not implemented | F2 |
| Refund → restock | Not implemented | CAT-29 |
| Daily analytics | `customerInsights` hardcoded 0, `inventoryConsumed: []`, `averageTurnoverTime: 0` (`analytics.service.ts:511, 522-526, 538`) | — |
| Forecast with no data | Returns zeros at confidence 0.1; no "insufficient data" flag | F7 |
| Modifier groups | Library not linked to items | CAT-32 |
| Menu draft/publish | No draft concept | CAT-40 |

### 3e. Authz / tenant checks: verified OK

| Check | Result |
|---|---|
| All Prisma queries in these 7 modules filter by `restaurantId` (or by an id already proven to be tenant-scoped) | OK, except CAT-07 (PO `inventoryItemId`) |
| Raw SQL (`analytics`, `prediction`, `segment`, `customer.insights`, `inventory FOR UPDATE`) includes `restaurant_id = $x` | OK (report builder interpolates an escaped `restaurantId` from the route param, which the guard has already validated) |
| Menu `categoryId` / ingredient `inventoryItemId` from body | OK, validated against the tenant blob or `restaurantId` |
| Expense `categoryId` | OK (`findCategoryByIdOrFail(restaurantId, …)`) |
| Campaign `segmentId` | OK, tenant-checked. There are no `customerIds` in the body; recipients are derived server-side. |
| Auto-reorder rule `inventoryItemId` | OK, tenant-checked (`purchase-order.service.ts:356`) |
| PII export roles | Customer export is limited to SA/FO/RO/MGR. Accounting export (RO/FO/MGR/ACCOUNTANT) carries `customerInfo.name` from the plaintext Order domain. |
| CSV formula injection | OK (`generateCsv`, generic/xero `escapeCsv`) |

---

## 4. Test scenarios to run before launch

**Blocking (Critical/High)**
- [ ] CAT-01: create a POS layout and a group, then edit one item price. Layout and groups are still present.
- [ ] CAT-02: link an ingredient, soft-delete the inventory item, complete an order containing the dish. The completion succeeds.
- [ ] CAT-03: create an item with `customTaxRate`, `barcode`, `durationMinutes`. All persist. Ring it up and verify the tax amount.
- [ ] CAT-04: send 20 parallel `PATCH items/:id` calls on different items. All changes persist.
- [ ] CAT-05: recipe in g, inventory in kg. The deduction is converted, or the link is rejected.
- [ ] CAT-06: simulate 3 months of the 1AM cron for one monthly template. Exactly one clone per month, and none for the creation month.
- [ ] CAT-07: as tenant A, create a PO with tenant B's `inventoryItemId`. Expect 400 and no B data in the response.
- [ ] CAT-08: receive with a duplicate line, and run two parallel receives. Stock never exceeds the ordered quantity.
- [ ] CAT-09: Tally/QBO/Xero/CSV export with a rejected expense in range. The rejected expense is absent.
- [ ] CAT-10: create a customer as `+91 98765 43210` and look them up at the POS as `9876543210`. Found (encryption ON, prod-like keys).
- [ ] CAT-11/12: decide whether campaigns ship. If yes: consent filter, unsubscribe, real sender with decrypted contacts, double-click send produces one job. If no: hide the UI and the route.
- [ ] CAT-13: check the response headers on `analytics/dashboard` and `customers/insights` behind the production CDN. No `public`; insights not cached.

**Should-fix / verify (Medium)**
- [ ] CAT-14: `GET /customers/segments` returns the list.
- [ ] CAT-15: dashboard revenue matches the order-module revenue for the same day (only completed + paid, not deleted).
- [ ] CAT-16: a STAFF session gets 403 on `analytics/dashboard`, `analytics/sales`, `expenses`, `expenses/summary`.
- [ ] CAT-17: `analytics/report?startDate=2000-01-01&endDate=2030-12-31` is rejected. `?_=x` cache-busting does not create new keys.
- [ ] CAT-18: one-year accounting export on a seeded high-volume tenant completes in under N seconds and is re-downloadable. The last day of the range is included.
- [ ] CAT-19: report builder with category dimension + taxTotal on two equal-total orders equals the sum of both.
- [ ] CAT-20: an IST order at 01:00 shows on the correct day in daily trend and the report builder.
- [ ] CAT-21: one order completion triggers exactly one `generateDailyAnalytics` and one loyalty award.
- [ ] CAT-22/23: start two API instances and fire both crons. No duplicate POs or expenses.
- [ ] CAT-24: STAFF `adjust` is rejected.
- [ ] CAT-25: import with negative or NaN price is rejected. A 500-row import is atomic.
- [ ] CAT-26: publish at version 99.9 succeeds (after the fix).
- [ ] CAT-27: segment `lastVisitDays:"abc"` → 400. The preview shows decrypted phones.
- [ ] CAT-28: kill the worker mid-campaign. The campaign ends `failed` and can be deleted.
- [ ] CAT-29/30: parallel complete from POS and KDS produces a single deduction.

**Smoke (Low)**
- [ ] Invalid `date` params on `analytics/daily/:date`, `hourly`, `predictions/demand`, `expenses?startDate=` → 400, not 500.
- [ ] `top-items?limit=abc` → 200 with the default 10.
- [ ] Reorder suggestions show real linked menu item names.
- [ ] Duplicate barcode on a second inventory/menu item → 409.
- [ ] Deleting a menu item removes it from favorites, groups and POS layout.
- [ ] Deleting a customer that was a campaign recipient → 400 with a clear message, not 500.
- [ ] An inventory item at 0 stock after 100 transactions has at most one open `out_of_stock` alert.
