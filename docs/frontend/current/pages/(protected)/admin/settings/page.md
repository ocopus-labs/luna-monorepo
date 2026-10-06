# Admin: system settings

- **Route:** `/admin/settings` · **File:** `frontend/src/routes/(protected)/admin/settings/+page.svelte` (no load file; client-side fetch)
- **Area:** Platform admin / configuration

## Purpose
Edit platform-wide key/value settings: branding, default plan, free-business limit, registration and email-verification switches, and **maintenance mode**.

## Access
- **Who:** global `super_admin` (admin layout guard; others → `/dashboard`). Backend `@Roles([SUPER_ADMIN])`.
- **Redirects and guards:** layout only.

## Inputs
None.

## Data loaded
| When | Call | Purpose | Notes |
|---|---|---|---|
| mount (client) | `GET /admin/settings` (`lib/api/admin.ts#getAdminSettings`) | `Record<string,string>` of settings (server merges stored values over defaults) | Through the 30 s client GET cache. |

## Client state
- `settings` (editable copy), `original` (last saved), `loading`, `saving`.
- Derived `hasChanges` = JSON of `settings` ≠ `original`; the save control only exists when true.
- All values are strings; booleans are `'true'`/`'false'`, toggled by `toggleSetting(key)`.

| Key | Meaning | Default |
|---|---|---|
| `platform.name` | Platform display name | `RestaurantPro` |
| `platform.support_email` | Support address | `''` |
| `platform.default_plan_slug` | Plan assigned to new users | `free` |
| `platform.max_free_businesses` | Max free businesses per user (number input, min 0) | `1` |
| `platform.registration_enabled` | Allow new sign-ups | `true` |
| `platform.require_email_verification` | Require verified email | `true` |
| `platform.maintenance_mode` | Block all non-exempt API traffic | `false` |

## User actions
| Action | Preconditions | Call | On success | On failure |
|---|---|---|---|---|
| Edit fields / toggle switches | loaded | none (local) | `hasChanges` true | — |
| Save | `hasChanges` | `PATCH /admin/settings` (`#updateAdminSettings`) with the **whole** settings map | Replace `settings`/`original` with response; toast | Toast "Failed to save settings" |

## UI states
- **Loading:** placeholder blocks until the GET resolves.
- **Load error:** toast; form renders empty.
- No unsaved-changes guard on navigation.

## Realtime
None.

## Validation rules
- Client: `support_email` uses an email input type only; `max_free_businesses` min 0. No other checks.
- Server: unknown keys are dropped (allowlist = the default keys above).

## Maintenance mode (end-to-end)
| Layer | Behaviour |
|---|---|
| Storage | `PlatformSetting` row `platform.maintenance_mode = 'true'`. |
| Backend | Global `MaintenanceGuard` (30 s cache of the setting, per instance) throws `503 {maintenance: true}`. Exempt (exact path or `prefix/` subtree, query stripped): `/api/auth`, `/api/v1/admin`, `/webhook`, `/health`. `/ping` is deliberately **not** exempt. The guard runs before `AuthGuard`, so outside `/api/v1/admin` super admins get 503 too (`lib/common/guards/maintenance.guard.ts`; fixed in `8c9e52f`, IDT-29). |
| SvelteKit server | `hooks.server.ts#isMaintenanceMode` pings `${PUBLIC_API_BASE}/ping` (15 s cache); 503 ⇒ maintenance. Used to route page requests (super admins are sent to `/admin`; others may stay on auth pages to switch accounts). |
| Browser API client | `lib/api/client.ts#handleResponse`: any `503` with `maintenance` in the body → `window.location.href = '/maintenance'`. |
| `/maintenance` page | Re-checks every 30 s via `fetch('/api')` and returns to `/dashboard` when OK (broken, FE-05). |

## Navigation
- **Reached from:** admin sidebar.

## Known issues and rebuild notes
- **Maintenance lock-out is fixed** (`8c9e52f`): the exemption is now `/api/v1/admin`, so `PATCH /admin/settings` works while maintenance is on. Any *other* call the admin UI makes (`/announcements/active`, `/business`, `/subscription/me`, `/ping`) still 503s, and the browser client then sends the admin to `/maintenance`.
- **Only `platform.maintenance_mode` is enforced.** No backend code outside `admin.service.ts` (defaults at `:2285`) reads `registration_enabled`, `require_email_verification`, `max_free_businesses`, `default_plan_slug`, `support_email` or `name`. Those switches save but do nothing.
- Enabling maintenance has no confirmation step.
- `/maintenance` recovery probe hits `/api` instead of `GET /ping` (FE-05).
- Cache: after save the GET cache still holds the old map for up to 30 s if re-read.
- Cross-cutting: API client 503/401 handling, maintenance routing → [app-shell.md](../../../../global/app-shell.md).

## Must fix in the rebuild

| ID | Priority | Problem today | Required behaviour | Source |
|---|---|---|---|---|
| `ADMIN-SETTINGS-MF-01` | P1 | Every switch except maintenance mode is saved but enforced nowhere. | Show only enforced settings, or the backend wires them. | `admin.service.ts:2285` |
| `ADMIN-SETTINGS-MF-02` | P1 | Maintenance mode turns on with no confirmation. | Confirm, and explain the effect (all non-exempt API calls 503; non-admins land on `/maintenance`). | Known issues |
| `ADMIN-SETTINGS-MF-03` | P1 | While maintenance is on, any admin-shell call outside `/api/v1/admin` or `/api/auth` 503s and sends the admin to `/maintenance`. | The admin shell only calls exempt endpoints, and the 503 redirect doesn't apply inside `/admin`. | `maintenance.guard.ts`, `lib/api/client.ts#handleResponse` |
| `ADMIN-SETTINGS-MF-04` | P2 | No unsaved-changes guard; the GET cache can serve the old map after save. | Guard; no shared GET cache. | Known issues |

## Should add

| ID | Priority | Capability | Backend support | Source |
|---|---|---|---|---|
| `ADMIN-SETTINGS-SA-01` | P2 | Persistent *maintenance is on* banner across `/admin/*`. | existing (`GET /admin/settings`) | — |
