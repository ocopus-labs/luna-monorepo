# Monorepo plan (draft for approval)

**Goal:** one pnpm + Turborepo repo holding the backend, the rebuilt frontend, the marketing site and the shared packages. Constants, types, validation and client state are defined once and enforced across apps, which removes the drift that caused much of what the audit found (FE-01..11, the hand-copied roles and statuses, `check-business-types.mjs`). The new frontend is built against the PRDs in `docs/frontend/prd/`. Launch waits for it.

## 1. Target layout

```
ocopus/
├─ apps/
│  ├─ api/          NestJS backend (moved from backend/, with history)
│  ├─ web/          new SvelteKit 2 + Svelte 5 app (built from the PRDs)
│  └─ marketing/    Astro site (moved from marketing-landing/)
├─ packages/
│  ├─ domain/       constants and enums: roles, permissions, business types, feature registry,
│  │                statuses, payment methods, error-code registry, capability manifest
│  ├─ contract/     generated API types + typed client (from the backend's OpenAPI)
│  ├─ validation/   zod schemas: generated from the contract, plus hand-written refinements
│  ├─ client-core/  framework-agnostic state: API client, query layer, socket manager,
│  │                offline queue, cart/quote, capability resolver, formatting;
│  │                Svelte 5 rune bindings under the client-core/svelte subpath
│  ├─ ui/           our own components on Bits UI, Tailwind v4 tokens, Storybook, a11y tests
│  └─ config/       shared tsconfig, ESLint flat config, Prettier
├─ tools/           generators: OpenAPI export, capability manifest, route inventory
├─ docs/            existing docs (api-audit, frontend, PRDs, …)
├─ .claude/         agents and skills (hooks removed 2026-10-06)
├─ pnpm-workspace.yaml · turbo.json · package.json · .nvmrc · .gitattributes
└─ .github/workflows/ci.yml
```

## 2. Key technical decisions

| Topic | Decision | Why |
|---|---|---|
| Node | **Node 24 LTS** pinned in `.nvmrc`, `engines` and Docker base | Dependencies need ≥22.22.1 (Docker blocker D2). Local is already 24.18. |
| Package manager | **pnpm 10** (installed), `packageManager` field, one `pnpm-lock.yaml` | Replaces 3 drifting lockfiles (D1). |
| Task runner | **Turborepo**: `build`, `typecheck`, `lint`, `test`, `db:generate`, `contract:generate`; cached and affected-only in CI | |
| API contract (Q64) | **OpenAPI generated from Nest.** The `@nestjs/swagger` CLI plugin infers the schema from the existing class-validator DTOs (with the SWC metadata generator). `openapi-typescript` and `openapi-fetch` produce `packages/contract`. zod schemas are generated from the same spec into `packages/validation`. **CI fails if generated files are out of date.** | No rewrite of 126 DTOs before launch. The backend stays the single source of truth, and drift becomes a build error. Moving DTOs to zod-first (`nestjs-zod`) remains possible later. |
| Capability manifest | A `tools/` generator (ts-morph, AST-based) reads `@BusinessRoles`, `@Roles`, `@RequireBusinessFeature` and `@RequireFeature` per route. It writes `packages/domain/generated/capabilities.json`, which the web app's routing, nav and actions consume. | Replaces the ~77 hardcoded role literals; UI gates match the backend by construction (GAPS gating rows). |
| Data fetching | **TanStack Query** (`@tanstack/query-core` in client-core, Svelte 5 adapter in web). **No shared GET cache**: per-query keys, real invalidation, polling that bypasses stale data. | Fixes the 30 s cache and the dead `invalidate()` keys (GAPS data-freshness rows). |
| Internal package builds | `domain`, `validation` and `contract` are built with **tsup** to CJS + ESM, because the Nest/SWC CJS API consumes them. `client-core` and `ui` are source-only TS/Svelte packages that Vite compiles. | |
| Backend lint | Separate `lint` (check) and `lint:fix` scripts, so turbo and CI never run `--fix`. | Removes the "`--fix` breaks Prisma `as object` casts" footgun at the source. |
| Web deploy | `@sveltejs/adapter-node` in Docker (Node 24). | One runtime for all apps; Bun's adapter and stale `bun.lock` go away. |
| API deploy | Root-context `apps/api/Dockerfile` using `turbo prune api --docker` → `pnpm install --frozen-lockfile` → `prisma generate` → `nest build` → `pnpm deploy --prod`. Fixes D1–D4: lockfile, Node 24, `node dist/main`, `.swcrc` copied, seed compiled. | |

## 3. History and repositories

- **Base the monorepo on the `ocopus-labs/backend` repo** and rename it on GitHub to `ocopus` (decision below). Its history, issues and PRs stay intact. The backend's files move into `apps/api/` with `git mv`, so `git log --follow` keeps working.
- **Docs and Claude tooling:** the parent `D:\ocopus` repo (local only, no remote) is merged in with `--allow-unrelated-histories`, keeping its commits. The untracked `.claude/`, `AGENTS.md`, `README.md` and docs are committed properly. The audit found `.claude/` was never committed.
- **Marketing:** `marketing-landing/` (local, 3 commits) is merged in under `apps/marketing/` with its history.
- **Old frontend (decided: archive only):** archive `ocopus-labs/frontend` read-only on GitHub. The `docs/frontend/current/` docs cite its paths as `ocopus-labs/frontend@b6504fd:<path>`. There's no snapshot in the monorepo.
- **Product scope (decided):** launch is restaurant-only (restaurant, cafe, bar, food truck). The backend keeps every vertical. The web app hides the deferred ones through the launch config in `packages/domain`. A future vertical can be a separate `apps/<vertical>-web` sharing the same packages, which keeps verticals "minimal and separate" while sharing the core.
- **Product name (decided 2026-10-13):** the product is **Luna**, made by **Ocopus Labs** (the company). It lives in `packages/brand` (`BRAND = BRANDS.luna`, with `name` and `company`); the web app, the marketing site and the PWA manifest read it, and the API mirrors it in `apps/api/src/lib/branding/brand.ts`. The shortlist candidates (Orvia / Menova) are dropped and stay guarded. The domain is still open: the brand's URLs and emails are `example.in` placeholders (`TODO(domain)`), overridden per deploy by env. The repo is `ocopus`; the `@ocopus/*` scope and other company-scoped internal identifiers stay.
- **Ordering:** the fix branch is merged into `dev` (PR in the backend repo) before the move, so the monorepo starts from reviewed code.

## 4. Phases

| # | Phase | Work | Done when |
|---|---|---|---|
| P0 | Prep | PR `fix/pre-launch-audit` → `dev` in backend and frontend. Discard the uncommitted salon work and the abandoned POS edits in the old frontend (decided; the exact file list is shown before discarding). Freeze merges during the move. | Both repos clean, fix branch merged |
| P1 | Skeleton | Root `package.json`, `pnpm-workspace.yaml`, `turbo.json`, `packages/config`, `.nvmrc`, `.gitattributes` (LF; `pnpm-lock.yaml` marked generated), `core.longpaths`, CI workflow. | `pnpm install` and `turbo run typecheck` on an empty workspace pass on Windows and CI |
| P2 | API move | `git mv` the backend into `apps/api`. Switch to pnpm (translate npm `overrides`, `onlyBuiltDependencies`). Replace `postinstall` with a `db:generate` turbo task. Fix Jest's `transformIgnorePatterns` for the `.pnpm/` layout. New Dockerfile (D1–D4). | Full test suite (2022+) green, `tsc` clean, **Docker image builds and boots** against a real Postgres and Redis (`/health/ready` ok) |
| P3 | Other repos | Merge in parent docs and tooling, and `apps/marketing`. Archive `ocopus-labs/frontend`. | `turbo run build --filter=marketing` passes |
| P4 | Shared packages | `domain`: move constants from the backend, which then imports them (parity tests replace `check-business-types.mjs`). Central error-code registry. Capability manifest generator. OpenAPI export → `contract` → `validation` generation, with the drift check in CI. `client-core` and `ui` skeletons, plus Storybook with axe. | Backend tests green using `@ocopus/domain`; generated contract committed; CI drift check fails on a deliberate DTO change |
| P5 | Tooling | Update `.claude` hooks (`/apps/api/src/`, `/apps/web/src/` gates; guard-footguns aware of pnpm and turbo), agents, skills (rewrite `ship-pr` for the single repo) and `CLAUDE.md`. Script the `backend/` → `apps/api/` updates across docs. `current/` docs keep `frontend/…` paths, read as `ocopus-labs/frontend@b6504fd`, with a note in `docs/frontend/README.md`. | Hooks fire on test edits in the new paths; `CLAUDE.md` matches the repo |
| P6 | Web foundations | `apps/web` scaffold implementing PRD 00: app shell, anonymous allowlist, staff vs customer auth, capability map, data layer, error-code handling, money/idempotency helpers, socket manager, logout hygiene; `ui` primitives. | Foundations release criteria (PRD 00 §24) pass |
| P7 | Web areas | Built area by area against the PRDs: auth/onboarding → POS/orders/KDS → online ordering → catalog/inventory → finance/analytics → team/appointments → settings → franchise/admin → public. Backend dependencies (BE-xx) are scheduled alongside. A separate build plan follows once P6 is in. | Each PRD's §12 release criteria |

The P0–P5 restructure is mechanical, and nothing changes behaviour. It's verified by the full test suite, a real Docker boot and CI.

## 5. Verification per phase

- `pnpm install --frozen-lockfile` from a clean clone, on Windows and Linux CI.
- `turbo run typecheck lint test build`: all green, with the cache working.
- The API Docker image builds from the repo root and boots: migrations run, `/health/live` and `/health/ready` respond, and one authenticated request succeeds.
- Contract drift check: change a DTO, the CI step fails, regenerate, CI passes.
- Hooks: a scripted edit in `apps/api/src` triggers tenant-scope and PII checks; one in `apps/web/src` triggers the UI-convention check.

## 6. Risks

| Risk | Mitigation |
|---|---|
| Windows long paths under `node_modules/.pnpm` | `core.longpaths=true`; enable LongPathsEnabled; CI on Linux too |
| `prisma generate` fails while the API is running (DLL lock) | Run `db:generate` as a turbo task rather than `postinstall`, documented |
| ESM-only dependencies in Jest under pnpm (better-auth, ai, …) | Update `transformIgnorePatterns` for `.pnpm`; covered by the P2 gate |
| Swagger plugin with SWC | Use `PluginMetadataGenerator`; P4 gate checks the generated spec covers all 498 routes |
| Coolify build configuration | Point it at the repo root with `apps/api/Dockerfile`; staging first |
| Uncommitted work in the old frontend | Decided: discard at P0 after showing the file list; the old repo is archived |
