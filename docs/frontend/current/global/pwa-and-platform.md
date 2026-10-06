# PWA and platform

Sources: `frontend/vite.config.ts`, `svelte.config.js`, `src/lib/components/global/pwa-update-prompt.svelte`, `Dockerfile`, `.env.example`, `src/app.html`.

## 1. Service worker (`@vite-pwa/sveltekit`, `vite.config.ts:12-131`)

| Setting | Value | Effect |
|---|---|---|
| Strategy | generateSW (Workbox) with `registerType: 'prompt'` | A new SW waits until the user accepts the update |
| `injectRegister: null` | registration is done by `pwa-update-prompt.svelte:12-31` (`/sw.js`, scope `/`) | — |
| `devOptions.enabled: false` | no SW in `vite dev` | Offline behaviour can only be tested on a build |
| Precache | `client/**/*.{js,css,ico,png,svg,webp,woff,woff2}` | App shell assets |
| `navigateFallback: null` | **Navigations bypass the SW** (comment at `:53-55`: cookie auth in standalone mode with a cross-origin API) | A cold offline load fails |

Runtime caching (verified):

| Pattern | Handler | Cache | Expiry | Notes |
|---|---|---|---|---|
| `^https://fonts.googleapis.com/` | CacheFirst | `google-fonts-cache` | 10 entries, 1 year | |
| `^https://fonts.gstatic.com/` | CacheFirst | `gstatic-fonts-cache` | 10 entries, 1 year | |
| `/__data.json` | NetworkFirst, 5 s timeout | `sveltekit-data-cache` | 50 entries, **1 h** | Server-load JSON, including user, role, business and subscription data. **Not cleared on logout.** |
| `/api/auth/*` | NetworkOnly, credentials include | — | — | |
| `/api/*` | NetworkFirst, 10 s timeout, credentials include | `api-cache` | 100 entries, **30 min** (`:113`) | That's 30 minutes, not the 5 min the CLAUDE.md note says. Stale tenant data can be served after a 10 s timeout. Logout deletes this cache. |

Workbox applies a `RegExp` route to a **cross-origin** URL only when the match starts at index 0. The `/api` patterns are unanchored path matches, so when `PUBLIC_API_BASE` is a different origin (production) **the `/api` rules don't apply** and API calls aren't cached by the SW. They apply in dev, where Vite proxies `/api`, and in same-origin deployments. For the same reason, the offline story in production rests on IndexedDB plus `__data.json` ([offline.md](offline.md)).

Update flow (`pwa-update-prompt.svelte`): `registration.update()` every 1 h. On `updatefound`, once the new worker is `installed` and a controller exists, a "refresh" prompt appears. Accepting posts `{type:'SKIP_WAITING'}` and reloads.

Install prompt: `beforeinstallprompt` is captured and deferred, and the install banner calls `prompt()`. `appinstalled` hides it. Dismissal isn't persisted, so the banner returns on every load.

## 2. Manifest (`vite.config.ts:22-50`)

| Field | Value |
|---|---|
| name / short_name | RestaurantPro (also `APP_NAME`, `lib/constants/config.ts:10`) |
| description | "Multi-tenant POS and billing platform for restaurants, salons, gyms, cafes and more" |
| display / scope / start_url | standalone / `/` / **`/dashboard`** (a staff app. Customers who install the storefront land on the staff dashboard, which redirects them to login.) |
| theme / background | `#b45a1e` / `#ffffff` (`app.html:10` also sets the theme-color meta) |
| icons | `pwa-192x192.png`, `pwa-512x512.png` (also maskable), in `static/` |

## 3. Environment variables (all `$env/dynamic/public`, read at runtime)

| Var | Used by | Default | Notes |
|---|---|---|---|
| `PUBLIC_API_BASE` | `lib/api/client.ts:132`, auth clients, socket, hooks, agent stream, receipts (13 reads) | `/api/v1` (client) or `http://localhost:3000/api/v1` (hooks) | The origin is derived by stripping `/api(/vN)` for auth and sockets |
| `PUBLIC_CUSTOMER_AUTH_BASE` | `lib/customer-auth.ts:6` | API origin | `.env.example` sets `…/api/customer-auth` |
| `PUBLIC_FRONTEND_URL` | Google OAuth `callbackURL` (login and register) | `http://localhost:5173` | Missing from `.env.example` |
| `PUBLIC_BACKEND_URL` | Webhook URL display in payment-credentials settings | `window.location` | |
| `PUBLIC_SUPPORT_EMAIL` | Support contact copy | — | |
| `PUBLIC_MAP_TILE_URL`, `PUBLIC_MAP_TILE_ATTRIBUTION` | `components/global/location-map.svelte` | OpenStreetMap | |
| `PUBLIC_AGENT_MOCK` | `lib/api/agent.ts` → `agent.mock.ts` | off | Dev-only mock for the assistant. Missing from `.env.example`. |

## 4. Dev proxy and deploy

| Item | Value |
|---|---|
| Vite dev and preview proxy | `/api` → `http://localhost:3000`, `changeOrigin` (`vite.config.ts:174-189`). This is why the relative `/api/v1/...` bypasses work in dev and the `/api/business/...` exports don't ([api-client.md](api-client.md) §5). |
| `server.allowedHosts` | `frontend.rohitk06.in` |
| Adapter | `svelte-adapter-bun` (`svelte.config.js:2,8`). Swap it to change runtime. |
| Preprocess | `vitePreprocess` and `mdsvex` (`.svx` pages) |
| Docker | `oven/bun:1`, `bun install`, `bun run build`, `CMD bun run build/index.js --port 3000` (`Dockerfile`). It's a single stage, so dev dependencies ship in the image. |
| Manual chunks | `vendor-charts` (d3, layerchart), `vendor-socket`, `vendor-table` (@tanstack), `vendor-auth` (better-auth, dodo), `vendor-ui` (bits-ui, formsnap, superforms) (`vite.config.ts:134-170`) |
| Scripts | `lint` = `lint:guards` (design tokens and business types) → prettier → eslint. `test` = Playwright e2e. `test:unit` covers the guard scripts only. |

## Must fix in the rebuild

| ID | Priority | Problem today | Required behaviour | Source |
|---|---|---|---|---|
| `GLOBAL-PWA-AND-PLATFORM-MF-01` | P0 | `/api/*` NetworkFirst cache (30 min, credentials included) can serve another user or tenant's data after a 10 s timeout (dev and same-origin deploys) | No SW caching of authenticated API responses: NetworkOnly for `/api/**`, with explicit opt-in only for public reads | `vite.config.ts:112-123` |
| `GLOBAL-PWA-AND-PLATFORM-MF-02` | P1 | `__data.json` cached 1 h and not cleared on logout | NetworkOnly for server-load data, or clear on logout | `vite.config.ts:88-99` |
| `GLOBAL-PWA-AND-PLATFORM-MF-03` | P1 | `start_url: /dashboard` for customers who install the storefront | Separate manifest or `start_url` for the storefront | `vite.config.ts:31` |
| `GLOBAL-PWA-AND-PLATFORM-MF-04` | P2 | `PUBLIC_FRONTEND_URL` and `PUBLIC_AGENT_MOCK` missing from `.env.example`; single-stage Docker image | Document every env var; multi-stage build | §3-4 |
| `GLOBAL-PWA-AND-PLATFORM-MF-05` | P2 | Install-banner dismissal not persisted | Persist it | §1 |

## Should add

| ID | Priority | Capability | Backend support | Source |
|---|---|---|---|---|
| — | — | Nothing beyond the must-fix rows | — | — |
