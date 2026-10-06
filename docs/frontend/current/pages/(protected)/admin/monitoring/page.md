# Admin: real-time monitoring

- **Route:** `/admin/monitoring` · **File:** `frontend/src/routes/(protected)/admin/monitoring/+page.svelte` (+ `+page.server.ts`)
- **Area:** Platform admin / operations

## Purpose
Live view of today's platform activity (orders, payments, active businesses, sign-ups), hourly trends, webhook health, recent errors and the admin activity feed, auto-refreshed.

## Access
- **Who:** staff session with global `user.role === 'super_admin'`. Enforced by `admin/+layout.server.ts` (no session → `/login?returnTo=…`; not super admin → `307 /dashboard`). Backend: `@Roles([SUPER_ADMIN])` on every `/admin/*` route.
- **Redirects and guards:** layout only; no feature or plan gate.

## Inputs
- **Route params:** none.
- **Query params:** none.
- **Parent layout data used:** `user`, `stats` (layout calls `GET /admin/stats`; unused here).

## Data loaded
| When | Call | Purpose | Notes |
|---|---|---|---|
| load (SSR) | `GET /admin/live-stats` (`lib/api/admin.ts#getAdminLiveStats`) | Today's counters, `ordersPerHour`, `revenuePerHour`, `webhookHealth {processed, failed, pending}`, `recentErrors[]` | Run in `Promise.all` with the feed. Any failure → `loadError: true`, `liveStats: null`, `activities: []`. |
| load (SSR) | `GET /admin/activity-feed?limit=20` (`#getAdminActivityFeed`) | Last 20 admin/platform actions | |
| poll (client, every 10 s) | same two calls | Refresh | Browser fetch goes through the 30 s client GET cache (see Known issues). |

## Client state
- `stats`, `activities` (seeded from load), `loading` (true when SSR stats missing), `refreshing`, `paused` (bool), `lastRefresh: Date | null`.
- Derived: `lastRefreshText`; `totalWebhookEvents` = processed + failed + pending, and the three percentage shares (0 when total is 0).
- Money values arrive as **per-currency buckets** (platform-wide, multi-tenant); render each currency separately, never sum across currencies.
- No persistence.

## User actions
| Action | Preconditions | Call | On success | On failure |
|---|---|---|---|---|
| Pause / resume auto-refresh | — | none (pause); resume triggers an immediate refresh | Interval stopped/started | — |
| Manual refresh | — | `GET /admin/live-stats` + `GET /admin/activity-feed?limit=20` | Replace data, update `lastRefresh` | Toast with friendly error; old data kept |
| "View all" activity | — | navigates `/admin/audit-logs` | | |

## UI states
- **Loading:** only when SSR load failed and nothing fetched yet.
- **Load error:** toast "Failed to load monitoring data…" once; page stays usable and polling continues.
- **Empty:** `recentErrors` empty → "no errors" state; empty activity feed handled by the feed component.
- **Refreshing:** in-flight indicator on the refresh control.

## Realtime
- Polling only: `setInterval` 10 s in an `$effect`, cleared on pause/unmount. No sockets.

## Validation rules
None (read-only).

## Navigation
- **Reached from:** admin sidebar.
- **Links / goes to:** `/admin/audit-logs`.

## Known issues and rebuild notes
- **Polling is defeated by the client cache** (`09-frontend-contract.md` §4): `lib/api/client.ts` caches every browser GET for 30 s keyed by URL, so the 10 s poll only hits the server every ~30 s. Rebuild: pollers must use an uncached request.
- Both requests are coupled in one `Promise.all`; one failing drops the other's fresh data. Fetch independently.
- `GET /admin/health` (`admin.ts#getAdminSystemHealth`) exists, but nothing calls it.
- Cross-cutting: API client/cache, auth guard → [api-client.md](../../../../global/api-client.md).

## Must fix in the rebuild

| ID | Priority | Problem today | Required behaviour | Source |
|---|---|---|---|---|
| `ADMIN-MONITORING-MF-01` | P1 | The 10 s poll goes through the 30 s GET cache. | Uncached polling. | FE §4 |
| `ADMIN-MONITORING-MF-02` | P2 | Both requests share one `Promise.all`. | Fetch independently. | Known issues |

## Should add

| ID | Priority | Capability | Backend support | Source |
|---|---|---|---|---|
| `ADMIN-MONITORING-SA-01` | P1 | System health panel from `GET /admin/health` (`admin.ts#getAdminSystemHealth`). | existing, unused | Known issues |
