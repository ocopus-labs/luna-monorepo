# Delivery tracking

- **Route:** `/delivery/track/:token` · **File:** `frontend/src/routes/(public)/delivery/track/[token]/+page.svelte` + `+page.ts`
- **Area:** (public) / customer delivery tracking

## Purpose
An end customer follows a delivery's progress and can see and call the assigned driver.

## Access
- **Who:** anonymous, holding the delivery tracking token. The backend route is `@AllowAnonymous`, throttled to 5/2s and 60/min.
- **Redirects and guards:** **broken today**. `/delivery` isn't on the hook's public allowlist, so anonymous visitors are redirected to `/login?returnTo=…`.

## Inputs
- **Route params:** `token`, the delivery tracking token (not the order tracking token).

## Data loaded
| When | Call | Purpose | Notes |
|---|---|---|---|
| universal load | `GET /delivery/track/:token` (`lib/api/delivery.ts#trackDelivery`) | `{delivery}`: `status`, `customerAddress`, `customerName`, `deliveryFee`, `estimatedMinutes`, `driver{name, phone, vehicleType}`, `assignedAt`, `pickedUpAt`, `deliveredAt`, `createdAt` | Uses the load `fetch`, so it bypasses the client cache. An error doesn't throw: it returns `{delivery:null, error}`. |
| Refresh click | same | Re-read | Goes through the shared client, so it is **served from the 30s GET cache** (FE §4). |

## Client state
- `delivery`, `error`, `isRefreshing`.
- Derived `currentStepIndex` over `pending → assigned → picked_up → in_transit → delivered`, and `isFailed` (`status==='failed'`).
- Per-step timestamps: `createdAt`, `assignedAt`, `pickedUpAt`, `deliveredAt`. `in_transit` has none.
- ETA = `createdAt + estimatedMinutes` (shown when the delivery isn't failed or delivered).

## User actions
| Action | Preconditions | Call | On success | On failure |
|---|---|---|---|---|
| Refresh | — | `GET /delivery/track/:token` | State is replaced | Error text |
| Call driver | `driver.phone` | `tel:` link | — | — |

## UI states
- Not found or error (no delivery).
- Failed, delivered, or in progress, with a step timeline.
- A driver card appears once a driver is assigned. A delivery-address card appears when present.

## Realtime
None. There is no polling or socket; the page refreshes only by button.

## Validation rules
None.

## Navigation
- **Reached from:** a link the customer would receive. **The backend never sends it**: the tracking token is only logged (CUS-16, queued).
- **Links / goes to:** `tel:` only.

## Known issues and rebuild notes
- **Make the route anonymous.** See the [(public) README](../../../README.md).
- Add auto-refresh through an **uncached** client (FE §4). Stop polling at `delivered` or `failed`.
- Backend gaps that limit this page:
  - CUS-16 (queued): the delivery is created with an empty customer name and phone and fee 0. Its status doesn't advance the order, and the token isn't sent to the customer.
  - The token never expires.
  - The response exposes the driver's phone (by design) and the customer address. Treat the token as a secret.
- `failed` is terminal, and the page has no "contact the restaurant" path for it.

## Must fix in the rebuild

| ID | Priority | Problem today | Required behaviour | Source |
|---|---|---|---|---|
| `DELIVERY-TRACK-TOKEN-MF-01` | P0 | Anonymous customers bounce to `/login`, so the tracker is unusable | Must be on the anonymous allowlist; no staff-session lookup | `hooks.server.ts:61-67` |
| `DELIVERY-TRACK-TOKEN-MF-02` | P1 | Refresh goes through the 30 s GET cache; there is no auto-refresh | Uncached polling via `trackDelivery` that stops at `delivered`/`failed` | `lib/api/delivery.ts#trackDelivery` |
| `DELIVERY-TRACK-TOKEN-MF-03` | P1 | Delivery rows have empty name/phone and fee 0, and the token is never sent to the customer | Show only fields that are present; depend on the backend fix | CUS-16 (queued) |
| `DELIVERY-TRACK-TOKEN-MF-04` | P2 | `failed` has no "contact the restaurant" path | Show business contact on failure | this page |

## Should add

| ID | Priority | Capability | Backend support | Source |
|---|---|---|---|---|
| `DELIVERY-TRACK-TOKEN-SA-01` | P1 | Link from the order tracker to the delivery tracker for delivery orders | needs backend work (order tracking response has no delivery token) | CUS-16 |
