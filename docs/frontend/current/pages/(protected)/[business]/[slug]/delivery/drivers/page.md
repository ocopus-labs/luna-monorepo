# Delivery — Drivers

- **Route:** `/[business]/[slug]/delivery/drivers` · **File:** `frontend/src/routes/(protected)/[business]/[slug]/delivery/drivers/+page.svelte` (+ `+page.ts`)
- **Area:** Delivery management

## Purpose
Managers maintain the business's delivery-driver roster here: add drivers, edit their details, and activate or deactivate them. The page also shows each driver's current availability.

## Access
- **Who:** staff session with business membership.
- **UI gating:** Add, Edit and Activate/Deactivate show only when `canModify(userRole)`, i.e. the role isn't `viewer` or `accountant`.
- **Backend roles:** the controller carries `@RequireBusinessFeature('delivery')`.
  | Endpoint | Roles |
  |---|---|
  | `GET …/delivery/drivers` | SUPER_ADMIN, FRANCHISE_OWNER, BUSINESS_OWNER, MANAGER, STAFF |
  | `POST …/delivery/drivers`, `PATCH …/delivery/drivers/:id` | SUPER_ADMIN, FRANCHISE_OWNER, BUSINESS_OWNER, MANAGER (**not STAFF**) |
- **Feature gate:** `/delivery` isn't in `ROUTE_FEATURE_MAP`, so there's no redirect. A disabled feature produces 403 `FEATURE_DISABLED` on load, and the page shows the empty state. VIEWER also gets 403 on load. See [permissions-and-features](../../../../../../global/permissions-and-features.md).

## Inputs
- **Route params:** `business`, `slug`.
- **Query params:** none.
- **Parent layout data used:** `businessId`, `userRole`.

## Data loaded
| When | Call | Purpose | Notes |
|---|---|---|---|
| load | `GET /business/:businessId/delivery/drivers` (`lib/api/delivery.ts#getDrivers`, no status filter) | All drivers | SvelteKit `fetch`, so no client cache. On failure: `drivers: []`, and `error` is set but **not rendered**. |

**`DeliveryDriver` model:** `id`, `name`, `phone`, `vehicleType?`, `status` (`available | busy | offline`), `isActive`, `createdAt`.

## Client state
- `drivers`: local copy.
- `searchQuery`: name (case-insensitive) or phone substring.
- `statusFilter`: `all | available | busy | offline`.
- **Add form:** `name`, `phone`, `vehicleType` (default `motorcycle`).
- **Vehicle types:** `motorcycle, bicycle, car, van, scooter`. Unknown stored values are shown as-is; a missing value shows as "N/A".
- **Edit:** `editingDriver` (shallow copy). The dialog includes an `isActive` checkbox.
- **Stats** (derived): total, active (`isActive`), available, busy, offline.
- **Persistence:** none.

## User actions
| Action | Preconditions | Call | On success | On failure |
|---|---|---|---|---|
| Add Driver | `canModify`; name and phone non-empty (trimmed check) | `POST /business/:businessId/delivery/drivers` `{name, phone, vehicleType?}` (`delivery.ts#createDriver`) | Appended. Toast. Form reset. | Toast via `userFriendlyError` ([errors](../../../../../../global/errors.md)) |
| Edit → Save | `canModify` | `PATCH /business/:businessId/delivery/drivers/:id` `{name, phone, vehicleType, isActive}` (`delivery.ts#updateDriver`) | Row replaced. Dialog closes. | Toast |
| Activate / Deactivate | `canModify` | `PATCH …/drivers/:id` `{isActive: !isActive}` | Row replaced. Toast "Driver activated/deactivated". | Toast |
| Search / filter | — | none | — | — |
| Empty-state "Add Driver" | `canModify`, no drivers | — | Opens the Add dialog | — |

There's no delete action, and no backend delete route either. Availability (`status`) can't be edited here; the server sets it (busy when a driver is assigned, available on a terminal delivery). `UpdateDriverDto` would accept `status`, but the UI never sends it.

## UI states
- **Loading:** blocking load.
- **Empty:**
  - "No drivers yet" (with Add for modifiers) when there are none.
  - "No drivers found" when the filter matches nothing.
- **Error / forbidden / feature-disabled:** shown as empty.
- **Read-only roles:** no action buttons.
- **Offline:** none ([offline](../../../../../../global/offline.md)).

## Realtime
None. Driver status changes made by assignments on the Active page appear only after reloading.

## Validation rules
| Rule | Where |
|---|---|
| Name and phone required on add | Client and server (`@IsNotEmpty`) |
| Edit has no client checks | — |
| No phone format validation | Anywhere |

## Navigation
- **Reached from:** **no in-app link** (orphan route; see [Active Deliveries](../active/page.md)).
- **Links / goes to:** nothing.

## Known issues and rebuild notes
- **Role mismatch.** `canModify` lets STAFF see Add, Edit and Activate, but the backend allows only MANAGER+, so STAFF get 403s. Gate the UI on MANAGER+.
- **No feature guard** for `/delivery`, and load errors are hidden. Add a route guard and handle `FEATURE_DISABLED`, `FEATURE_GRACE_READONLY` and `RATE_LIMITED`.
- **No phone validation or normalisation.** Driver phones are staff-entered PII in plaintext. Validate the format (E.164).
- **Stale availability.** Consider realtime or a refetch on focus. Any poller must bypass the shared GET cache ([api-client](../../../../../../global/api-client.md)).
- **No delete or archive.** Deactivating is the only removal path.
- The edit dialog uses a raw checkbox for `isActive` (convention debt, not behaviour).

## Must fix in the rebuild

| ID | Priority | Problem today | Required behaviour | Source |
|---|---|---|---|---|
| `DELIVERY-DRIVERS-MF-01` | P1 | `canModify` shows Add/Edit/Activate to STAFF; backend is MANAGER+. | Gate to MANAGER+. | routes.json |
| `DELIVERY-DRIVERS-MF-02` | P1 | No feature route guard; VIEWER and disabled-feature 403s look empty; load errors hidden. | Route guard; forbidden/disabled/error states. | Access |
| `DELIVERY-DRIVERS-MF-03` | P2 | No phone validation; staff-entered PII in plaintext. | Validate E.164. | Known issues |
| `DELIVERY-DRIVERS-MF-04` | P2 | Stale availability. | Realtime or uncached refetch on focus. | api-client.md |

## Should add

| ID | Priority | Capability | Backend support | Source |
|---|---|---|---|---|
| `DELIVERY-DRIVERS-SA-01` | P2 | Delete/archive a driver. | needs backend work (no delete route) | routes.json |
