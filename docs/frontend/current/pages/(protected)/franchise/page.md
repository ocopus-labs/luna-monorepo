# Franchises list

- **Route:** `/franchise` · **File:** `frontend/src/routes/(protected)/franchise/+page.svelte` (data from `franchise/+layout.server.ts`)
- **Area:** Franchise management

## Purpose
Lists every franchise the user is an active member of, and is the entry point for creating one.

## Access
- **Who:** any signed-in staff user. There is no role or plan check to view the page. The list only contains franchises where the user has an **active** `FranchiseUser` row.
- **Redirects and guards:** the `(protected)` layout and `franchise/+layout.server.ts` both redirect to `/login` (307) with no session. See [README](README.md) and [auth-and-session.md](../../../global/auth-and-session.md) for the session guard.

## Inputs
- **Route params:** none.
- **Query params:** none.
- **Parent layout data used:** `franchises`, `businesses` and `subscription` (the last two are only for the sidebar).

## Data loaded
| When | Call | Purpose | Notes |
|---|---|---|---|
| layout load (SSR) | `GET /franchise` (`lib/api/franchise.ts#getUserFranchises`) | The user's franchises, each with `_count.{businesses,staff}` and `userRole`. | Not paginated. Errors fall back to `[]`, which then reads as "no franchises". The backend does **not** filter on franchise status, so `suspended` and `deleted` franchises are returned too. |
| layout load (SSR) | `GET /business` (`getUserBusinesses`), `GET /subscription/me` (`getMySubscription`) | Sidebar only. | Errors fall back to empty or `null`. |

## Client state
- `search` (string), `statusFilter` (`all`/`active`/`suspended`), `sortBy` (`name`/`locations`/`staff`).
- Derived `visibleFranchises`:
  - Search is a case-insensitive substring match on name, slug and description.
  - The status filter is an exact match.
  - Sorting is by name, or by count descending with the name as a tiebreak.
- Derived `hasActiveFilters` (search or status filter set; sort doesn't count).
- No persistence.

## User actions
| Action | Preconditions | Call | On success | On failure |
|---|---|---|---|---|
| Create franchise | none | — | Go to `/franchise/setup` | — |
| Open franchise | none | — | Go to `/franchise/:slug` | — |
| Clear filters | filters active | — | Resets search and status (not sort) | — |

## UI states
- **Empty (no franchises):** a "No franchises yet" state with a create action that goes to `/franchise/setup`.
- **No results:** "No franchises match your filters", with a clear-filters action.
- **List:** shows a "{visible} of {total}" count. Each franchise shows its name, status, description, location count and staff count.
- No loading state, because the data comes from SSR. No error state: a load failure shows as empty.

## Realtime
None.

## Validation rules
None.

## Navigation
- **Reached from:** the user-dashboard sidebar (`/franchise`), the business switcher ("Franchises"), and the dashboard franchise cards (which link straight to `/franchise/:slug`).
- **Links / goes to:** `/franchise/setup`, `/franchise/:slug`.

## Known issues and rebuild notes
- Deleted franchises (`status: 'deleted'`) appear in the list but can't be filtered (the options are only active and suspended). Opening a deleted *or suspended* one fails: the layout's slug lookup 403s with "You do not have access to this franchise" and no code. The rebuild should hide deleted franchises (better: fix it in the backend) and label suspended ones.
- A load error is indistinguishable from "no franchises". Surface the error instead.
- The create CTA is shown even to users whose plan can't create franchises. The plan gate only fires on submit, in the wizard. Consider pre-checking the subscription's multi-location allowance (see [permissions-and-features.md](../../../global/permissions-and-features.md) for plan gating).
- `userRole` is available per franchise but not used. The rebuild could show the user's role here.

## Must fix in the rebuild

| ID | Priority | Problem today | Required behaviour | Source |
|---|---|---|---|---|
| `FRANCHISE-MF-01` | P1 | Suspended and deleted franchises are listed and open into a generic 403 page. | Hide deleted; label suspended; no dead links. | `franchise.service.ts#getUserFranchises`, `franchise.controller.ts#getBySlug` |
| `FRANCHISE-MF-02` | P1 | A load error reads as *no franchises*. | Error state with retry. | `franchise/+layout.server.ts` |
| `FRANCHISE-MF-03` | P2 | The create CTA shows on plans that can't create franchises. | Pre-check the plan. | Known issues |

## Should add

| ID | Priority | Capability | Backend support | Source |
|---|---|---|---|---|
| `FRANCHISE-SA-01` | P1 | Reactivate a suspended franchise from this list (founding owner only, `ownerId === user.id`): `PATCH /franchise/:id {status: active}`. The overview can't load while suspended, so this is the only entry point. | existing (`allowSuspended`); `FOUNDING_OWNER_REQUIRED` | `franchise.service.ts#update` |
| `FRANCHISE-SA-02` | P2 | Show the caller's role per franchise (`userRole`). | existing | Known issues |
