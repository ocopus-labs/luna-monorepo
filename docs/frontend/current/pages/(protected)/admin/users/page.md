# Admin: users

- **Route:** `/admin/users` · **File:** `frontend/src/routes/(protected)/admin/users/+page.svelte` (+ `+page.server.ts`)
- **Area:** Platform admin / identity

## Purpose
Search and filter every platform user, bulk ban/unban, export CSV, open a user, or impersonate one.

## Access
- **Who:** global `super_admin` (admin layout guard; others → `/dashboard`). Backend `@Roles([SUPER_ADMIN])`.

## Inputs
- **Query params:** `page` (1), `limit` (20), `search`, `banned` (`'true'`/`'false'`), `role` (any of `super_admin`, `franchise_owner`, `restaurant_owner`, `manager`, `staff`, `viewer`, `accountant`), `sortBy`, `sortOrder` (`asc`/`desc`). Sorting is supported by the loader but has no UI control.

## Data loaded
| When | Call | Purpose | Notes |
|---|---|---|---|
| load (SSR) | `GET /admin/users?page&limit&banned&search&role&sortBy&sortOrder` (`lib/api/admin.ts#getAdminUsers`) | `{data[], total, page, totalPages}` | `depends('app:admin-users')`. |

## Client state
- `searchQuery`, `statusFilter` (banned), `roleFilter`, seeded from URL.
- Search is debounced 300 ms (`$effect`), skipped while it equals the URL value.
- Bulk: `selectedIds: Set`, derived `allSelected` / `someSelected` (current page).
- Impersonation dialog: `impersonateTargetId/Name`, `impersonating` (double-submit guard).

## User actions
| Action | Preconditions | Call | On success | On failure |
|---|---|---|---|---|
| Search / filter status / filter role | — | `goto(?…&page=1)` | reload | — |
| Remove a filter chip / clear all | — | `goto` without that param / `goto('/admin/users')` | | |
| Paginate | `totalPages > 1` | `goto(?page=n)` | | |
| Export CSV | — | raw `fetch('/api/admin/users/export?banned&search&role')` (`#exportAdminUsers`) → `users-YYYY-MM-DD.csv` | Download | Toast — **always fails, FE-01** |
| Bulk ban / unban | ≥ 1 selected; confirm | `POST /admin/users/bulk-action {ids, action:'ban'|'unban'}` (`#bulkUserAction`) | Toasts for `processed` / `failed`; clear; `invalidate` | Toast |
| Impersonate | target `role !== 'super_admin'`; confirm | `POST /admin/users/:id/impersonate` (`#impersonateUser`) | Toast; **hard redirect** `window.location.href = '/dashboard'` (to pick up the swapped cookies) | Toast; re-enable |
| View user | — | link `/admin/users/:id` | | |

## UI states
- **Empty:** no matches → empty row.
- Row shows role (super-admin marked), email-verified, banned status.
- Impersonate control hidden for super admins.

## Realtime
None; `invalidate('app:admin-users')` after bulk actions.

## Validation rules
- Server: bulk `ids` max 50 per call (`BulkUserActionDto`); super admins and self cannot be banned (counted as `failed`). Bulk ban also revokes the user's sessions.

## Impersonation flow (start and stop)
| Step | Behaviour |
|---|---|
| Start | `POST /admin/users/:id/impersonate`. Backend refuses super-admin targets and an already-active impersonation; stores the admin's session token in an **httpOnly** `admin_session_token` cookie (1 h) and replaces the Better Auth session cookie with the target's (1 h). Audit-logged. |
| During | The app runs as the target user (normal `/dashboard` flow). |
| Stop | `POST /admin/impersonate/stop` (`#stopImpersonation`, `@AllowAnonymous`), reads `admin_session_token`, restores the admin session cookie, clears the admin cookie. Triggered only from `lib/components/global/impersonation-banner.svelte`, which then hard-redirects to `/admin/users`. |

## Navigation
- **Reached from:** admin sidebar; admin dashboard.
- **Links / goes to:** `/admin/users/:id`, `/dashboard` (impersonation).

## Known issues and rebuild notes
- **FE-01:** export path `/api/admin/users/export` lacks `/v1` → 404. Build from `PUBLIC_API_BASE`.
- **Impersonation cannot be stopped from the UI:** the banner is mounted in the admin, dashboard, franchise and `[business]` layouts, but it detects impersonation via `document.cookie.includes('admin_session_token')`, which can never see an httpOnly cookie. Rebuild: expose impersonation state from the server (session/layout data or an endpoint) and show the stop control in the app shell for every protected route.
- Bulk selection is limited to the current page; keep it ≤ 50.
- Cross-cutting: auth/session, app shell → [auth-and-session.md](../../../../global/auth-and-session.md).

## Must fix in the rebuild

| ID | Priority | Problem today | Required behaviour | Source |
|---|---|---|---|---|
| `ADMIN-USERS-MF-01` | P0 | Impersonation can't be stopped from the UI; the admin stays signed in as the target for up to 1 h. | Stop control in every protected shell, driven by server state. | Impersonation flow |
| `ADMIN-USERS-MF-02` | P1 | CSV export 404s. | Build from the API base. | FE-01 |
| `ADMIN-USERS-MF-03` | P2 | No sort UI. | Add it. | Inputs |

## Should add

| ID | Priority | Capability | Backend support | Source |
|---|---|---|---|---|
| `ADMIN-USERS-SA-01` | P0 | Working impersonation stop: a server-readable state (who, target, expiry) shown in the app shell, with `POST /admin/impersonate/stop` and a hard redirect. | Stop exists. Needs backend work: a status endpoint or session flag (the `ImpersonationSession` row keyed by `impSessionId` has the data). | `admin.controller.ts:748`, schema `ImpersonationSession` |
