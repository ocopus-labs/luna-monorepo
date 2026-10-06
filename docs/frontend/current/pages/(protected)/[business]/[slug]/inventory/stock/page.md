# Inventory stock

- **Route:** `/:business/:slug/inventory/stock` · **File:** `frontend/src/routes/(protected)/[business]/[slug]/inventory/stock/+page.svelte` (+ `+page.ts`)
- **Area:** Back office / inventory

## Purpose
List stock items (ingredients, supplies), add/edit/delete them, adjust stock levels, view per-item movement history, export CSV, and read reorder suggestions and demand predictions.

## Access
- **Who:** staff session with business membership. Backend gates every route on feature `inventory` (`@RequireBusinessFeature('inventory')`).
- **Backend roles vs. UI:**

| Capability | Backend `@BusinessRoles` | UI check |
|---|---|---|
| List / stats / item / history | any member | none |
| Create / edit item | owner, franchise owner, manager | `canModify(userRole)` (everyone except `viewer`/`accountant`) |
| Stock transaction (adjust) | owner, franchise owner, manager, staff | `canModify` |
| Delete item | owner, franchise owner only | `canModify` |
| Export | super admin, franchise owner, owner, manager | none (button always shown) |
| Reorder suggestions / demand prediction | owner, franchise owner, manager | none; failures are swallowed |

- **Redirects and guards:** `[slug]/+layout.server.ts` redirects `/inventory*` to `dashboard?feature_disabled=inventory` when the feature is off (only when `enabledFeatures` is non-empty). See [global/](../../../../../../global/) (permissions and feature gating).

## Inputs
- **Route params:** `business`, `slug`.
- **Query params:** `limit` (default 25), `offset` (default 0). Not clamped client-side; the server clamps `limit` to 1–100.
- **Parent layout data used:** `businessId`, `business.settings.currency`, `userRole`.

## Data loaded
| When | Call | Purpose | Notes |
|---|---|---|---|
| load (`depends('app:inventory')`) | `GET /business/:businessId/inventory?limit&offset` (`lib/api/inventory.ts#getInventoryItems`) | Page of items, `{items, total}` | Server `@HttpCacheTTL(30)`. Load passes SvelteKit `fetch`, so the 30s client cache is bypassed here. |
| load | `GET /business/:businessId/inventory/stats` (`#getInventoryStats`) | Stats | `@HttpCacheTTL(30)`. **Loaded but never rendered.** |
| load | `GET /business/:businessId/analytics/predictions/demand` (`lib/api/analytics.ts#getDemandPrediction`) | Demand planning table (top 20) | MANAGER+, `@HttpCacheTTL(300)`. Error → `[]`. |
| load | `GET /business/:businessId/analytics/predictions/reorder-suggestions` (`#getReorderSuggestions`) | Reorder suggestion cards | MANAGER+, `@HttpCacheTTL(120)`. Error → `[]`. |

All four run in one `Promise.all`; if items or stats fail, the page gets empty items plus `error` (never displayed).

## Client state
- `inventory` = `data.items` (derived). `searchQuery` (name/SKU, 300ms debounce), `categoryFilter`, `stockFilter` (`low` = current < minimum, `ok` = current ≥ minimum). **All filtering is client-side over the current page only.**
- Stats cards (Total items, Low stock count, Total value = Σ current × costPerUnit) are derived from the **current page**, not `GET /inventory/stats`.
- Stock status per item: ratio current/minimum `< 0.5` Critical, `< 1` Low, else OK.
- Dialog state: `showAddDialog`, `editingItem`, `adjustingStock {item, adjustment, reason}`, `historyItem`, `deleteItemId`.
- SKU auto-generation: while the add dialog is open and the user hasn't typed in SKU, SKU = `<first 3 letters of category label>-<initials of name, max 3><random 100–999>`.
- Enums (client constants): categories `raw_materials, beverages, dairy, meat, seafood, vegetables, fruits, spices, condiments, packaging, cleaning, equipment, other`; units `kg, g, l, ml, piece, dozen, box, pack, bottle, can, bag`.
- Persistence: none.

## User actions
| Action | Preconditions | Call | On success | On failure |
|---|---|---|---|---|
| Change page | `total > limit` | URL `offset` via `goto(replaceState)` → reload | New page | — |
| Add item | name and SKU non-empty | `POST /business/:businessId/inventory` (`#createInventoryItem`) `{name, sku, category, currentStock, minimumStock, unit, costPerUnit, trackExpiry, expiryDate?}` | Toast, close, `invalidate('app:inventory')` | Toast via `userFriendlyError` |
| Edit item | — | `PATCH /business/:businessId/inventory/:id` (`#updateInventoryItem`; no `currentStock`; stock changes only via adjust) | Toast, close, invalidate | Toast |
| Adjust stock | adjustment ≠ 0 and current + adjustment ≥ 0 (confirm disabled if negative) | `POST /business/:businessId/inventory/:id/transaction` (`#processStockTransaction`) `{type: add|remove, quantity: abs, reason?}`. The API also accepts `adjust`, `waste`, `transfer`; the UI never sends them. | Toast, close, invalidate | Toast |
| Quick −5 / −1 / +1 / +5 | adjust dialog open | local only; minus buttons floor at −currentStock | Preview of resulting stock shown | — |
| View history | — | none: renders `item.transactions` embedded in the list row (type, qty, previous → new stock, reason, date) | — | Empty message if none |
| Delete item | confirm dialog | `DELETE /business/:businessId/inventory/:id` (`#deleteInventoryItem`) | Toast, invalidate | Toast (403 for manager/staff) |
| Export CSV | — | `fetch('/api/business/:businessId/inventory/export?category=')` (`#exportInventory`) | Downloads `inventory-YYYY-MM-DD.csv` | Toast. **Always 404 (FE-02).** |

## UI states
- Loading: SvelteKit load (no skeleton on the page itself).
- Empty: "No inventory items" when the filtered current page is empty (same message for "no matches").
- Error: load error is swallowed; shows the empty state.
- Forbidden: backend 403s surface only as toasts.
- Feature disabled: layout redirect.
- Reorder suggestions and demand sections are hidden when their arrays are empty (always for staff/viewer).

## Realtime
None. Refresh-after-mutation via `invalidate('app:inventory')`, which re-runs all four calls.

## Validation rules
- Client: name and SKU required (add); numbers `min=0`; cost step 0.01; expiry date `min = today` on add only; adjustment cannot drive stock below zero.
- Server (`create-inventory.dto.ts`): string `MaxLength` 100/50 on name/SKU etc. Surface 400 messages.

## Navigation
- **Reached from:** sidebar Inventory → Stock; bottom nav Inventory.
- **Links / goes to:** nothing (purchase orders and suppliers are not linked from here).

## Design references
See [design-refs](../../../../../../../design-refs/README.md): [R08](../../../../../../../design-refs/R08-pos-dashboard-kpis-low-stock.jpg) (low-stock alert list), [R09](../../../../../../../design-refs/R09-sales-dashboard-activity-feed.png) (stock status badges).
- **R08 low-stock alert list** → a Low stock view fed by `GET /inventory/low-stock` (active items with server `status` `LOW_STOCK` or `OUT_OF_STOCK`, lowest stock first), each row showing name, current stock and unit. Same `inventory` feature gate as the page; any member may read it. Not a count over the loaded page (`INVENTORY-STOCK-SA-03`).
- **R08 low-stock row → action** → for MANAGER+ the row offers "Add to PO" (`INVENTORY-STOCK-SA-05`); STAFF see the list read-only plus their allowed adjust types.
- **R09 stock status badge** → one badge per item row (In stock / Low stock / Out of stock) from the item's server `status`, which the backend recalculates on every write (`calculateStatus`: ≤ 0 out, ≤ `minimumStock` low). Status colours come from the shared status map, not per-badge colours (`INVENTORY-STOCK-SA-07`).
- **R08 header counts** → "Low stock" and "Out of stock" counts come from `GET /inventory/stats` (`lowStockCount`, `outOfStockCount`), per `INVENTORY-STOCK-MF-03`.

## Known issues and rebuild notes
- **FE-02:** export uses a relative `/api/business/...` URL without `/v1`, so it 404s everywhere. Build from the API base. See `docs/api-audit/09-frontend-contract.md`.
- **FE §4 stale list:** server `@HttpCacheTTL(30)` on `GET /inventory` (and `/stats`) isn't invalidated on writes, so after add/edit/adjust the re-fetched list can still be stale for up to 30s. The client 30s GET cache ([global/](../../../../../../global/), API client) does not apply to load calls but does apply to any rebuild that fetches with the browser client. Rebuild: no shared cache on lists you just mutated, or apply the mutation response locally.
- **CAT-02 (fixed server-side):** deleting an item now unlinks it from every menu recipe and recalculates `foodCost`. The confirm dialog should say that linked recipes will lose this ingredient.
- Stats are computed from the current page. Use `GET /inventory/stats` (already fetched).
- Search and filters are client-side on one page. Push `category`/`lowStock` to the server (the API supports them).
- History reads the embedded `transactions` JSON; the paginated `GET /inventory/:id/transactions` is unused.
- Role gating is too loose: hide delete for non-owners, add/edit for staff, export for staff/viewer.
- Unused API surface for a rebuild: `low-stock` (`#getLowStockItems`), `expiring` (`#getExpiringItems`), `lookup` (`#lookupInventoryByBarcode`), `scan-receive` (`#scanReceiveInventory`), `sku/:sku` (`#getInventoryItemBySku`), `:id` (`#getInventoryItemById`), `:id/transactions` (`#getStockTransactions`). None is called anywhere in the app.
- The list API has no name/SKU search parameter (only `category`, `status`, `active`, `lowStock`).

## Must fix in the rebuild

| ID | Priority | Problem today | Required behaviour | Source |
|---|---|---|---|---|
| `INVENTORY-STOCK-MF-01` | P0 | Export CSV always 404s: relative `/api/business/…` without `/v1` (FE-02). | Build the export URL from the API base; MANAGER+ only. | backend/src/modules/inventory/inventory.controller.ts:103, FE-02 |
| `INVENTORY-STOCK-MF-02` | P1 | After add/edit/adjust the reload can return the 30 s server-cached list, so changes look lost. | Apply mutation responses locally; no shared cache on a just-mutated list. | backend/src/modules/inventory/inventory.controller.ts:79, FE §4 |
| `INVENTORY-STOCK-MF-03` | P1 | Stats cards are computed from the current page. | Use `GET /inventory/stats` (already loaded). | `inventory/stock/+page.svelte` |
| `INVENTORY-STOCK-MF-04` | P1 | Load errors (items or stats) are swallowed into the empty state. | Error state with retry; suggestions/demand load independently. | `inventory/stock/+page.ts` |
| `INVENTORY-STOCK-MF-05` | P1 | Role gating is `canModify`: staff see add/edit (MANAGER+), managers/staff see delete (owner/franchise-owner only), everyone sees export (MANAGER+). | Per-action gating matching the backend; handle 403 by code. | backend/src/modules/inventory/inventory.controller.ts:51,104,265,340 |
| `INVENTORY-STOCK-MF-06` | P1 | Search, category and low-stock filters run over one page only. | Server `category`/`lowStock` filters with pagination; server search needs backend work. | backend/src/modules/inventory/inventory.controller.ts:80-99 |
| `INVENTORY-STOCK-MF-07` | P2 | Delete confirm doesn't say linked recipes lose the ingredient (CAT-02 fix unlinks it and recalculates food cost). | Warn with the linked menu items before delete. | CAT-02, FIX-LOG C7 |
| `INVENTORY-STOCK-MF-08` | P2 | Category and unit lists are frontend-only constants. | Shared constants with the backend. | — |

## Should add

| ID | Priority | Capability | Backend support | Source |
|---|---|---|---|---|
| `INVENTORY-STOCK-SA-01` | P1 | Wastage and correction entries (`waste`, `adjust`) with a reason, restricted to MANAGER+ (STAFF can set absolute stock today, CAT-24). | existing endpoint (`TRANSACTION_TYPES`) | CAT-24 |
| `INVENTORY-STOCK-SA-02` | P1 | Paginated movement history (`#getStockTransactions`) instead of the embedded JSON array (which grows unbounded, CAT-31). | existing endpoint `GET :id/transactions` | CAT-31 |
| `INVENTORY-STOCK-SA-03` | P1 | Low-stock and expiring views (`#getLowStockItems`, `#getExpiringItems`). | existing endpoints | — |
| `INVENTORY-STOCK-SA-04` | P2 | Barcode lookup and scan-to-receive (`#lookupInventoryByBarcode`, `#scanReceiveInventory`). | existing endpoints (duplicate barcodes allowed, CAT-33) | CAT-33 |
| `INVENTORY-STOCK-SA-05` | P2 | Create a purchase order from a reorder suggestion; links to POs and suppliers. | existing endpoints (PO creation blocked by FE-06 today) | FE-06 |
| `INVENTORY-STOCK-SA-06` | P2 | Server-side name/SKU search. | needs backend work | — |
| `INVENTORY-STOCK-SA-07` | P1 | Stock status badge (In stock / Low stock / Out of stock) from the item's server `status`, replacing today's client ratio (Critical < 0.5, Low < 1), which disagrees with the server at `current = minimum` and has no "out of stock". | existing endpoint `GET /business/:businessId/inventory` (`status` per item, set by `inventory.service.ts#calculateStatus`) | design-refs R09 |
