# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## Project Overview

Multi-tenant SaaS POS & billing platform ("RestaurantPro") with separate backend and frontend directories. Designed for restaurants but being generalized to support any business type (salons, gyms, clinics).

## Commands

### Backend (`cd backend`)

| Task | Command |
|------|---------|
| Install deps | `npm install` |
| Dev server (port 3000) | `npm run start:dev` |
| Build | `npm run build` |
| Production | `npm run start:prod` |
| Lint (ESLint + fix) | `npm run lint` |
| Format (Prettier) | `npm run format` |
| Unit tests | `npm run test` |
| Single test file | `npx jest path/to/file.spec.ts` |
| Watch tests | `npm run test:watch` |
| E2E tests | `npm run test:e2e` |
| Coverage | `npm run test:cov` |
| Generate Prisma client | `npx prisma generate` |
| Create migration | `npx prisma migrate dev --name <name>` |
| Deploy migrations | `npx prisma migrate deploy` |
| Seed database | `npm run seed` |
| Docker dev | `docker-compose up --build` |

### Frontend (`cd frontend`)

| Task | Command |
|------|---------|
| Install deps | `npm install` |
| Dev server (Vite, proxies /api to :3000) | `npm run dev` |
| Build | `npm run build` |
| Type check | `npm run check` |
| Lint (Prettier + ESLint) | `npm run lint` |
| Format | `npm run format` |
| E2E tests (Playwright) | `npm run test:e2e` |
| Storybook (port 6006) | `npm run storybook` |

## Architecture

### Backend — NestJS 11 + Prisma + PostgreSQL

- **`src/modules/`** — Feature modules, each with `module.ts`, `controller.ts`, `service.ts`, `index.ts` barrel export
- **`src/lib/`** — Shared utilities (constants, decorators, guards, adapters). No `@Module` or `@Injectable` here
- **`prisma/`** — Schema, migrations, seed script

Key architectural decisions:
- **Body parser disabled globally** in `main.ts` — Better Auth needs raw request access. Raw body capture is set up separately for `/webhook/dodo` (signature verification). JSON/URL-encoded parsing is applied to `/api/**` with 5MB limit.
- **Global API prefix**: `api` (excludes `webhook/dodo`)
- **CORS**: Dynamic origin from `FRONTEND_URL` env var (defaults to `http://localhost:5173`)
- **Auth handler**: Better Auth mounted directly on Express at `/api/auth`, outside NestJS pipeline
- **Multi-tenancy**: All business data scoped by `restaurantId`. Three global guards enforce isolation:
  1. `AuthGuard` — valid session required
  2. `RolesGuard` — checks `@BusinessRoles()` decorator
  3. `BusinessAccessGuard` — verifies membership via `BusinessUser` table, sets `req.businessUser`
- **Role hierarchy**: `SUPER_ADMIN > FRANCHISE_OWNER > BUSINESS_OWNER > MANAGER > STAFF > VIEWER`
- **Rate limiting**: 3-tier throttling (3/1s, 20/10s, 100/60s)
- **Multi-business generalization**: Uses `business-adapter.ts` to map business-specific terms (e.g., "order" for restaurants, "appointment" for salons) to generic permission resources (`operations`, `catalog`, `scheduling`, etc.)

### Frontend — SvelteKit 2 + Svelte 5 (runes) + Tailwind CSS v4

- **`src/routes/`** — SvelteKit file-based routing with route groups: `(auth)`, `(public)`, `(protected)`
- **`src/lib/api/`** — Typed API client modules (one per backend feature)
- **`src/lib/components/ui/`** — shadcn-svelte base components (55+)
- **`src/lib/components/`** — Domain components organized by feature (pos, global, chart, etc.)
- **`src/lib/auth.ts`** — Better Auth client setup

Key architectural decisions:
- **Business-scoped routes**: `(protected)/[business]/[slug]/` — dynamic segments for multi-tenant navigation
- **Production adapter**: `svelte-adapter-bun` (change in `svelte.config.js` for other runtimes)
- **PWA**: Configured via `@vite-pwa/sveltekit` with service worker caching strategies (CacheFirst for fonts, NetworkFirst for API with 5min TTL, NetworkOnly for auth)
- **Code splitting**: Manual chunks for d3/charts, socket.io, @tanstack/table, auth, UI vendors
- **Preprocessors**: vitePreprocess + mdsvex (supports `.svx` files)
- **Check `@ieedan/shadcn-svelte-extras`** before creating new UI components (per Cursor rules)

### Frontend UI conventions (MUST follow)

These are enforced in review; new UI that violates them will be sent back.

- **Use shadcn components, never raw HTML controls.** Interactive/form elements must use the shared `src/lib/components/ui/` primitives:
  - `Button` (`$lib/components/ui/button`) instead of `<button>` — use `variant` (`default`/`outline`/`secondary`/`ghost`/`destructive`) and `size` (`default`/`sm`/`lg`/`icon`/`icon-sm`/…) rather than hand-rolled classes.
  - `Input` / `Textarea` instead of `<input>` / `<textarea>`; `Checkbox` instead of `<input type="checkbox">`; `Select`/`NativeSelect` instead of `<select>`.
  - Labelled fields use `Field.Field` + `Field.Label` (+ `Field.Description`/`Field.Error`) from `$lib/components/ui/field` — never a raw `<label>` + input. See `src/lib/components/business-setup/business-essentials-step.svelte` for the canonical pattern.
  - Before building a new component, check `src/lib/components/ui/` and `@ieedan/shadcn-svelte-extras`.
- **Design tokens only — no hardcoded colours.** Use semantic tokens: `background`/`card`/`muted`/`border`/`foreground` (greys), `primary` (brand), `destructive`/`success`/`warning` (status). Never use `bg-gray-*`/`text-gray-*` or raw-hex utilities (`bg-[#…]`). Categorical accents (blue = delivery/info, amber = loyalty/COD) are allowed **only** with full `dark:` pairs. The `frontend/scripts/check-design-tokens.mjs` guardrail (wired into `npm run lint`) fails the build on grey/hex utilities.
- **Loading states** use the structure-aware `<Shimmer>` (`@shimmer-from-structure/svelte`) or `Skeleton` — render `placeholder*` data while loading so the skeleton mirrors the real layout. Don't hand-roll `animate-pulse` bars.
- **Navigation**: prefer `goto()` from `$app/navigation`; the ordering surface's raw `goto(\`/…\`)` idiom is fine (the `no-navigation-without-resolve` lint rule is pre-existing debt, not enforced).

Environment variables:
- **`PUBLIC_API_BASE`** — Backend API base URL for API client calls
- **`PUBLIC_SUPPORT_EMAIL`** — Support contact address shown in UI
- **`PUBLIC_BACKEND_URL`** — Optional. Public backend origin used to display webhook URLs in payment credentials settings. Leave empty in dev (auto-detects from `window.location`); set to e.g. `https://api.yourdomain.com` in production.

## Critical Patterns

- **Module imports**: Always import from barrel `index.ts` — `import { X } from 'src/modules/feature'`, not from `.service.ts` directly
- **New modules**: Create in `src/modules/{feature}/` with `module.ts`, `service.ts`, `controller.ts`, `index.ts`, and optional `config/`, `interfaces/` subdirectories
- **Shared utilities**: Go in `src/lib/`, never in `src/modules/` or `src/` root
- **Prisma queries**: Must always include `restaurantId` filter for tenant isolation (security requirement)
- **Permissions**: Check against generic resource names via business-adapter, not hardcoded business-specific terms
- **Error handling**: Use NestJS built-in exceptions (`BadRequestException`, `ForbiddenException`, etc.) — let exception filters handle HTTP responses
- **Webhook idempotency**: Dodo webhooks are deduplicated via `WebhookEvent` table
- **Feature gating**: To gate a business-scoped endpoint behind a toggleable feature, use `@RequireBusinessFeature('<slug>')` (from `src/lib/common`) with a slug that exists in `src/modules/business/config/feature-registry.ts`. Enforcement is **live** — the global `FeatureAccessGuard` 403s (`FEATURE_DISABLED`) when the business hasn't enabled it. A slug not in the registry is a permanent 403. Plan-tier gating (`@RequireFeature` + `SubscriptionGuard`) is a separate, older path.
- **Money-path changes** (order/payment/pricing/inventory): must ship with unit tests; re-validate prices server-side (never trust client amounts); record side-effects inside the order-creation transaction.
- **End-customer PII**: the `EndCustomer` identity domain stores PII (phone, addresses) in plaintext today; the per-restaurant `Customer` model uses field-level AES-256-GCM + a blind index. Match the domain you're in; don't introduce plaintext PII into the encrypted `Customer` path.
- **Migrations under dev-DB drift**: `prisma migrate dev` wants to **reset** the local DB (drift). Do NOT reset. Hand-author `prisma/migrations/<ts>_<name>/migration.sql`, then `prisma generate` (types), `prisma db execute --file …` (apply), and `prisma migrate resolve --applied <name>` (record). Migrations are authored but **not** applied to staging/prod here — call that out in the PR.

## How to contribute

See **`docs/CODEBASE-GUIDE.md`** for the full end-to-end guide: repo layout, the feature→`dev`→`main` branch flow, how to add a backend module and a frontend feature the right way, and the verification checklist (tsc/tests/lint/tokens) each PR must pass.
