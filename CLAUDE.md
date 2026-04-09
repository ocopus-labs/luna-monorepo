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
