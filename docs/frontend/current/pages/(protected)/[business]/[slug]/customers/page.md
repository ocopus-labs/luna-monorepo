# Customers

- **Route:** `/[business]/[slug]/customers` · **File:** `frontend/src/routes/(protected)/[business]/[slug]/customers/+page.svelte` (+ `+page.ts`)
- **Area:** Tenant app / customers (per-restaurant `Customer` CRM)

## Purpose
Search, page through, create, edit, delete and export the business's customer records, with headline stats, lifetime-value insights and (if loyalty is on) points/tier per row.

## Access
- **Who:** staff session. Backend `CustomerController` is class-gated to `CUSTOMER_PII_ROLES` = SUPER_ADMIN, FRANCHISE_OWNER, RESTAURANT_OWNER, MANAGER, STAFF. Overrides: `GET …/customers/stats` also allows VIEWER and ACCOUNTANT; `GET …/export` and `DELETE …/:customerId` are MANAGER+.
- **UI gating:** sidebar entry is shown only to `owner`, `restaurant_owner`, `manager`, `staff` (`lib/constants/sidebar-data.ts`). The page itself checks no role: STAFF see Export and Delete buttons that will 403. No route-level feature gate (`/customers` is not in `ROUTE_FEATURE_MAP`); see [global/](../../../../../global/) for the business layout gate.
- **Loyalty columns** need feature `loyalty` (`@RequireBusinessFeature('loyalty')`) and MANAGER+ (`/loyalty/settings`, `/loyalty/leaderboard`). For STAFF or when loyalty is disabled the calls fail silently and the columns are hidden.
- **Redirects and guards:** none on this page. A 403 on any load call is swallowed (`Promise.allSettled`) and renders as empty data.

## Inputs
- **Route params:** `business`, `slug`.
- **Query params:**

| Name | Meaning | Default |
|---|---|---|
| `search` | Search term | `''` |
| `status` | `active` / `inactive` | `''` (all) |
| `limit` | Page size, clamped 1–100 | `25` |
| `offset` | Row offset, min 0 | `0` |

- **Parent layout data used:** `businessId`, `business.settings.tax.enabled` (shows Tax ID field).

## Data loaded
All in `+page.ts` (`depends('app:customers')`), in parallel with `Promise.allSettled`; each failure falls back to an empty value. The load passes SvelteKit `fetch`, so the 30s client GET cache is **not** used here (see [global/](../../../../../global/) API client).

| When | Call | Purpose | Notes |
|---|---|---|---|
| load | `GET /business/:businessId/customers?search&status&limit&offset` (`lib/api/customer.ts#getCustomers`) | Page of customers | Returns `{customers, total}`. `tags` filter supported by API but not exposed. |
| load | `GET /business/:businessId/customers/stats` (`#getCustomerStats`) | total / active / inactive / newThisMonth | |
| load | `GET /business/:businessId/customers/insights` (`#getCustomerInsights`) | avg/max CLV, 90-day retention rate, repeat customers, top 10 by spend | Server `@HttpCacheTTL(60)`: stale for up to 60s after edits. |
| load | `GET /business/:businessId/loyalty/settings` (`lib/api/loyalty.ts#getLoyaltySettings`) | `enabled` flag for loyalty columns | MANAGER+, feature `loyalty`. |
| load | `GET /business/:businessId/loyalty/leaderboard` (`#getLoyaltyLeaderboard`) | Points and tier per customer | MANAGER+. No `limit` sent, so the server default (20) applies. |

## Client state
- `customers` (mirrors `data.customers` via `$effect`), `searchQuery`, `statusFilter` (`'all'|'active'|'inactive'`).
- Dialog state: `showAddDialog`, `editingCustomer: Customer|null` (null = create mode), `isSubmitting`, `deleteDialogOpen`, `deleteTargetId`.
- Form fields: name, phone, email, taxId, notes, tags (comma string), status, address street/city/state/postalCode.
- Derived: `loyaltyEnabled`, `loyaltyMap` (leaderboard keyed by `customerId`), `totalPages`, `currentPage`, `taxEnabled`.
- Persistence: none. Shared stores: none.

## User actions
| Action | Preconditions | Call | On success | On failure |
|---|---|---|---|---|
| Search (400 ms debounce) | — | URL `search` set, `offset=0`, `goto(replaceState)` then `invalidate('app:customers')` → reload | List replaced | Load error swallowed → empty list |
| Filter status | — | URL `status` set (removed for `all`), `offset=0`, reload | | |
| Previous / Next page | `totalPages > 1` | URL `offset` changed, reload | | |
| Add customer | Name and phone non-empty | `POST /business/:businessId/customers` (`#createCustomer`) body `{name, phone, email?, address?, notes?, tags[], taxId?}` | Toast, dialog closes, form reset, reload | Toast with `userFriendlyError` (e.g. 409 "A customer with this phone number already exists") |
| Edit customer (row) | Same | `PATCH /business/:businessId/customers/:customerId` (`#updateCustomer`) body as above plus `status` | Toast, close, reload | Toast (409 on duplicate phone) |
| Delete customer (row, confirm) | Confirm dialog | `DELETE /business/:businessId/customers/:customerId` (`#deleteCustomer`) | Toast, reload | Toast. 400 "Cannot delete customer with N order(s). Set status to inactive instead."; 403 for STAFF |
| Export CSV | — | `GET /api/business/:businessId/customers/export?status&search` via raw `fetch` (`#exportCustomers`) | Downloads `customers-YYYY-MM-DD.csv` | Toast "Export failed". **Always fails today (FE-02).** |
| View customer (row or top-10 row) | — | — | `goto(/[business]/[slug]/customers/:id)` | — |

## UI states
- **Loading:** none of its own; SvelteKit load blocks navigation.
- **Empty:** "No customers yet" with no search/filter; "No customers found" when a search or filter is active.
- **Error:** a load error sets `data.error`, but the page never renders it. It shows as an empty list.
- **Forbidden:** for STAFF, export and delete are shown and return 403 (toast). VIEWER/ACCOUNTANT reaching it by URL get an empty list (only stats would load).
- **Insights panel:** shown only if insights loaded. Top-customers table only if it has entries.
- **Loyalty columns:** only when `loyaltySettings.enabled`. Customers outside the top-20 leaderboard show `-`.
- **Pagination:** shown only when `totalPages > 1`.

## Realtime
None. Refresh happens only after a mutation (`invalidate('app:customers')`) or a URL change.

## Validation rules
| Field | Client | Server (`CreateCustomerDto`/`UpdateCustomerDto`) |
|---|---|---|
| name | required (trimmed) | string, not empty, ≤255 |
| phone | required (trimmed) | string, not empty, ≤20; unique per business (blind index) → 409 |
| email | optional | `IsEmail`, ≤255 |
| address | sent only if any part filled | object; street ≤255, city/state ≤100, postalCode ≤20 |
| notes | optional | ≤2000 |
| tags | split on commas, trimmed, empties dropped | string[] |
| taxId | field shown only when tax is enabled | ≤50 |
| status | edit only | `active` or `inactive` |

**Search semantics (PII):** phone and email are AES-256-GCM encrypted with a blind index. When encryption is on, search is a substring match on **name only** plus an **exact** match (lowercased, trimmed) on phone or email via the blind index. A partial phone or email returns nothing. The placeholder ("Search by name, phone, email...") implies substring search for all three. Without encryption (dev), all three are substring matches.

## Navigation
- **Reached from:** sidebar "Customers" → "All Customers", bottom nav.
- **Links / goes to:** `customers/[customerId]`. There are no links to `customers/segments` or `customers/campaigns`, which are reachable only by URL.

## Known issues and rebuild notes
- **FE-02** ([09-frontend-contract.md](../../../../../../../api-audit/09-frontend-contract.md)): export uses a relative `/api/business/…` URL (no `/v1`, not built from `PUBLIC_API_BASE`), so it 404s everywhere. Build it from the API base. Export is MANAGER+, so hide it for STAFF.
- Hide Delete for STAFF (backend is MANAGER+). On 400 "has orders", offer "set inactive" instead.
- Insights currency is hardcoded to `USD`. Use the business currency (see [global/](../../../../../global/) formatting).
- Load errors are swallowed into empty data, so "No customers yet" can actually mean a 403 or 500. Surface an error state.
- The loyalty Points/Tier columns join the top-20 leaderboard client-side, so they are wrong for most rows. Return loyalty data with the customer list instead.
- The search hint must say phone/email need an exact full value (blind-index search). Normalise phone input the same way the server does before searching.
- Insights are server-cached for 60s and never invalidated, so new customers and spend lag behind.
- Staff can see but not use loyalty features. The page shows no "loyalty disabled" state.
- No consent or DSR (export/erase) actions for a customer exist in the UI. See [global/](../../../../../global/) and `docs/DATA-COMPLIANCE-AUDIT.md`.
- **CAT-39:** deleting a customer who has campaign recipients hits an FK and 500s (not the friendly 400).
- **CAT-10:** the blind index is not normalised, so exact phone search also misses formatting variants (`+91 98…` vs `98…`).
- `lib/api/customer.ts#getCustomerById` (`GET …/customers/:customerId`) is unused; the detail page uses `#getCustomerWithOrders`.
- Edit status uses a raw `<select>`, and labels are raw `<label>` (UI-convention debt; not functional).

## Must fix in the rebuild

| ID | Priority | Problem today | Required behaviour | Source |
|---|---|---|---|---|
| `CUSTOMERS-MF-01` | P0 | Export uses relative `/api/business/…` (no `/v1`, not the API base), so it always 404s. | Build the export URL from the API base; download through an authenticated request. | `lib/api/customer.ts:183`, FE-02 |
| `CUSTOMERS-MF-02` | P1 | Load failures (403, 500, `FEATURE_DISABLED`) are swallowed into "No customers yet". | Distinct error, forbidden and empty states. | `+page.ts` `Promise.allSettled` |
| `CUSTOMERS-MF-03` | P1 | STAFF see Export and Delete, which are MANAGER+ and 403. | Hide Export and Delete below MANAGER. | `customer.controller.ts:141,231` |
| `CUSTOMERS-MF-04` | P1 | Points/Tier are joined client-side from the top-20 leaderboard, so most rows show `-` or are wrong. | Loyalty fields come with the list (server join) or from a per-page batch read. | `+page.ts` `getLoyaltyLeaderboard` |
| `CUSTOMERS-MF-05` | P1 | Search hint implies substring search on phone/email; the blind index needs an exact, normalised value, and the server doesn't normalise (CAT-10). | Say "exact phone or email"; normalise phone the same way as the server once CAT-10 is fixed. | CAT-10 |
| `CUSTOMERS-MF-06` | P1 | Deleting a customer with orders returns 400; with campaign recipients it is an FK 500. | On "has orders", offer Set inactive; never show a raw 500. | CAT-39 |
| `CUSTOMERS-MF-07` | P2 | Insights currency hardcoded `USD`; insights stale for 60s after edits. | Business currency; refetch after mutations. | `@HttpCacheTTL(60)` |

## Should add

| ID | Priority | Capability | Backend support | Source |
|---|---|---|---|---|
| `CUSTOMERS-SA-01` | P1 | Per-customer marketing consent (view, record, withdraw) and DSR export/erase for the encrypted `Customer` record. | needs backend work (no consent field on `Customer`; DSR exists only for `EndCustomer`) | CAT-11, CUS-21, `docs/DATA-COMPLIANCE-AUDIT.md` |
| `CUSTOMERS-SA-02` | P1 | Explicit "loyalty disabled" state (`FEATURE_DISABLED`) instead of silently hiding loyalty columns. | existing (403 code) | README error codes |
| `CUSTOMERS-SA-03` | P2 | Tag filter on the list. | existing endpoint (`tags` query on `GET …/customers`) | `getCustomers` |
| `CUSTOMERS-SA-04` | P2 | Nav links to Segments and Campaigns for MANAGER+. | existing endpoints | Navigation |
