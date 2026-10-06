# My businesses

- **Route:** `/dashboard/businesses` · **File:** `frontend/src/routes/(protected)/dashboard/businesses/+page.svelte` (+ `+page.ts`)
- **Area:** `(protected)/dashboard`

## Purpose
Lists every business the user belongs to, with today's operational overlay (open/closed, revenue, orders, staff, alerts). From here the user can search, filter, sort, jump into a business, or delete one.

## Access
- **Who:** any signed-in user. It lists the user's own memberships.
- **Redirects and guards:** inherited (login redirect).
- **Delete permissions:** the delete action is offered for **every** business whatever the user's role. The backend `DELETE /business/:id` allows only `RESTAURANT_OWNER`, `FRANCHISE_OWNER` and `SUPER_ADMIN`. `GET /business` returns plain restaurant rows with no per-business role, so the UI has nothing to gate on.

## Inputs
- **Route params:** none.
- **Query params:** none. Filters live in local state only.
- **Parent layout data used:** `businesses` (from `GET /business`).

## Data loaded
| When | Call | Purpose | Notes |
|---|---|---|---|
| parent | `GET /business` | The business records (name, slug, type, logo, address, created date) | `depends('app:user-businesses')` |
| page load (universal) | `GET /account/businesses/summary` (`account-dashboard.ts#getBusinessSummaries`) | Per-business overlay | `depends('app:business-summaries')`. On failure, `summaries: []` and the grid degrades to plain records. |

The overlay (`BusinessSummary`) has these fields:
- `isOpenNow`, based on `settings.businessHours` in the business's own timezone
- `todayRevenue`, `todayOrders` and `revenueChange`, which compares against the same elapsed slice of yesterday
- `sparkline`: 7 days of revenue
- `staffCount` and `activeStaffNow`
- `pendingOrders`
- `alerts[]`, each `{kind: stock|payment|sync|subscription, message, severity}`
- `lastActivityMinutesAgo`
- `currency`, which is per business and never mixed

## Client state
- `search`: matched against name, slug, type, city and country.
- `typeFilter`: `all` or a type. Only types the account actually has are offered.
- `statusFilter`: one of the following.
  - `all`
  - `open`: `isOpenNow`
  - `closed`: not `isOpenNow`
  - `attention`: has alerts
- `sortBy`: one of the following.
  - `revenue`: today's revenue (the default)
  - `name`: A–Z
  - `newest`
  - `type`
- `hasActiveFilters` controls whether the "Clear filters" action is shown.
- `visibleBusinesses`: the filtered and sorted list.
- `summaries`: a `Map` keyed by business id.
- Delete dialog: `businessToDelete`, `deleteDialogOpen`, `isDeleting`.

## User actions
| Action | Preconditions | Call | On success | On failure |
|---|---|---|---|---|
| Open business | — | — | `/{type}/{slug}/dashboard` | — |
| Team | — | — | `/{type}/{slug}/team` | — |
| Settings | — | — | `/{type}/{slug}/settings` | — |
| Add business | — | — | `/business/setup` | — |
| Delete | Confirm dialog | `DELETE /business/:id` (`business.ts#deleteBusiness`) | Toast, then `invalidate('app:user-businesses')` | Toast with the server message. Non-owners get 403. |
| Clear search / filters | — | — | Resets state | — |

## UI states
- **No businesses:** an empty state with a create action.
- **Filters match nothing:** a "no matches" state with a clear-filters action.
- **Summary missing:** the card shows the record only, with no stats.
- **Alerts:** listed per card, by severity.
- **Last activity:** shown as relative time.
- **Deleting:** the dialog actions are disabled while the delete runs.

## Realtime
None. The data is fresh on each navigation.

## Validation rules
None.

## Navigation
- **Reached from:**
  - the sidebar
  - the dashboard's "View all" link
  - the billing "Manage modules" link
- **Links / goes to:** the business routes listed under User actions, and `/business/setup`.

## Known issues and rebuild notes
- **Gate delete by role.** Show it only when the user's role on that business is owner (or franchise owner/admin). Today non-owners see it and get a 403.
- **The delete copy is wrong.** It says "cannot be undone… permanently removed". The backend soft-deletes (`status='deleted'`), and members then get `BUSINESS_DELETED` (403) from the guard. Align the copy, and handle `BUSINESS_DELETED` / `BUSINESS_SUSPENDED` when opening a business (see the README's error-code list).
- **Type labels** are derived by capitalising the raw slug (e.g. "Food_truck"). Use `BUSINESS_TYPE_CONFIG[type].label`.
- **Stale cache after delete.** The client keeps a 30s GET cache. `GET /business` is re-fetched by SSR `fetch` on invalidate, so this is OK, but any client-side re-read within 30s can be stale (see [api-client.md](../../../../global/api-client.md)).
- **The list includes businesses the user can't open.** `GET /business` filters only `deleted`. Suspended businesses, and locations of a suspended franchise (the franchise query doesn't check franchise status), are returned and then refused on open. Show their status.

## Must fix in the rebuild

| ID | Priority | Problem today | Required behaviour | Source |
|---|---|---|---|---|
| `DASHBOARD-BUSINESSES-MF-01` | P1 | Delete is offered on every business; non-owners get 403. | Show delete only to owners; needs the caller's role per business in `GET /business` (backend) or from the context endpoint. | `businesses/+page.svelte:213`, `business.controller.ts:232` |
| `DASHBOARD-BUSINESSES-MF-02` | P1 | The delete copy says *permanent*; the backend soft-deletes (`status=deleted`). | Accurate copy; handle `BUSINESS_DELETED` afterwards. | `business.service.ts#delete` |
| `DASHBOARD-BUSINESSES-MF-03` | P1 | Suspended businesses and suspended-franchise locations are listed and refused on open. | Show status; handle `BUSINESS_SUSPENDED` and franchise refusal with a clear state. | `business.service.ts#getUserBusinesses` |
| `DASHBOARD-BUSINESSES-MF-04` | P2 | Type labels capitalise the raw slug (*Food_truck*). | Labels from the shared business-type config. | Known issues |
| `DASHBOARD-BUSINESSES-MF-05` | P2 | A failed summaries call silently drops all stats. | Mark the overlay as unavailable. | Data loaded |

## Should add

| ID | Priority | Capability | Backend support | Source |
|---|---|---|---|---|
| `DASHBOARD-BUSINESSES-SA-01` | P2 | Filter and badge by franchise membership (`franchiseId` is in the record). | existing | — |
