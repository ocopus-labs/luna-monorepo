# Suppliers

- **Route:** `/:business/:slug/inventory/suppliers` · **File:** `frontend/src/routes/(protected)/[business]/[slug]/inventory/suppliers/+page.svelte` (+ `+page.ts`)
- **Area:** Back office / inventory

## Purpose
Meant for managing supplier contacts: add, edit, view, delete and set status. **It doesn't work, because there is no backend.**

## Access
- **Who:** staff session. The UI has no role checks: Add/Edit/Delete are shown to everyone, including viewers.
- **Backend:** none. Every call 404s (FE-06).
- **Redirects and guards:** `/inventory*` feature redirect. See [global/](../../../../../../global/).

## Inputs
- **Route params:** `business`, `slug`.
- **Query params:** `page` (default 1), `limit` (default 20, clamped 1–100).
- **Parent layout data used:** `businessId`.

## Data loaded
| When | Call | Purpose | Notes |
|---|---|---|---|
| load | `GET /business/:businessId/suppliers?limit&offset` (`lib/api/inventory.ts#getSuppliers`) | `{suppliers, total}` | **No route.** The 404 leaves an empty list, zero stats and an `error` that is never shown. |
| load | `GET /business/:businessId/suppliers/stats` (`#getSupplierStats`) | `{total, active, inactive, totalOrders}` | **No route.** Unused even if it worked: the page computes stats locally. |

## Client state
- `suppliers` = `$state(data.suppliers)`. It is set once, so it doesn't update when pagination reloads the data.
- `searchQuery` (name or contact person) and `statusFilter` (`all|active|inactive|pending|blacklisted`), both applied client-side.
- Stats derived from the loaded list: total, active, Σ `totalOrders`.
- Category options (hardcoded): Dairy, Sauces, Oils, Dry Goods, Herbs, Vegetables, Meat, Seafood, Beverages.
- Supplier shape (client type): `name, contactPerson?, phone?, email?, address?, categories[], status, rating?, totalOrders, lastOrderDate?, paymentTerms?, notes?`.

## User actions
| Action | Preconditions | Call | On success | On failure |
|---|---|---|---|---|
| Add supplier | name non-empty | `POST /business/:businessId/suppliers` (`#createSupplier`) `{name, contactPerson?, phone?, email?, address?, categories?}` | Appended locally, toast | Toast (always a 404) |
| Edit supplier | — | `PATCH /business/:businessId/suppliers/:id` (`#updateSupplier`) `{name, contactPerson, phone, email, address, status}`; categories can't be edited | Replaced locally | Toast |
| View supplier | — | local dialog (contact details, categories, Edit shortcut) | — | — |
| Delete supplier | confirm dialog | `DELETE /business/:businessId/suppliers/:id` (`#deleteSupplier`) | Removed locally | Toast |
| Paginate | — | `goto('?page=&limit=')` | Load re-runs, but the list doesn't change (see Client state) | — |

## UI states
- Empty: "No suppliers yet" when nothing loaded; "No suppliers found" when filters match nothing.
- Error: falls back silently to the empty state. In practice the page always shows it.

## Realtime
None.

## Validation rules
- Client: name is required; email uses an email-type input only.

## Navigation
- **Reached from:** sidebar Inventory → Suppliers.
- **Links / goes to:** nothing.

## Known issues and rebuild notes
- **FE-06 (P0):** none of the six supplier calls (`inventory.ts:313-358`) has a controller, and there is no `Supplier` model. The page is dead and also blocks [purchase-orders/new](../purchase-orders/new/page.md). FIX-LOG lists it under "Catalog / back office" (queued). Don't rebuild this page until the backend contract exists, and hide the nav entry until then.
- `purchaseOrder.supplierId` is a free string today. A supplier model needs a migration path for existing POs, including the `'auto-reorder'` value.
- The local `$state` copy of load data goes stale on pagination. Derive from load data in the rebuild.
- `#getSupplierById` is never called.
- Add role gating once the backend defines it (likely MANAGER+ for writes, as for purchase orders).

## Must fix in the rebuild

| ID | Priority | Problem today | Required behaviour | Source |
|---|---|---|---|---|
| `INVENTORY-SUPPLIERS-MF-01` | P0 | Every supplier call 404s; the page is dead and shows a permanent empty state (FE-06). | Don't ship the page or its nav entry until the backend exists. | `inventory.ts:313-358`, FE-06 |
| `INVENTORY-SUPPLIERS-MF-02` | P1 | Errors fall back silently to "No suppliers yet". | Error state. | `inventory/suppliers/+page.ts` |
| `INVENTORY-SUPPLIERS-MF-03` | P1 | Add/edit/delete shown to every role, including viewers. | Gate writes (expected MANAGER+, matching POs). | — |
| `INVENTORY-SUPPLIERS-MF-04` | P2 | `$state(data.suppliers)` is set once, so pagination doesn't update the list. | Derive from load data. | `inventory/suppliers/+page.svelte` |

## Should add

| ID | Priority | Capability | Backend support | Source |
|---|---|---|---|---|
| `INVENTORY-SUPPLIERS-SA-01` | P1 | Supplier CRUD (name, contact, phone, email, address, categories, status, payment terms, notes). | needs backend work (no controller, no `Supplier` model) | FE-06, FIX-LOG "Catalog / back office" |
| `INVENTORY-SUPPLIERS-SA-02` | P1 | Migrate `purchaseOrder.supplierId` free strings (including `'auto-reorder'`) to supplier references. | needs backend work | `purchase-order.service.ts:51` |
| `INVENTORY-SUPPLIERS-SA-03` | P2 | Per-supplier PO history and totals. | needs backend work | — |
