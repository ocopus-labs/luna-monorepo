# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## Project Overview

Multi-tenant SaaS POS & billing platform. One pnpm + Turborepo monorepo holds the API, the web app being rebuilt, the marketing site and the shared packages. Designed for restaurants but generalized to support any business type (salons, gyms, clinics); launch is restaurant-only (restaurant, cafe, bar, food truck), and the backend keeps every vertical. The product is **Luna**, made by **Ocopus Labs**, presented as "Luna by Ocopus Labs" (`BRAND.endorsed`). The brand (name, company, logo files, colours, URLs, emails) lives in `packages/brand` (`BRAND`); the domain isn't chosen yet, so its URLs and emails are `example.in` placeholders, overridden per deploy by env. Older docs say "RestaurantPro" or use "ocopus" as the product name. Internal names stay ocopus for good (company-scoped, never shown to customers): the `@ocopus/*` package scope, `ocopus-guards`, `ocopus-shell-*` caches, `ocopus:*` storage keys, the `ocopus-labs/*` repos; `brand-guard` lets them through.

| Path | What |
|---|---|
| `apps/api` | NestJS 12 API (Prisma 7, PostgreSQL, Redis, BullMQ, Socket.IO). Package name `api`. |
| `apps/web` | **New** SvelteKit 2 + Svelte 5 app (adapter-node, Vite, Tailwind v4), built from the PRDs in `docs/frontend/prd/`. P6 foundations are in: route groups, staff auth and sign-in, the tenant shell (sidebar, bottom nav, More sheet, switcher), error pages, env schema. Feature pages are P7. Package name `web`. |
| `apps/marketing` | Astro 7 + Tailwind v4 static marketing site. Package name `marketing`. |
| `apps/mobile` | Capacitor 8 Android staff app (NAT-03) around the `build:spa` artefact. App id and name live only in `app-identity.properties` (not confirmed: NAT-01 / D-N19). Turbo tasks `mobile:sync`, `mobile:build` (debug APK, `-- --release` adds an unsigned AAB; `GOOGLE_SERVICES_JSON=off` builds with push off, `-- --app-id-suffix=.x` installs a test copy beside the real app), `mobile:test` (the plugins' JVM tests). See `apps/mobile/README.md`. Package name `mobile`. |
| `apps/desktop` | Tauri 2 Windows desktop app (TAURI-04) around the same `build:spa` artefact: session token in Windows Credential Manager, a non-exportable CNG P-256 device key, per-person device PINs and the app lock (Argon2id, 6 digits, 5 wrong → 15 min; OFF-02c; a manager's PIN check for an approval that doesn't unlock as them, OFF-07) and the clock high-water mark, native ESC/POS (LAN 9100, Windows spooler RAW), signed updater against `GET /api/v1/desktop/updates/…` (BE-TAURI-05), NSIS (per-machine) + MSI, and (LAN-01) the outlet LAN hub (`src-tauri/src/hub`: axum HTTPS + WebSocket on 47800 of the private interfaces, TLS 1.3 with the CNG device key as the TLS key, mDNS `_luna-hub._tcp.local.`, the tills' pinned-key client; offline-write-brief §10.8). Every Rust command is granted to the `main` window only. `PUBLIC_API_BASE=… pnpm turbo run desktop:build --filter=desktop`; `typecheck` = clippy, `test` = cargo test (Windows only; CI job `desktop`). See `apps/desktop/README.md`. Package name `desktop`. |
| `packages/config` | Shared tsconfig, ESLint flat config, Prettier. |
| `packages/domain` | `@ocopus/domain`: roles/permissions, business types, feature registry, statuses, payment methods, launch config, error-code registry (`ERROR_CODES`), the generated capability manifest (`generated/capabilities.json`), and (OFF-03a) the order pricing (`priceSubmittedLines`, the modifier contract, `priceOrder`, tax) and the offline command envelope (`offline-commands.ts`), so devices price and sign exactly as the API checks. The API imports these; its old files are re-export shims. |
| `packages/contract` | `@ocopus/contract`: `openapi.json` exported from the API, `openapi-typescript` types and a typed `openapi-fetch` client (`createApiClient`, `unwrap`, `ApiError`). Generated; don't hand-edit. |
| `packages/validation` | `@ocopus/validation`: zod v4 schemas generated from `openapi.json` (`src/generated/`), plus hand-written `src/refinements/`. |
| `packages/client-core` | `@ocopus/client-core` (source-only TS): staff/customer API clients with their 401 policies, Better Auth staff wrapper, `ERROR_HANDLERS` + `toPresentedError`, TanStack Query core setup and keys, `SectionState`, `formatMoney`/date formatting (en-IN, INR, Asia/Kolkata defaults), `safeReturnTo`, business-context parsing, and (OFF-03b) the offline write outbox (`src/outbox/`: `createOutboxRuntime` → `capture(command)`, the replayer and its `status` store, echo suppression; offline-write-brief §3.11). Svelte rune bindings under `@ocopus/client-core/svelte`. |
| `packages/capacitor-device` | `@ocopus/capacitor-device`: Capacitor plugin (Kotlin) with the Android Keystore session token, a P-256 device key (StrongBox when present) that signs TAURI-03 payloads and offline commands (payloads up to 64 Ki characters), the device id, `DeviceCredentials` for native code without the WebView (the background drain; composed with capacitor-store in `apps/mobile`'s `LunaApplication`), an optional biometric gate, the WebView floor and bar colours. |
| `packages/print` | `@ocopus/print` (tsup, CJS + ESM): the one ESC/POS layout (TAURI-05): KOT and receipt documents → bytes over `@point-of-sale/receipt-printer-encoder`, 58/80 mm, code page families, the `ESC p` drawer pulse, a `GS v 0` raster fallback. The API's `PrintService` and client-core's `print/` (printer bridge, device printer config, per-station KOT routing) both use it. |
| `packages/capacitor-print` | `@ocopus/capacitor-print`: Capacitor plugin (Kotlin, NAT-05) that moves ESC/POS bytes to LAN 9100, Bluetooth SPP, USB OTG and Sunmi built-in printers. |
| `packages/capacitor-store` | `@ocopus/capacitor-store`: Capacitor plugin (Kotlin, OFF-01) for the device's local store: SQLCipher with an Android Keystore-wrapped key, running only the named statements in `packages/client-core/local-store/statements.json` (the same allow-list the Tauri `ocopus-store` compiles in; v2 adds the offline outbox tables, v3 the LAN hub's replica/outbox/link tables (LAN-01, used only by the Windows hub), and `local-store/conformance.json` is the shared suite the TS, Rust and JVM tests all replay). No generic `execute`. NAT-12: one process-wide connection (`LocalStore`) shared with `OutboxDrainWorker`, a WorkManager job (network-constrained, Doze-friendly) that drains the outbox after the app is backgrounded or killed with a Kotlin twin of the JS replayer (`OutboxDrainer`, same statements and outcome rules; it sends the stored signed bytes and only signs the request); the JS replayer and the worker take one lease lock (`drainLock`), so a command is never in flight twice. The drain sends only to the API origin pinned at `cap sync` (`plugins.OcopusStore.apiBase` = the SPA's `PUBLIC_API_BASE`). The store never deletes itself on a transient open/Keystore error (`StoreOpener`): it holds unsent sales. |
| `packages/ui` | `@ocopus/ui` (source-only Svelte): our own components on Bits UI, the token stylesheet `@ocopus/ui/styles.css`, Storybook 10 with addon-a11y, Vitest + Testing Library + axe tests. |
| `tools/capabilities` | ts-morph generator for the capability manifest, plus the route-inventory and contract-coverage checks. |
| `docs/` | Audits, plans, PRDs, API audit. `docs/frontend/current/` documents the **archived** old frontend (`ocopus-labs/frontend@b6504fd`); it is not in this repo. |

## Commands

Node 24 (`.nvmrc`), pnpm 10 (`packageManager`). Run from the repo root unless noted.

### Whole repo

| Task | Command |
|------|---------|
| Install deps | `pnpm install` (CI: `pnpm install --frozen-lockfile`) |
| Typecheck / test / build everything | `pnpm turbo run typecheck test build` |
| One workspace (and its deps) | `pnpm turbo run build --filter=marketing` |
| Lint (check only) | `pnpm turbo run lint` |
| Regenerate the Prisma client | `pnpm turbo run db:generate` |
| Regenerate the API contract (OpenAPI → contract types → zod → capability manifest) | `pnpm contract:generate` — commit the result; CI fails on a stale copy |

Turbo tasks: `build`, `typecheck`, `lint`, `lint:fix`, `test`, `test:e2e`, `db:generate`, `dev`, `contract:generate`, `capabilities:generate`. Workspace packages build with tsup to `dist/`; `build`/`typecheck`/`test` depend on `^build`, so running a single API spec directly (`pnpm --filter api exec jest …`) needs `@ocopus/domain` built once first (`pnpm --filter @ocopus/domain build`). `build`/`typecheck`/`lint`/`test` depend on `db:generate`, so they run `prisma generate` first.

### API (`apps/api`, `pnpm --filter api <script>`)

| Task | Command |
|------|---------|
| Dev server (port 3000) | `pnpm --filter api start:dev` |
| Build | `pnpm --filter api build` |
| Production | `pnpm --filter api start:prod` (`node dist/main`) |
| Typecheck | `pnpm --filter api typecheck` |
| Lint (check only, no `--fix`) | `pnpm --filter api lint` — reports ~2000 pre-existing errors; lint the files you touched: `pnpm --filter api exec eslint src/modules/<f>/<file>.ts` |
| Autofix lint | **Don't** run `lint:fix` across the API: `--fix` strips Prisma-required `as object` assertions and breaks `tsc`. Fix single files only. |
| Format (Prettier) | `pnpm --filter api format` |
| Unit tests | `pnpm --filter api test` (baseline: 396 suites / 6600 tests) |
| Single test file | `pnpm --filter api exec jest src/modules/<f>/<file>.spec.ts` |
| Watch / coverage / e2e | `pnpm --filter api test:watch` · `test:cov` · `test:e2e` |
| Generate Prisma client | `pnpm --filter api db:generate` |
| Apply migrations (deploy) | `pnpm --filter api exec prisma migrate deploy` |
| Seed database | `pnpm --filter api seed` |
| Docker image (from the repo root) | `docker build -f apps/api/Dockerfile .` |
| Local Postgres/Redis | `docker compose up` (root `docker-compose.yml`) |

Never run `prisma migrate dev` / `migrate reset` — see Migrations below.

### Marketing (`apps/marketing`)

| Task | Command |
|------|---------|
| Dev server (port 4321) | `pnpm --filter marketing dev` |
| Build | `pnpm turbo run build --filter=marketing` |
| Typecheck | `pnpm --filter marketing typecheck` (`astro check`) |

### Web (`apps/web`, `pnpm --filter web <script>`)

| Task | Command |
|------|---------|
| Dev server (port 5173; proxies `/api/**` to `API_PROXY_TARGET`, default `http://localhost:3000`) | `pnpm --filter web dev` (other port: `pnpm --filter web dev --port 5174`) |
| Build (adapter-node → `apps/web/build`) | `pnpm turbo run build --filter=web` |
| Build the staff SPA (adapter-static → `apps/web/build-spa`, for the native shells; TAURI-02) | `PUBLIC_API_BASE=<api origin> pnpm turbo run build:spa --filter=web` |
| Run the build | `pnpm --filter web start` (`node build`; set `ORIGIN`, `PORT`, `API_ORIGIN`) |
| Typecheck | `pnpm --filter web typecheck` (`svelte-kit sync && svelte-check`) |
| Lint | `pnpm --filter web lint` (convention guards first, then ESLint) |
| Unit tests | `pnpm --filter web test` |

Env vars are validated at boot (`src/lib/env-schema.ts`, documented in `apps/web/.env.example`): `PUBLIC_API_BASE` (browser API origin; empty = same origin via the proxy), `API_ORIGIN` (SSR API origin; required in production when `PUBLIC_API_BASE` is empty), `PUBLIC_APP_NAME`, `PUBLIC_SUPPORT_EMAIL`, `PUBLIC_MARKETING_URL` (marketing origin; `/terms` and `/privacy` 308 there).

### UI and client-core (`packages/ui`, `packages/client-core`)

| Task | Command |
|------|---------|
| Storybook (port 6006) | `pnpm --filter @ocopus/ui storybook` · static build: `pnpm --filter @ocopus/ui build-storybook` |
| Component + axe tests | `pnpm --filter @ocopus/ui test` |
| client-core tests | `pnpm --filter @ocopus/client-core test` |
| Convention guards only | `pnpm --filter web exec ocopus-guards --raw-controls --tokens src` |

Both packages are source-only (no build step): Vite/SvelteKit compile them, and `@ocopus/ui/styles.css` `@source`s its own components so the app's Tailwind scans them.

## Architecture

### API — NestJS 12 + Prisma 7 + PostgreSQL (`apps/api`)

- **`src/modules/`** — Feature modules, each with `module.ts`, `controller.ts`, `service.ts`, `index.ts` barrel export
- **`src/lib/`** — Shared utilities (constants, decorators, guards, adapters). No `@Module` or `@Injectable` here
- **`prisma/`** — Schema, migrations, seed script

Key architectural decisions:
- **Body parser disabled globally** in `main.ts` — Better Auth needs raw request access. Raw body capture is set up separately for the payment webhooks (signature verification). JSON/URL-encoded parsing is applied to `/api/**` with a 5MB limit.
- **Global API prefix**: `api/v1`, excluding the `webhook/*`, `health*`, `api/auth/*` and `api/customer-auth/*` routes — so a `@Controller('account')` serves `/api/v1/account/…`
- **CORS**: origins from the comma-separated `FRONTEND_URL` env var (defaults to `http://localhost:5173`); the comma-separated `MARKETING_URL` origins may only `GET` the public `/api/v1/subscription/plans`, without credentials (`corsOptionsFor`, `src/lib/common/utils/cors-options.util.ts`). Don't put the marketing site in `FRONTEND_URL`: that also makes it a Better Auth trusted origin
- **Auth handlers**: Better Auth mounted directly on Express at `/api/auth` (staff) and `/api/customer-auth` (end customers), outside the NestJS pipeline
- **Multi-tenancy**: All business data scoped by `restaurantId`. Three global guards enforce isolation:
  1. `AuthGuard` — valid session required
  2. `RolesGuard` — checks `@BusinessRoles()` decorator
  3. `BusinessAccessGuard` — verifies membership via `BusinessUser` table, sets `req.businessUser`
- **Role hierarchy**: `SUPER_ADMIN > FRANCHISE_OWNER > BUSINESS_OWNER > MANAGER > STAFF` (ACCOUNTANT sits beside STAFF; there is no VIEWER, removed 2026-10-07)
- **Rate limiting**: 3-tier throttling — 15/1s, 100/10s, 300/60s (`app.module.ts`; Redis-backed storage when `REDIS_URL` is set). Individual routes override with `@Throttle`. Socket.IO messages go through the same guard but are keyed on the handshake's client IP (same TRUST_PROXY rules) with their own per-handler limits (`WS_THROTTLE_LIMITS`, 60/1s, 300/10s, 1200/60s) and refused with a `WsException` `RATE_LIMITED`. The auth guard (`HttpAuthGuard`) skips socket messages; gateways authenticate their own sockets. Those limits are **per client IP**, and every till in a restaurant shares one NAT address, so staff write routes that tills hit (payments) use `@ActorThrottle` (`src/lib/common/guards/actor-throttler.guard.ts`) instead: counted per signed-in user + business, after auth, on the same storage. The offline sync batch (`POST …/sync/commands`, OFF-03a, offline-write-brief §3.10) skips the per-IP tiers entirely and is counted per verified device (`@ActorThrottle({ by: 'device' })`).
- **Multi-business generalization**: Permissions in `roles.constants.ts` are already vertical-neutral (`operations:*`, `catalog:*`, `scheduling:*`, `staff:*`, `billing:*`), so nothing needs translating at the permission layer — a salon and a restaurant both check `operations:create`. `business-adapter.ts` only supplies the *display labels* for those generic resources ("operations" → Orders for a restaurant, Appointments for a salon), used on the team permissions screen.
- **Shared constants live in `@ocopus/domain`** (`packages/domain/src`): roles and permissions, `BUSINESS_TYPES`, the feature registry and `BUSINESS_TYPE_CONFIGS`, `RESOURCE_LABELS`, order/payment/refund/operational statuses, payment methods (`ORDER_PAYMENT_METHODS` vs `EXPENSE_PAYMENT_METHODS`), MCP scopes, the launch config and `ERROR_CODES`. The API's old paths (`lib/auth/roles.constants.ts`, `business-types.config.ts`, `feature-registry.ts`, `business-adapter.ts`, `mcp/scopes.ts`, the module interfaces) re-export them, so existing imports still work, but **change values in the package**. `packages/domain/test/parity.test.ts` asserts the tables agree (business types vs feature registry vs `RESOURCE_LABELS`, registry slugs, roles, MCP permissions, launch config). The dead UPPERCASE Prisma enums (`UserRole`, `OrderStatus`, …) are not the source of truth; they stay only because dropping them needs a migration.
- **Error codes**: every `code: '…'` the API emits (thrown bodies, guards, `wsError` socket acks, status fields) must be in `ERROR_CODES` (`packages/domain/src/errors.ts`); `src/lib/common/error-codes.spec.ts` fails otherwise.
- **API contract**: `@nestjs/swagger`'s CLI plugin documents DTOs from their class-validator decorators and TS types. `nest build` regenerates `src/metadata.ts` (gitignored, not type-checked). Nested DTO classes must be **exported** and uniquely named, because OpenAPI keys schemas by class name. Use `PartialType` from `@nestjs/swagger`, not `@nestjs/mapped-types`. A `@Body()` typed as an inline object is invisible to the spec: use a DTO class (or `@ApiBody` when changing validation isn't wanted).

### Web — SvelteKit 2 + Svelte 5 (runes) + Tailwind CSS v4 (`apps/web`)

The old frontend is archived and is **not** the template. Build against the PRDs: `docs/frontend/prd/00-foundations.md` (app shell, auth, capability map, data layer, errors, money, realtime, design system, package boundaries) and the per-area PRDs `01`–`19`. `docs/frontend/GAPS.md` lists what the old app got wrong.

- Data fetching: TanStack Query in `packages/client-core` (per-query keys, real invalidation; no shared GET cache).
- **Device read cache (read-layer-brief):** only class-A families (`client-core/src/query/classes.ts`) persist, through `persisted(def, queryClient)` (`$lib/local/persisted`): the query function returns the raw wire DTO (`fetch…Raw`) and the screen parses in `select`, so the projection strips guest data and cost before anything is written. Never persist a parsed view or call IndexedDB directly; the adapter (IndexedDB, Tauri `ocopus-store`, `@ocopus/capacitor-store`) is chosen by shell in `$lib/local/store.ts`. A new native statement goes in `local-store/statements.json` (and its plugin asset copy). ESLint refuses `indexedDB` / `caches` outside `client-core/src/local/**` and the service worker (READ-07). The staff service worker keeps our cloud's preset photos in `ocopus-img-v1` (READ-05, `$lib/pwa/sw-image-cache.ts`), pruned by the reference sets the page posts; the app builds (`build:spa`) open read-only from saved data with no network (READ-08, `$lib/offline/*`: every write refused in the transport). OFF-02c adds the grant and PIN side on shared devices in the apps: the grant is fetched, verified (`PUBLIC_OFFLINE_GRANT_KEYS` pinned keys, else the published ones) and kept in the device store; `canWriteOffline()` (client-core `offline/gate.ts`, state in `$lib/offline/write-gate.svelte.ts`) needs a valid grant, a PIN unlock and a clock that didn't go back. Writes stay refused offline until the outbox (OFF-03). OFF-04 (offline-write-brief §3.12) wires it: on a shared device in the apps, `$lib/offline/outbox.svelte.ts` runs one `createOutboxRuntime` per business; "offline" means the API doesn't answer (`reachability.svelte.ts`, not `navigator.onLine`); the till, KDS and open orders capture commands when offline and `canWriteOffline()` is true (online they keep their direct calls), priced with the pricing kit (`GET …/sync/pricing`) over the saved menu; `readiness.svelte.ts` saves every class-A family those screens read whenever the business opens online. The manager queue is Orders › Offline review (`GET|POST …/sync/reviews`). NAT-12 (offline-write-brief §11.1): on Android the runtime also gets the plugin's drain lock and configures the background drain (`$lib/native/capacitor-store.ts`); when the app comes back it rebuilds the local orders the worker touched (`takeBackgroundDrainReport`). OFF-07 (offline-write-brief §9.1): a manager approves offline on the cashier's screen with their **own device PIN** (`$lib/offline/ManagerApprovalSheet.svelte` → `appLock.verifyApprover` → native `device_pin_verify` / `offlineVerifyApprover`, which checks the PIN without unlocking as them; same 5 wrong → 15 min lock). It covers a STAFF discount over the cap, a void after the KOT, cancelling a sent/paid order and an OFF-06 payment over a cap; the command carries `approval` inside its signature. Judge offline discounts only with `offlineDiscountVerdict` (`@ocopus/domain` `offline-approval.ts`), which the device and `OrderService.applyOfflineDiscountPolicy` share. Never ship server PIN hashes to devices. OFF-04b (user decisions 2026-10-16, offline-write-brief §6.9/§12/§18.4, read-layer-brief §3.4): an **owner's or manager's own device** in the apps sells offline too (`$lib/offline/device.svelte.ts` picks the shared pairing, else the person's registered device when they are MANAGER+ there; the grant request sends `{ businessId }` and the API requires the native `x-ocopus-client` header; STAFF personal devices stay read-only), and MANAGER+ devices keep today's business figures (class B with `persistFor: 'manager'`: owner today/approvals/alerts/outlets, analytics home/overview, payments list/summary; `mayPersistFor` gates every read and write on the reconciled role). Offline is one state (`$lib/offline/status.svelte.ts`: cold start or `reachability`): one banner, and the tenant layout's `setOfflineView` turns every `ErrorState` into the neutral "Not saved on this device yet"; `SectionView` shows saved data under "Saved 10:42". Never let an error hide saved data (`error && !data`). Unsent offline work is added onto saved figures with client-core `localDayFigures`/`overlay*`/`localSeats` (`useLocalFigures`), counting only what the server doesn't hold; the outbox invalidates those families after sync so nothing is counted twice. LAN-01 (offline-write-brief §10.8): one shared **Windows** device per business can be the outlet hub (Settings › Devices, `POST|DELETE …/devices/:id/hub`, MANAGER+). In the Windows app on a shared device, `$lib/hub/hub.svelte.ts` follows the hub (or serves, on the hub PC); the outbox sends through it first (`createHubFirstTransport`, falling back to direct with the same bytes) and `useOrdersLive` hears its relayed order/KDS events (each delivered once, `orderEventKey`). It's a no-op with no hub; the browser never talks to the hub. The hub forwards tills' commands to `…/sync/commands` with `via: <hub device id>`; the API checks each command with its capturing device's key and dedupes by command id (`sync_commands.via_device_id`). Trust is `GET …/devices/keys` (shared devices' public keys, revoked and hub flags); the hub reads the change feed with `view=staff`. The store's `hub.*` statements (v3) are the Rust hub's only: `store_run`/`store_batch` refuse them from the page.
- API types and client come from `packages/contract` (generated from the API's OpenAPI); zod schemas from `packages/validation`. Don't hand-write request/response types.
- Roles, permissions, business types, feature registry, statuses: import from `packages/domain`; don't copy literals.
- Deploy: `@sveltejs/adapter-node` in Docker (Node 24).
- Package dependency direction: `domain` ← `validation` ← `contract` ← `client-core` ← `ui` ← `apps/web` (PRD 00 §14). ESLint enforces it: `ui` can't import `client-core`/`contract`; `client-core`'s core entry can't import Svelte (only `src/svelte/**`); `apps/web` can't import `bits-ui` or `@tanstack/query-core` directly, and can't write `/api/…` string literals.
- Route groups (PRD 00 §5.1): `(public)` never reads a session; `(auth)` bounces signed-in users; `(protected)` loads the staff session in its `+layout.ts` (no session → `/login?returnTo=`; API unreachable → retry screen, never `/login`).
- **Staff loads are universal (TAURI-02).** Every load under `(auth)` and `(protected)` is a `+layout.ts` / `+page.ts` calling the API through client-core with `loadApi(event)` (`$lib/load/api.ts`): on the web it runs on the server for the first request and in the browser after that; in the SPA build only in the browser. During SSR it calls the page's own origin (`/api/…`) and `handleFetch` (`hooks.server.ts`, `$lib/server/load-fetch.ts`) forwards exactly those requests to `API_ORIGIN` with only the caller's cookie and address, strips the session token from `get-session` before it is inlined, and paints the business palette. **Never add a `+page.server.ts` / `+layout.server.ts` under `(auth)` or `(protected)`:** `scripts/spa-routes.mjs` fails the web and SPA builds. `(public)` and `(store)` keep their server loads (web only). The capability readers live in `$lib/access/` (universal).
- **Two build targets** (tauri-offline-brief §3.1): `KIT_TARGET=spa` (`build:spa`) builds the staff routes with adapter-static, `ssr = false`, from a filtered copy of `src/routes` without `(public)` (bar `/maintenance` and `/credits`), `(store)` and the web endpoints. When its API is cross-origin it authenticates with the TAURI-03 device-bound bearer session (`$lib/session/transport.ts`, client-core `createBearerTransport`; token, key and device id behind `SessionTokenStore` / `DeviceKeyStore` / `DeviceIdStore`, in the Android app the Android Keystore via `@ocopus/capacitor-device` (`keystoreStores`, chosen at runtime by `detectRuntime()`, plugin chunk lazy-loaded), in the Windows app Credential Manager + a CNG key through our own Tauri commands (`$lib/native/tauri`, TAURI-04), in a plain browser web storage + IndexedDB). `PUBLIC_DISTRIBUTION` (`web|play|appstore|sideload`) is baked in at build time (`$lib/platform.ts`); store builds hiding purchase UI is NAT-07. The web build never keeps a token (FND-FR-104).
- Tenant routes are `/[business]/[slug]/…`: the layout loads `GET /business/slug/:slug/context`, 308-redirects a wrong type segment, renders one screen per §3.2 outcome, then reads the caller's evaluated capability set from `GET /business/:businessId/capabilities` (TAURI-01) and builds the nav from `NAV_ITEMS` filtered by it (`resolveNavFrom`). Sidebar, bottom nav and More sheet render that one list. Add a nav entry in `packages/domain/src/nav.ts`, pointing at the API route the page depends on (it becomes the `nav.<id>` capability automatically).
- **Capabilities are evaluated on the API, never in a client.** `packages/domain/src/ui-capabilities.ts` maps each UI capability id (`pos.sell`, `orders.approve`, …) to the route check behind it; the API evaluates it per caller with `can()` over the generated manifest. The `$lib/access/*-access.ts` files only read the returned set (`uiCapabilities(set)`). To gate a new control, add an id there, then read it. `apps/web` imports `@ocopus/domain/browser` (ESLint enforces it; it has no manifest, `can()` or the UI capability map), and `scripts/check-client-bundle.mjs` fails the web build if the manifest reaches a client chunk. `src/lib/access/capability-parity.test.ts` snapshots every persona's nav and access flags: a diff there is a behaviour change.

### Web UI conventions (MUST follow)

These are enforced in review; new UI that violates them will be sent back. Source: PRD 00 §13.

- **Use `packages/ui` components, never raw HTML controls.** `packages/ui` is our own component library on **Bits UI** headless primitives — there is **no shadcn**. `apps/web` never uses raw `<button>`, `<input>`, `<select>`, `<textarea>`, `<dialog>` or a raw `<label>` + control pair: use `Button`/`IconButton`, `Input`/`NumberInput`/`MoneyInput`/`Checkbox`/`Switch`, `Select`/`NativeSelect`/`Combobox`, `Textarea`, `Dialog`/`AlertDialog`/`Sheet`, and `Field` (Label, Description, Error). A missing primitive is added to `packages/ui` (with a story, unit test and axe test), not hand-rolled in the app.
- **Design tokens only — no hardcoded colours.** Semantic tokens from the Tailwind v4 `@theme`: `background`/`card`/`muted`/`border`/`foreground` (greys), `primary` (brand), `destructive`/`success`/`warning`/`info` (status). Never `bg-gray-*`/`text-gray-*` or raw-hex utilities (`bg-[#…]`). Categorical accents only with full `dark:` pairs. Tokens live in `packages/ui/src/styles.css` (plus `*-soft` status pairs, `sidebar`, `chart-1..8`, and `scrim` for the backdrop behind every modal surface). The `ocopus-guards` bin (`packages/config/guards/web-conventions.mjs`) runs first in `lint` for `apps/web` (`--raw-controls --tokens`) and `packages/ui` (`--tokens`) and fails on a violation.
- **Icons: Solar via the `packages/ui` Icon registry; no Lucide.** Use `<Icon name="…">` from `@ocopus/ui` with a semantic name from `packages/ui/src/icons/registry.ts`: `linear` for chrome, `variant="duotone"` for emphasis, sizes 16/20/24, `currentColor`. To add an icon, add it to the registry and run `pnpm --filter @ocopus/ui icons:generate`. Solar is CC BY 4.0 (`THIRD_PARTY_NOTICES.md`, `/credits`). The guards fail on Lucide imports.
- **Minimal cards.** Don't wrap sections, form groups, list items or stats in bordered/shadowed boxes by default. Group with whitespace and a clear type hierarchy, separate list rows and sections with hairline dividers (`border-b` / `divide-y`), and render business lists and similar collections as plain rows or tables on one page surface. Settings-style forms are label/description columns with dividers, not stacked cards. A card (`Card`, radio card) is only for an object that is genuinely discrete, selectable or draggable; never a card inside a card. See `docs/frontend/design/auth-onboarding.md` §5a.
- **Dialogs are drawers on phones and tablets.** `Dialog.Content` and `ConfirmDialog` render as a bottom drawer when the viewport is under 1024 px **or** the primary pointer is coarse (so a landscape iPad at 1180 px gets one too), and as a centred dialog on desktop with a mouse. It's CSS only (`drawer:` / `dialog-drawer:` variants in `packages/ui/src/styles.css`, surface in `packages/ui/src/dialog/surface.ts`). Size the desktop dialog with `max-w-*`/`w-*`; don't add `max-sm:` full-screen overrides, fixed widths or `min-w-*` that can push a dialog sideways. Neither mode may scroll horizontally (`tests/screens/dialogs.shots.ts` checks every main dialog at 375–1920 px).
- **Images** render through `Img` (or `ItemTile`/`Avatar`) from `packages/ui` with `cloudImage(src, preset)` from `$lib/media/image` (read-layer-brief §7.2): our Cloudinary photos then load at the screen's preset size (`thumb`, `tile`, `hero`, `logo`, `avatar`, `print`, `floor`; strings in `@ocopus/domain` `IMAGE_PRESETS`) with `srcset` and a fallback to the original. Never put a stored `secure_url` straight into an `<img>`. A new preset string must be allow-listed for Cloudinary strict transformations first (`tools/cloudinary/allow-presets.mjs`).
- **Loading states** use the structure-mirroring `Skeleton`/`Shimmer` from `packages/ui`, inside a `Section` boundary — never hand-rolled `animate-pulse` bars, and never `.catch(() => empty)`.
- **Accessibility**: WCAG 2.2 AA, keyboard-operable flows, touch targets ≥ 44px (POS/KDS ≥ 48px).

## Critical Patterns

Paths below are relative to `apps/api` unless stated.

- **Module imports**: Always import from barrel `index.ts` — `import { X } from 'src/modules/feature'`, not from `.service.ts` directly
- **New modules**: Create in `src/modules/{feature}/` with `module.ts`, `service.ts`, `controller.ts`, `index.ts`, and optional `config/`, `interfaces/` subdirectories
- **Shared utilities**: Go in `src/lib/`, never in `src/modules/` or `src/` root
- **Prisma queries**: Must always include `restaurantId` filter for tenant isolation (security requirement)
- **Permissions**: Check against the generic resource names in `roles.constants.ts` (`operations:*`, `catalog:*`, …), never hardcoded business-specific terms. Use `getResourceLabel()` only when rendering those resources to a user
- **Error handling**: Use NestJS built-in exceptions (`BadRequestException`, `ForbiddenException`, etc.) — let exception filters handle HTTP responses
- **Webhook idempotency**: Dodo webhooks are deduplicated via `WebhookEvent` table
- **Feature gating**: To gate a business-scoped endpoint behind a toggleable feature, use `@RequireBusinessFeature('<slug>')` (from `src/lib/common`) with a slug that exists in `src/modules/business/config/feature-registry.ts`. Enforcement is **live** — the global `FeatureAccessGuard` 403s (`FEATURE_DISABLED`) when the business hasn't enabled it. A slug not in the registry is a permanent 403. Plan-tier gating (`@RequireFeature` + `SubscriptionGuard`) is a separate, older path.
- **Money-path changes** (order/payment/pricing/inventory): must ship with unit tests; re-validate prices server-side (never trust client amounts); record side-effects inside the order-creation transaction.
- **Tax point and invoice numbers (OFF-05a, offline-write-brief §7.4a)**: an order is invoiced (numbered, `invoicedAt`) by the payment that settles it, in the series of the FY it is issued in (business time zone); invoice numbers are compact from launch (`INV2627/000123`, `COMPACT_INVOICE_FORMAT_FROM = null`). A sale a device took offline is invoiced at sync, but `orders.supplied_at` (the earliest offline payment capture, stamped with the invoice) is its time of supply. Anything that buckets sales or GST by period uses the tax point `COALESCE(supplied_at, invoiced_at, created_at)` through `INVOICE_TIME_SQL` / `invoiceWindowSql` / `invoiceWindowWhere`; never filter on `invoiced_at` alone. Spread `supplyTimeStamp()` beside `invoicedAtStamp()` in any new path that settles an order.
- **Offline tenders and verification (OFF-06, offline-write-brief §8.5)**: offline a till records cash, a card on a standalone terminal (`payments.verification = manual`; last 4 + approval code only, never more card data) or UPI on a static QR (`unverified`). A `disputed` UPI payment (Payments › UPI to verify) holds nothing toward its order (`paymentBreakdown`), so the balance is a receivable again (`partial`); never cancel the invoice or issue a credit note for it. Anything that sums money received must skip `verification = 'disputed'`. Cash taken offline goes to the drawer session open at capture (`CashDrawerService.recordOfflineCash`; a closed one gets it as `late` cash and its variance is recomputed).
- **End-customer PII**: the `EndCustomer` identity domain stores PII (phone, addresses) in plaintext today; the per-restaurant `Customer` model uses field-level AES-256-GCM + a blind index. Match the domain you're in; don't introduce plaintext PII into the encrypted `Customer` path. **Anything that copies `Customer` data elsewhere must encrypt it too** — the assistant transcript does this in `agent/agent-message-parts.ts`, which encrypts tool `input`/`output` in `agent_messages.parts` while leaving text parts readable because message search matches on them.
- **Migrations under dev-DB drift**: `prisma migrate dev` wants to **reset** the local DB (drift). Do NOT reset. Hand-author `apps/api/prisma/migrations/<ts>_<name>/migration.sql`, then from `apps/api`: `pnpm exec prisma generate` (types), `pnpm exec prisma db execute --file …` (apply), and `pnpm exec prisma migrate resolve --applied <name>` (record). Migrations are authored but **not** applied to staging/prod here — call that out in the PR.
- **One lockfile**: `pnpm-lock.yaml` only. Don't add `package-lock.json` or `bun.lock` anywhere.

## How to contribute

See **`docs/CODEBASE-GUIDE.md`** for the end-to-end guide and **`docs/MONOREPO-PLAN.md`** for the repo layout and phases. Branch flow is feature → `dev` → `main`, one PR per change across apps and packages (no submodules). Every PR passes `pnpm install --frozen-lockfile` and `pnpm turbo run typecheck test build`, with per-file lint on what you touched. Dependency policy, security overrides and the packages held back on purpose are in **`docs/DEPENDENCIES.md`**.

## Claude Code tooling

**`.claude/README.md`** documents the project-scoped agents and skills. There are **no hooks**, so nothing blocks these footguns. Follow them yourself:

- Never run `prisma migrate dev` or `migrate reset`: it would reset the drifted dev DB.
- Never kill the dev servers.
- Never autofix lint across the API (`lint:fix` from the root, through turbo or `--filter api`, or `eslint --fix` over `src`). It strips Prisma-required `as object` assertions and breaks `tsc`. Plain `lint` is check-only.
- The repo is LF; watch for whole-file CRLF diffs.
- Run the auditor agents (UI conventions, tenant scope, PII) on a diff instead of relying on edit-time checks.
- **Specialist agents** — `tenant-isolation-auditor`, `money-path-reviewer`, `pii-boundary-auditor`, `ui-convention-enforcer`, `api-contract-checker`, `backend-module-scaffolder`, `prisma-migration-author`, `test-author`.
- **Skills** — `verify-changes`, `add-backend-module`, `add-frontend-feature`, `prisma-migration`, `feature-gating`, `ship-pr`, `pii-and-compliance`, `currency-and-time`.
