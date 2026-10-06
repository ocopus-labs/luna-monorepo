# New purchase order

- **Route:** `/:business/:slug/inventory/purchase-orders/new` · **File:** `frontend/src/routes/(protected)/[business]/[slug]/inventory/purchase-orders/new/+page.svelte` (+ `+page.ts`)
- **Area:** Back office / inventory

## Purpose
Build a purchase order for one supplier from inventory items, then save it as a draft or save and send it.

## Access
- **Who:** staff session. Backend `POST /purchase-orders` requires owner, franchise owner or manager, plus feature `inventory`.
- **UI check:** none on this page. The list page hides the entry button for `viewer`/`accountant`.
- **Redirects and guards:** `/inventory*` feature redirect. See [global/](../../../../../../../global/).

## Inputs
- **Route params:** `business`, `slug`.
- **Query params:** none.
- **Parent layout data used:** `businessId`, `business.settings.currency`.

## Data loaded
| When | Call | Purpose | Notes |
|---|---|---|---|
| load (`depends('app:purchase-orders')`) | `GET /business/:businessId/inventory?limit=500&active=true` (`lib/api/inventory.ts#getInventoryItems`) | Item picker source | The server clamps `limit` to **100**, so only the first 100 items can be picked. |
| load (same `Promise.all`) | `GET /business/:businessId/suppliers?status=active&limit=200` (`#getSuppliers`) | Supplier picker | **No backend route (FE-06), so this always 404s.** The `Promise.all` rejects and the page gets `inventoryItems: []` and `suppliers: []`. |

## Client state
- Form: `supplierId`, `orderDate` (defaults to today's UTC date), `expectedDate`, `notes`.
- `lineItems: {id (uuid), inventoryItemId, itemName, itemSku, itemUnit, quantity (default 1), unitPrice (default item.costPerUnit)}[]`.
- Item search: `itemSearchQuery`, `showItemSearch`. Results are items whose name or SKU matches, minus those already added, capped at 10.
- `totalAmount` = Σ quantity × unitPrice. Display only; the server recomputes it.
- Persistence: none. Navigating away loses the draft.

## User actions
| Action | Preconditions | Call | On success | On failure |
|---|---|---|---|---|
| Add line | item search open with a query | local | Line added (qty 1, price = cost) | "No items found" |
| Edit quantity / unit price | — | local; qty floored at 0.001, price at 0 | — | — |
| Remove line | — | local | — | — |
| Save as draft | `validate()` passes | `POST /business/:businessId/purchase-orders` (`#createPurchaseOrder`) `{supplierId, orderDate, expectedDate?, notes?, items: [{inventoryItemId, quantity, unitPrice}]}` | Toast, go to list | Toast |
| Save & send | as above | Create, then `PATCH …/purchase-orders/:id/send` (`#markPurchaseOrderSent`) | Toast "created and sent". If the send fails: toast "created (failed to auto-send…)". Then go to list. | Toast if the create fails |
| Back | — | navigate to list | — | — |

## UI states
- Normal: the form with an empty line list.
- Current reality: both pickers are empty and no error is shown (the load `error` is never rendered), so every save fails with "Please select a supplier".

## Realtime
None.

## Validation rules
- Client (`validate()`): supplier required; order date required; at least one line; each quantity > 0; each unit price ≥ 0. The expected-date input has `min = orderDate`, but submit doesn't check it.
- Server (`create-purchase-order.dto.ts`): `supplierId` must be a non-empty string (not checked against any table); `orderDate`/`expectedDate` must be ISO dates; `unitPrice ≥ 0`.

## Navigation
- **Reached from:** purchase orders list → New purchase order.
- **Links / goes to:** back to the list (`../`) after a save or Back.

## Known issues and rebuild notes
- **FE-06 (P0):** suppliers has no backend (no controller, no `Supplier` model). Suppliers load in the same `Promise.all` as items, so **no purchase order can be created from the UI**. In the rebuild, either build suppliers first, or load them independently and allow a free-text supplier. See `docs/api-audit/09-frontend-contract.md` and the FIX-LOG "Catalog / back office" batch (queued).
- The item picker stops at 100 items because of the server clamp. Use server-side search (`GET /inventory/lookup` or a search query) instead of loading everything.
- Show load errors instead of an empty picker.
- **CAT-07 (backend, queued):** create doesn't check that `inventoryItemId` belongs to the tenant (`purchase-order.service.ts:59-66`) and returns the joined row. The UI only offers own items, but the rebuild must never send ids from anywhere else.
- "Save & send" is two calls and not atomic. Keep the partial-success message, or send the status on create if the API adds that.

## Must fix in the rebuild

| ID | Priority | Problem today | Required behaviour | Source |
|---|---|---|---|---|
| `INVENTORY-PURCHASE-ORDERS-NEW-MF-01` | P0 | Suppliers 404 inside the same `Promise.all` as items, so both pickers are empty and no PO can be created (FE-06). | Load items independently; allow PO creation without the suppliers API (free-text supplier) until it exists. | `new/+page.ts:10`, FE-06 |
| `INVENTORY-PURCHASE-ORDERS-NEW-MF-02` | P1 | Item picker stops at 100 items (server clamps `limit=500`). | Server-side search/paging in the picker. | `clampPagination` |
| `INVENTORY-PURCHASE-ORDERS-NEW-MF-03` | P1 | Load errors aren't shown; every save fails with "Please select a supplier". | Error state with retry. | `purchase-orders/new/+page.ts` |
| `INVENTORY-PURCHASE-ORDERS-NEW-MF-04` | P1 | No role check on the page; staff can fill the form and get 403 on save. | Gate on MANAGER+ before the form renders. | backend/src/modules/purchase-order/purchase-order.controller.ts:40 |
| `INVENTORY-PURCHASE-ORDERS-NEW-MF-05` | P2 | Expected date ≥ order date isn't checked on submit; order date defaults to the UTC date, not the outlet's. | Validate on submit; default to the outlet-timezone date. | — |
| `INVENTORY-PURCHASE-ORDERS-NEW-MF-06` | P2 | Navigating away loses the draft. | Warn on unsaved changes. | — |
| `INVENTORY-PURCHASE-ORDERS-NEW-MF-07` | P2 | Save & send is two non-atomic calls. | Keep the partial-success message, or create with status `sent` if the API adds it. | — |

## Should add

| ID | Priority | Capability | Backend support | Source |
|---|---|---|---|---|
| `INVENTORY-PURCHASE-ORDERS-NEW-SA-01` | P1 | Supplier picker backed by supplier records, with free-text fallback. | needs backend work | FE-06 |
| `INVENTORY-PURCHASE-ORDERS-NEW-SA-02` | P2 | Prefill lines from reorder suggestions. | existing endpoint `GET …/analytics/predictions/reorder-suggestions` | — |
| `INVENTORY-PURCHASE-ORDERS-NEW-SA-03` | P2 | Server-side item search for the picker (name/SKU). | needs backend work (`lookup` is barcode-only) | — |
