# global/: cross-cutting behaviour of the current frontend

These are functional specs for concerns that span pages. Each one cites `frontend/src` (or `backend/src`) with `path:line`. They cover behaviour only, with no visual design.

| File | Covers |
|---|---|
| [app-shell.md](app-shell.md) | `hooks.server.ts` routing and maintenance, what each layout loads and enforces, `ROUTE_FEATURE_MAP`, sidebar and bottom-nav gating rules, search palette, keyboard shortcuts, error pages, maintenance page |
| [auth-and-session.md](auth-and-session.md) | Staff and customer Better Auth clients, SSR session and cookie forwarding, 401 and `returnTo`, 2FA (broken), sessions, logout, impersonation (banner broken) |
| [business-context.md](business-context.md) | `GET /business/slug/:slug/context` and its payload, the `business:${slug}` key, switcher, business-type adaptation (catalog vocabulary, `/services` alias), franchise access |
| [permissions-and-features.md](permissions-and-features.md) | Roles and labels, every role or feature gate in the UI vs the backend, feature slugs and tiers, upgrade prompts, grace period |
| [api-client.md](api-client.md) | `lib/api/client.ts`: base URL, the 30 s GET cache, `ApiError`, 401 and 503 handling, raw-fetch bypasses (broken exports), and a table of all 51 `lib/api` modules with their backend controllers |
| [realtime.md](realtime.md) | The `/orders` and `/waitlist` Socket.IO contract (rooms, events, membership rules), consumers, polling fallbacks |
| [client-storage.md](client-storage.md) | Stores and runes modules, every localStorage, sessionStorage, IndexedDB and Cache Storage key, framework coupling |
| [offline.md](offline.md) | The IndexedDB order queue, what works offline, replay, conflict and duplicate handling |
| [formatting.md](formatting.md) | Currency config (10 codes), `MoneyByCurrency`, timezone helpers, date formatting, status-variant mapping, en/hi i18n (unused), KDS sounds |
| [errors.md](errors.md) | `userFriendlyError`, error codes handled vs required, notifications and push (absent), banners |
| [domain-constants.md](domain-constants.md) | Every enum or constant, with frontend location, backend source of truth, match status, and share vs frontend-only |
| [pwa-and-platform.md](pwa-and-platform.md) | Workbox caching and TTLs, manifest, update and install prompts, `PUBLIC_*` env vars, Vite proxy, Bun adapter and Docker |

## Highest-impact cross-cutting defects (details in the files)

1. Anonymous allowlist: public pages other than `/`, `/pricing`, `/about` and `/order*` redirect to `/login`, including the display board and the tracking pages ([app-shell.md](app-shell.md) §1).
2. The 30 s shared GET cache defeats pollers, realtime refetches and post-save reloads. `invalidate('app:orders'|'app:deliveries')` is a no-op on the pages that call it ([api-client.md](api-client.md) §3).
3. Error codes are discarded: `userFriendlyError` replaces server messages for every common status, and 403s inside `.catch` fallbacks render as empty data ([errors.md](errors.md), [api-client.md](api-client.md) §4).
4. Any 401, including a customer's, redirects to the staff `/login` ([auth-and-session.md](auth-and-session.md) §3). 2FA users can't sign in (§5).
5. Role and feature gating drifts from the backend: there's no `franchise_owner` in nav roles, the invented `owner` role, 77 hardcoded role literals, gaps in `ROUTE_FEATURE_MAP` (`/delivery`, `/settings/loyalty`), and the feature gate is skipped when `enabledFeatures` is empty ([permissions-and-features.md](permissions-and-features.md)).
6. KDS disconnects the shared `/orders` socket on exit ([realtime.md](realtime.md) §3).
7. Exports use `/api/business/...` (missing `/v1` and the base), and the supplier API has no backend ([api-client.md](api-client.md) §5-6).

## Must fix in the rebuild

| ID | Priority | Problem today | Required behaviour | Source |
|---|---|---|---|---|
| `GLOBAL-README-MF-01` | P0 | Anonymous allowlist misses 8 public routes (display board, delivery and waitlist tracking, contact, blog, privacy, terms, integrations) | Route-level anonymous allowlist; see `GLOBAL-APP-SHELL-MF-01` | `hooks.server.ts:61-67` |
| `GLOBAL-README-MF-02` | P0 | Any 401, including a customer call, goes to the staff `/login` | Per-client 401 policy; see `GLOBAL-AUTH-AND-SESSION-MF-01` | `client.ts:34-38` |
| `GLOBAL-README-MF-03` | P0 | 2FA users cannot sign in | Handle `twoFactorRedirect`; see `GLOBAL-AUTH-AND-SESSION-MF-03` | `lib/auth.ts:9` |
| `GLOBAL-README-MF-04` | P1 | Shared 30 s GET cache defeats pollers, realtime refetches and post-save reloads | See `GLOBAL-API-CLIENT-MF-03` | `client.ts:73-108` |
| `GLOBAL-README-MF-05` | P1 | Error codes discarded (26 required, 5 handled) | See `GLOBAL-ERRORS-MF-01` | `lib/utils/error.ts` |

## Should add

| ID | Priority | Capability | Backend support | Source |
|---|---|---|---|---|
| `GLOBAL-README-SA-01` | P0 | One capability map shared with the backend (roles incl. franchise, features incl. `ai-assistant`, tiers) | existing sources: `roles.constants.ts`, `feature-registry.ts` | `GLOBAL-PERMISSIONS-AND-FEATURES-SA-01` |
