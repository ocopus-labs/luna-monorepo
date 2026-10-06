# (protected)/franchise

Franchise management: a franchise groups several businesses ("locations") under one brand, with franchise-level members (`franchise_owner`, `manager`, `viewer`). 9 pages.

| Route | Doc | One line |
|---|---|---|
| `/franchise` | [page.md](page.md) | List the franchises the user belongs to; search, filter and sort. |
| `/franchise/create` | [create/page.md](create/page.md) | Single-form franchise creation. Orphaned: nothing links here (the app uses `/franchise/setup`). |
| `/franchise/setup` | [setup/page.md](setup/page.md) | Three-step wizard: brand, then first location, then menu template. |
| `/franchise/[franchiseSlug]` | [page.md](%5BfranchiseSlug%5D/page.md) | Overview: all-time network KPIs, a ranked list of locations, and a map. |
| `/franchise/[franchiseSlug]/analytics` | [page.md](%5BfranchiseSlug%5D/analytics/page.md) | Revenue and orders by location for a chosen period. |
| `/franchise/[franchiseSlug]/audit-trail` | [page.md](%5BfranchiseSlug%5D/audit-trail/page.md) | Paginated audit log across all locations. |
| `/franchise/[franchiseSlug]/locations` | [page.md](%5BfranchiseSlug%5D/locations/page.md) | List locations; add, transfer in, remove; push the menu template. |
| `/franchise/[franchiseSlug]/settings` | [page.md](%5BfranchiseSlug%5D/settings/page.md) | Edit name, description and logo; push settings to locations. |
| `/franchise/[franchiseSlug]/team` | [page.md](%5BfranchiseSlug%5D/team/page.md) | Franchise members: invite, change role, remove. |

## Shared layouts

| File | Behaviour |
|---|---|
| `franchise/+layout.server.ts` | Redirects to `/login` (307) if there is no session. Loads `GET /franchise`, `GET /business` and `GET /subscription/me` in parallel for the user-dashboard sidebar. Each call falls back to empty or `null` on error. |
| `franchise/+layout.svelte` | User-dashboard shell, with the impersonation banner, announcement banner and mobile top bar (see [app-shell.md](../../../global/app-shell.md)). |
| `[franchiseSlug]/+layout.server.ts` | Calls `GET /franchise/slug/:slug`, which returns `{franchise, userRole}`. A 404 becomes SvelteKit `error(404, 'Franchise not found')`. **A 403 is rethrown, so the user sees the generic error page.** The lookup also refuses any franchise that isn't `active`: `getUserRole` returns `null` for a suspended or deleted franchise, so the controller answers 403 "You do not have access to this franchise" with **no `FRANCHISE_INACTIVE` code** (`franchise.controller.ts#getBySlug`). A suspended franchise can't be opened at all, not even by its founding owner. |
| `[franchiseSlug]/+layout.svelte` | Persistent franchise header: name, status, `_count.businesses` locations, `_count.staff` staff, and a role label. Also an "All franchises" link and section nav (Overview, Locations, Team, Analytics, Audit Trail, Settings). The nav is **not** role-filtered. |

## Backend role model (verified in `backend/src/modules/franchise/franchise.service.ts`)

| Rule | Detail |
|---|---|
| Read endpoints (businesses, staff, analytics, audit-trail) | Any active member: `franchise_owner`, `manager` or `viewer`. |
| Every mutation | `franchise_owner` only. **Franchise `manager` is read-only, the same as `viewer`.** |
| Franchise status gate | Every read and mutation returns 403 `FRANCHISE_INACTIVE` unless the franchise is `active`. The one exception is `PATCH /franchise/:id`, which also works while `suspended` so an owner can reactivate. |
| Founding owner (`Franchise.ownerId`) | Only the founding owner may change status, delete the franchise, or demote, deactivate or remove a co-owner (403 `FOUNDING_OWNER_REQUIRED` otherwise). The founding owner can never be demoted or removed (403 `FOUNDING_OWNER_PROTECTED`). Ownership transfer is support-only. |
| Last owner | Demoting, deactivating or removing the last active owner returns 403 `LAST_FRANCHISE_OWNER`. |
| Create franchise | Plan gate `checkMultiLocationAccess`. Returns 403 with an upgrade message on single-location plans. |
| Location access | Through the franchise fallback, `franchise_owner` becomes `FRANCHISE_OWNER` at every location; franchise `manager` and `viewer` both become business `VIEWER` (`mapFranchiseRoleToBusinessRole`, `lib/common/utils/business-membership.util.ts`). Only an `active` franchise grants this, and a suspended direct `BusinessUser` row blocks viewer fallback (not owner fallback). |
| Unused endpoints | `GET /franchise/:id/analytics/compare` (returns `{comparison: <the /analytics payload>}`; `getLocationComparison` just calls `getAggregatedAnalytics`), `PATCH /franchise/:id/settings`, `DELETE /franchise/:id`, `GET /franchise/:id`. Their client functions `getFranchiseById`, `deleteFranchise` and `updateFranchiseSettings` have no callers. |

`docs/api-audit/routes.json` (2026-10-05) lists all the franchise routes used here correctly.
