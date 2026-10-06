# Franchise overview

- **Route:** `/franchise/[franchiseSlug]` · **File:** `frontend/src/routes/(protected)/franchise/[franchiseSlug]/+page.svelte` (+ `[franchiseSlug]/+layout.server.ts`, `+layout.svelte`)
- **Area:** Franchise management

## Purpose
An at-a-glance view of the whole franchise: all-time revenue and orders, location and staff counts, and locations ranked by revenue (as a list and a map).

## Access
- **Who:** any active franchise member (`franchise_owner`, `manager` or `viewer`). The page has no role-specific UI.
- **Redirects and guards** (layout, shared by every `[franchiseSlug]` page; see [README](../README.md)):
  - No session: redirect to `/login`.
  - `GET /franchise/slug/:slug` 404: `error(404, 'Franchise not found')`.
  - 403 for a non-member: rethrown, so the user sees the generic error page.
  - The slug lookup refuses a franchise that isn't `active` with a plain 403 (no `FRANCHISE_INACTIVE` code), so a suspended or deleted franchise shows the generic error page. `FRANCHISE_INACTIVE` only reaches this page if the status changes after the layout loaded.

## Inputs
- **Route params:** `franchiseSlug`.
- **Query params:** none.
- **Parent layout data used:** `franchise` (id, slug, name, logo, status, `_count`) and `userRole`.

## Data loaded
| When | Call | Purpose | Notes |
|---|---|---|---|
| layout load (SSR) | `GET /franchise/slug/:slug` (`getFranchiseBySlug`) | The franchise and the caller's role | — |
| client `$effect` on `franchise.id` | `GET /franchise/:id/analytics` (`getFranchiseAnalytics`, no dates, so all time) | `totalRevenue` (per currency), `totalOrders`, `totalLocations`, `totalStaff`, and `locationBreakdown[{businessId, businessName, currency, revenue, orders}]` | Goes through the 30s client GET cache (see [api-client.md](../../../../global/api-client.md) for the API client). Revenue sums `pricing.total` over every non-deleted order, cancelled ones included. Only `active` locations count. |
| same, in parallel | `GET /franchise/:id/businesses` (`getFranchiseBusinesses`) | Location addresses, coordinates, `type` and `slug`, for the map and links | A failure is swallowed (no map, no links) |

## Client state
- `analytics`, `businesses`, `loading`, `loadError`.
- Derived:
  - `rankedLocations`: sorted by revenue descending, with each location's share of the summed revenue across **all** currencies, a chart accent, and the matched business.
  - `mapLocations`: only locations with `address.lat` and `address.lng`.
- Money formatting:
  - The network total uses `formatMoney` (per-currency buckets joined by " · ").
  - Each location is formatted in its own currency.

## User actions
| Action | Preconditions | Call | On success | On failure |
|---|---|---|---|---|
| Open a location's dashboard | The business record was matched | — | Go to `/{type}/{slug}/dashboard` | — |
| View all locations / team | — | — | Go to `…/locations` or `…/team` | — |

## UI states
- **Loading:** placeholders for the 4 KPIs and the list.
- **Error:** the analytics call failed (this includes `FRANCHISE_INACTIVE` and 403s): "Couldn't load franchise data". The KPIs render as zeros.
- **Empty:** no location breakdown: "No location data".
- **Partial:** the businesses call failed, so there's no map and the location rows have no links.
- The "Location performance" table only appears when there is at least one location.

## Realtime
None. The data refreshes only on navigation, subject to the 30s cache.

## Validation rules
None.

## Navigation
- **Reached from:** `/franchise`, the dashboard franchise cards, and the franchise section nav ("Overview").
- **Links / goes to:** the location dashboards, `…/locations`, `…/team`, and `/franchise` (the layout's "All franchises").

## Known issues and rebuild notes
- The revenue-share percentage divides by a total summed across currencies. The [analytics](analytics/page.md) page computes share per currency. Use the per-currency approach here too.
- Revenue includes cancelled and unpaid orders (backend `getAggregatedAnalytics`), so it's gross order value, not collected revenue. Align it with the business reports once the payments rework lands (FIX-LOG Phase 2, payments).
- `FRANCHISE_INACTIVE` should show a "franchise suspended/deleted" state, not a generic load error. For a suspended franchise, the founding owner should be offered reactivation (`PATCH /franchise/:id {status:'active'}`). No UI for that exists today, and because the slug lookup 403s, the entry point has to be on `/franchise` (its list includes suspended franchises with `ownerId`).
- The section nav shows owner-only areas (such as Settings) to managers and viewers. Those pages handle this themselves with read-only modes.

## Must fix in the rebuild

| ID | Priority | Problem today | Required behaviour | Source |
|---|---|---|---|---|
| `FRANCHISE-FRANCHISESLUG-MF-01` | P1 | A suspended or deleted franchise 403s at the slug lookup with no code, so the user sees a generic error. | Distinct *franchise suspended* or *deleted* state; needs the slug lookup to return status or `FRANCHISE_INACTIVE` (backend work). | `franchise.controller.ts#getBySlug` |
| `FRANCHISE-FRANCHISESLUG-MF-02` | P1 | Revenue share divides by a total summed across currencies. | Share within each currency. | Known issues |
| `FRANCHISE-FRANCHISESLUG-MF-03` | P1 | Revenue counts cancelled and unpaid orders. | Label it gross order value until the payments rework aligns the query. | `franchise.service.ts#getAggregatedAnalytics` |
| `FRANCHISE-FRANCHISESLUG-MF-04` | P2 | A failed businesses call silently drops the map and links; analytics go through the 30 s cache. | Partial-data state; no shared GET cache. | Data loaded |
| `FRANCHISE-FRANCHISESLUG-MF-05` | P2 | The section nav isn't role-filtered. | Hide or mark owner-only sections. | README |

## Should add

| ID | Priority | Capability | Backend support | Source |
|---|---|---|---|---|
| `FRANCHISE-FRANCHISESLUG-SA-01` | P1 | Suspended state with reactivation for the founding owner (`PATCH /franchise/:id {status: active}`). | PATCH exists; reaching this page while suspended needs backend work on the slug lookup. | FRANCHISE-SA-01 |
