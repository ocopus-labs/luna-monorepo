# Admin businesses

- **Route:** `/admin/businesses` · **File:** `frontend/src/routes/(protected)/admin/businesses/+page.svelte` (+ `+page.server.ts`)
- **Area:** Platform admin / tenants

## Purpose
List every business (tenant) on the platform: search, filter, sort and page through them, bulk suspend or activate, export to CSV, and drill into a business.

## Access
- **Who:** `super_admin` (admin layout guard). Backend `GET /admin/businesses`, `/export` and `POST /admin/businesses/bulk-action` are `@Roles([SUPER_ADMIN])`.
- **Redirects and guards:** inherited. An unhandled load error shows the error page.

## Inputs
- **Route params:** none.
- **Query params:**

  | Param | Meaning | Default |
  |---|---|---|
  | `page` | page number | 1 |
  | `limit` | page size | 20 |
  | `status` | `active \| suspended \| inactive` | — |
  | `type` | business type | — |
  | `search` | name/slug search | — |
  | `sortBy`, `sortOrder` | passed through; no UI sets them | — |
- **Parent layout data used:** none.

## Data loaded
| When | Call | Purpose | Notes |
|---|---|---|---|
| load (SSR), `depends('app:admin-businesses')` | `GET /admin/businesses?page&limit&status&type&search&sortBy&sortOrder` (`lib/api/admin.ts#getAdminBusinesses`) | `{data, total, page, limit, totalPages}` | `AdminBusiness`: `id, name, slug, type, logo, status, owner{name,email}, _count{orders, businessUsers}, createdAt`. |

## Client state
- `searchQuery`, `statusFilter`, `typeFilter`: seeded from the URL.
- `selectedIds: Set<string>`: page-local selection, cleared after a bulk action.
- `bulkDialogOpen`, `bulkAction` (`suspend | activate`).
- Derived:
  - `allSelected`: every row on the page is selected;
  - `activeFilters`: chips for search/status/type, each removable.
- Search is debounced 300 ms and skipped while it equals the URL value. Every filter change resets `page=1`.

## User actions
| Action | Preconditions | Call | On success | On failure |
|---|---|---|---|---|
| Search / status / type filter | — | `goto(?…&page=1)` | reload | error page |
| Remove filter chip / Clear all | — | `goto(...)` / `goto('/admin/businesses')` | reload | — |
| Page (prev, next, up to 5 numbered) | within bounds | `goto(?page=n)` | reload | — |
| Select row / select all on page | — | — | updates `selectedIds` | — |
| Bulk suspend / activate | ≥1 selected; confirm dialog | `POST /admin/businesses/bulk-action` `{ids, action: 'suspend'\|'activate'}` (`#bulkBusinessAction`) | toast "N suspended/activated"; warning toast if `failed > 0`; clear selection; `invalidate('app:admin-businesses')` | toast `userFriendlyError` |
| Export CSV | — | `fetch('/api/admin/businesses/export?status&type&search')` (`#exportAdminBusinesses`), then `downloadBlob('businesses-YYYY-MM-DD.csv')` | toast | toast "Failed to export businesses" |
| Open business | — | — | `/admin/businesses/:id` | — |

## UI states
- **Empty:** "no businesses" row, with a hint to adjust filters when any are active.
- **Bulk bar:** visible only while the selection is non-empty.
- **Bulk confirm:** destructive wording for suspend ("unable to operate until reactivated").
- **Per row:** status: active good, suspended bad, other warning. Type icon.
- **Pagination:** shown only when `totalPages > 1`.

## Realtime
None. Refresh after a bulk action goes through `invalidate` (SSR fetch, uncached).

## Validation rules
- Bulk: backend requires UUID v4 ids, at most 50 (`@ArrayMaxSize(50)`), and an action in `suspend|activate`. The UI never caps the selection, but a page holds at most `limit` rows (20 by default).
- Backend sets `status` to `suspended`/`active` per business, audit-logs it, and invalidates the access cache. Suspended tenants get 403 `BUSINESS_SUSPENDED` on business routes (see [errors.md](../../../../global/errors.md) error codes).

## Navigation
- **Reached from:** admin sidebar; quick link on `/admin`.
- **Links / goes to:** `/admin/businesses/:id`.

## Known issues and rebuild notes
- **FE-01:** export calls `/api/admin/businesses/export` (no `/v1`, frontend origin) and 404s. The backend route is `GET /api/v1/admin/businesses/export`. Build it from the API base ([09-frontend-contract.md](../../../../../../api-audit/09-frontend-contract.md)).
- **The type filter is hardcoded to 5 types** (restaurant, salon, gym, cafe, retail). The backend `BUSINESS_TYPES` has 10 (adds bar, food_truck, spa, clinic, other). Source it from the shared business-type list (see `check-business-types.mjs` in CLAUDE.md).
- The status filter has no `deleted` option, although the backend status set includes `deleted` (soft delete). Decide whether deleted tenants should be listable.
- No sort UI, although the API supports `sortBy`/`sortOrder`.
- Bulk results report only counts; failed ids aren't identified.

## Must fix in the rebuild

| ID | Priority | Problem today | Required behaviour | Source |
|---|---|---|---|---|
| `ADMIN-BUSINESSES-MF-01` | P1 | CSV export 404s. | Build from the API base. | FE-01 |
| `ADMIN-BUSINESSES-MF-02` | P1 | The type filter offers 5 of the 10 business types. | Shared business-type list. | Known issues |
| `ADMIN-BUSINESSES-MF-03` | P2 | No `deleted` filter; bulk failures report counts only. | Add the filter; list failed ids. | Known issues |

## Should add

| ID | Priority | Capability | Backend support | Source |
|---|---|---|---|---|
| `ADMIN-BUSINESSES-SA-01` | P2 | Sort UI (`sortBy`, `sortOrder`). | existing | Inputs |
