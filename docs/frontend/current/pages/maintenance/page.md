# Maintenance

- **Route:** `/maintenance` · **File:** `frontend/src/routes/maintenance/+page.svelte`
- **Area:** maintenance

## Purpose
Tell staff users the platform is in maintenance, and send them back into the app once it is up again.

## Access
- **Who:** anyone. `hooks.server.ts` always resolves `/maintenance`.
- **How users get here:**
  - `hooks.server.ts`: a signed-in non-super-admin on a protected route is redirected here (307) while `isMaintenanceMode()` is true. That function calls `GET {PUBLIC_API_BASE}/ping` with a 3s timeout, treats **503 as maintenance**, and caches the result for 15s.
  - `lib/api/client.ts`: any browser response that is `503` with `{maintenance: true}` triggers `window.location.href = '/maintenance'`. This applies to anonymous storefront calls too.
  - Super admins, `/admin`, the auth pages, the landing page and every `/order*` route are exempt from the hook redirect.

## Inputs
None.

## Data loaded
None at load.

## Client state
`checking: boolean`.

## User actions
| Action | Preconditions | Call | On success | On failure |
|---|---|---|---|---|
| Check again (button, and automatically every 30s via `setInterval` in `onMount`) | not already checking | `fetch('/api')`: relative to the **frontend** origin | `res.ok` → `window.location.href = '/dashboard'` | Stays on the page |

## UI states
Idle, or "Checking…" with the button disabled.

## Realtime
A 30s poll.

## Validation rules
None.

## Navigation
- **Reached from:** the hook redirect, or the API client's 503 handler.
- **Links / goes to:** `/dashboard`.

## Known issues and rebuild notes
- **FE-05: auto-recovery never fires.** `GET /api` isn't a backend route:
  - In dev, Vite proxies it to the backend, where it 404s.
  - In prod, it hits the SvelteKit server, which doesn't serve `/api`.
  
  So `res.ok` is never true. Probe `GET {PUBLIC_API_BASE}/ping` instead (as the hook does) and treat anything other than 503 as recovered.
- **Recovery always goes to `/dashboard`.** A customer bounced here from a storefront or tracker by the 503 handler is sent into the staff app, and from there to `/login`. Remember the origin path (for example `?from=`) and return to it.
- Use the same probe and TTL semantics as the server hook, so the page and the hook agree. See [global/](../../global/) for the maintenance handling in the shell and API client.

## Must fix in the rebuild

| ID | Priority | Problem today | Required behaviour | Source |
|---|---|---|---|---|
| `MAINTENANCE-MF-01` | P1 | Probe is relative `fetch('/api')`, never ok, so the page never recovers | Probe `${API_BASE}/ping`; anything but 503 means recovered; same TTL as the hook | FE-05; `maintenance/+page.svelte:12` |
| `MAINTENANCE-MF-02` | P1 | Recovery always goes to `/dashboard`, sending storefront customers into staff login | Remember the origin path (`?from=`) and return there | this page |

## Should add

| ID | Priority | Capability | Backend support | Source |
|---|---|---|---|---|
| `MAINTENANCE-SA-01` | P2 | Show the active maintenance announcement and ETA | existing `GET /announcements/active` (type `maintenance`) | [errors.md](../../global/errors.md) §4 |
