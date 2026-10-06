# Delivery — Active Deliveries

- **Route:** `/[business]/[slug]/delivery/active` · **File:** `frontend/src/routes/(protected)/[business]/[slug]/delivery/active/+page.svelte` (+ `+page.ts`)
- **Area:** Delivery management

## Purpose
Dispatchers use this board to see every non-terminal delivery, grouped into Pending, Assigned, Picked Up and In Transit. From here they assign a driver to a pending delivery and move deliveries along until they're delivered.

## Access
- **Who:** staff session with business membership.
- **UI gating:** the Assign and Advance buttons show only when `canModify(userRole)`, which means the role isn't `viewer` or `accountant` (`lib/utils/permissions.ts`).
- **Backend roles:** the controller carries `@RequireBusinessFeature('delivery')`.
  | Endpoint | Roles |
  |---|---|
  | `GET …/delivery/active`, `GET …/delivery/drivers`, `PATCH …/delivery/:id/status` | SUPER_ADMIN, FRANCHISE_OWNER, BUSINESS_OWNER, MANAGER, STAFF |
  | `POST …/delivery/assign` | SUPER_ADMIN, FRANCHISE_OWNER, BUSINESS_OWNER, MANAGER (**not STAFF**) |
- **Feature gate:** `/delivery` is **not** in `ROUTE_FEATURE_MAP`, so there's no redirect. With `delivery` disabled, the load gets 403 `FEATURE_DISABLED` and the page renders as empty. See [permissions-and-features](../../../../../../global/permissions-and-features.md).
- **Redirects and guards:** none specific to this page.

## Inputs
- **Route params:** `business`, `slug`.
- **Query params:** none.
- **Parent layout data used:** `businessId`, `userRole`.

## Data loaded
| When | Call | Purpose | Notes |
|---|---|---|---|
| load | `GET /business/:businessId/delivery/active` (`lib/api/delivery.ts#getActiveDeliveries`) | Deliveries whose status isn't `delivered`/`failed`, newest first, including `driver`, `order {id, orderNumber, status}` and `zone` | SvelteKit `fetch`, so no client cache. |
| load, in parallel | `GET /business/:businessId/delivery/drivers?status=available` (`delivery.ts#getDrivers`) | Driver picker | Errors are swallowed and the list becomes `[]`. |

If the deliveries call fails: both lists are empty and `error` is set but **not rendered**.

**`Delivery` model:**
- `id`, `orderId`, `driverId?`, `zoneId?`
- `status`: `pending | assigned | picked_up | in_transit | delivered | failed`
- `customerAddress`, `customerPhone`, `customerName?`, `deliveryFee`, `estimatedMinutes?`
- `trackingToken`, `notes?`
- Timestamps: `assignedAt`, `pickedUpAt`, `deliveredAt`, `createdAt`

## Client state
- `deliveries` and `availableDrivers`: local copies.
- `assignDialogOpen`, `assignTargetDelivery`, `selectedDriverId`, `isSubmitting`, `isRefreshing`.
- **Derived values:**
  - Columns `pending`, `assigned`, `picked_up`, `in_transit`, each with its items and a count.
  - Total active count.
  - Elapsed time since `createdAt` as `Nm` or `Hh Mm`. It doesn't tick.
- **Card shows:**
  - `#order.orderNumber`, or the first 8 characters of `orderId`
  - Driver name, or an unassigned marker
  - Customer name and address
- **Persistence:** none.

## User actions
| Action | Preconditions | Call | On success | On failure |
|---|---|---|---|---|
| Assign Driver | `canModify`, status `pending` | Opens the dialog. The picker lists `availableDrivers` as "name (vehicleType or N/A)". If there are none, it shows a no-drivers message. | — | — |
| Confirm assign | a driver is selected (the button is disabled otherwise) | `POST /business/:businessId/delivery/assign` `{orderId, driverId}` (`delivery.ts#assignDelivery`) | The card is replaced with `result.delivery`. Toast. Dialog closes. | Toast via `userFriendlyError`: 404 order or driver not found/inactive, 400 "Driver is currently busy", 403 for STAFF ([errors](../../../../../../global/errors.md)) |
| Mark Picked Up / In Transit / Delivered | `canModify`, status `assigned` / `picked_up` / `in_transit` | `PATCH /business/:businessId/delivery/:id/status` `{status: next}` (`delivery.ts#updateDeliveryStatus`) | `delivered` removes the card (toast "Delivery completed!"). Otherwise the card is replaced. The server frees the driver on a terminal status. | Toast. The server returns 400 on an invalid transition. |
| Refresh | — | `invalidate('app:deliveries')` | Toast "Refreshed" | Toast "Failed to refresh" |

**Server transitions:**
| From | To |
|---|---|
| `pending` | `assigned` |
| `assigned` | `picked_up`, `failed` |
| `picked_up` | `in_transit`, `failed` |
| `in_transit` | `delivered`, `failed` |

The UI never offers **`failed`**.

## UI states
- **Loading:** blocking load.
- **Empty:**
  - No deliveries at all: "No active deliveries — When deliveries are assigned, they will appear here in a pipeline view."
  - An empty column: "No deliveries".
- **Error / feature-disabled / forbidden:** shown as empty (see Known issues).
- **Read-only roles:** cards have no actions.
- **Offline:** none ([offline](../../../../../../global/offline.md)).

## Realtime
None. There's no socket and no polling. New deliveries, and changes made by drivers or other staff, appear only after a full navigation. Refresh doesn't work (see Known issues).

## Validation rules
| Rule | Where |
|---|---|
| A driver must be selected | Client |
| Driver must exist and be active; busy drivers are rejected; order must belong to the tenant | Server |

## Navigation
- **Reached from:** **no in-app link.** The sidebar, bottom nav and other pages don't reference `/delivery/*`. The URL has to be typed.
- **Links / goes to:** nothing. The order number isn't linked to `orders/<orderId>`.

## Known issues and rebuild notes
- **Refresh is a no-op.** The load never calls `depends('app:deliveries')`, so `invalidate('app:deliveries')` reruns nothing. Even if it did, the page keeps its own `$state` copies and doesn't resync from `data`. It still toasts "Refreshed".
- **Assigning creates a duplicate delivery.** `POST /delivery/assign` **creates a new `Delivery` row** in status `assigned`; it doesn't update the pending one. The UI swaps the pending card for the new row, which has a different id. After a reload, the original `pending` delivery is still there, so the order shows twice. Backend fix needed: assign should update the existing delivery. Until then, the rebuild must not assume the ids match.
- **The driver picker goes stale.** It isn't refreshed after an assignment, so the newly busy driver is still listed and picking them returns 400 "busy".
- **STAFF see Assign but get 403.** Gate the UI on MANAGER+ to match the backend.
- **No feature route guard for `/delivery`.** Add it to `ROUTE_FEATURE_MAP` (`delivery`) and render a proper feature-disabled state. Also handle `FEATURE_GRACE_READONLY` and `RATE_LIMITED`.
- **Orphan routes.** Add the delivery pages to the nav, gated on the `delivery` feature.
- **No realtime.** Add a socket event or an uncached poll; it must not go through the shared 30s GET cache (README "Rebuild requirements"; [api-client](../../../../../../global/api-client.md)).
- **Missing actions:** no "Mark failed", no way to view or share the tracking link (`trackingToken` → public `GET /delivery/track/:token`), and no link to the order.
- **Load errors are hidden** behind the empty state.
- **PII:** the customer address, phone and name are rendered here. Don't cache or persist them on the client.

## Must fix in the rebuild

| ID | Priority | Problem today | Required behaviour | Source |
|---|---|---|---|---|
| `DELIVERY-ACTIVE-MF-01` | P0 | `POST /delivery/assign` creates a new `Delivery` row instead of updating the pending one; after reload the order shows twice. | Backend: assign updates the existing delivery (queued in FIX-LOG). UI must not assume ids match until then. | `delivery.service.ts` assign (`prisma.delivery.create`); FIX-LOG "Found by the frontend docs" |
| `DELIVERY-ACTIVE-MF-02` | P1 | Refresh calls `invalidate('app:deliveries')`, which the load never registers, and the page keeps its own `$state` copies; it still toasts "Refreshed". | Real refetch; derive from load data. | `delivery/active/+page.svelte:84` |
| `DELIVERY-ACTIVE-MF-03` | P1 | Driver picker not refreshed after assignment; picking the now-busy driver returns 400. | Refetch available drivers after assign. | Known issues |
| `DELIVERY-ACTIVE-MF-04` | P1 | STAFF see Assign (`canModify`) but `POST /assign` is MANAGER+. | Gate Assign to MANAGER+. | routes.json |
| `DELIVERY-ACTIVE-MF-05` | P1 | `/delivery` not in `ROUTE_FEATURE_MAP`: disabled feature → 403 `FEATURE_DISABLED` rendered as empty; load errors hidden; pages orphaned from nav. | Route guard on `delivery`; feature-disabled and error states; nav entries. | Access |
| `DELIVERY-ACTIVE-MF-06` | P1 | No realtime. | Socket event or uncached poll. | README pollers |
| `DELIVERY-ACTIVE-MF-07` | P2 | Customer address, phone and name rendered. | Never cache or persist client-side. | client-storage.md |

## Should add

| ID | Priority | Capability | Backend support | Source |
|---|---|---|---|---|
| `DELIVERY-ACTIVE-SA-01` | P1 | Mark failed. | existing `PATCH …/delivery/:id/status` (`failed`) | Known issues |
| `DELIVERY-ACTIVE-SA-02` | P2 | View/share tracking link; link to the order. | existing `GET /delivery/track/:token` (anonymous) | Known issues |
| `DELIVERY-ACTIVE-SA-03` | P2 | Handle `FEATURE_GRACE_READONLY`, `RATE_LIMITED`. | existing guard codes | README Rebuild requirements |
