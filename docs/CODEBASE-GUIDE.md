# Codebase Guide — how things should be done

This is the contributor's guide for the ocopus monorepo: the repo layout, the
conventions that keep the code coherent, and step-by-step recipes for adding backend and
frontend features the right way. It complements `CLAUDE.md` (the quick-reference rules) with
the *why* and the *how*.

> If you change a convention here, update `CLAUDE.md` too — they must not drift.

---

## 1. Repository layout

```
ocopus/                    one git repo — pnpm workspaces + Turborepo (Node 24, pnpm 10)
├── apps/
│   ├── api/               NestJS 11 + Prisma + PostgreSQL  (package `api`)
│   ├── web/               new SvelteKit 2 + Svelte 5 app, built from docs/frontend/prd (planned)
│   └── marketing/         Astro static marketing site  (package `marketing`)
├── packages/              config today; domain, contract, validation, client-core, ui planned
├── docs/                  architecture, audits, plans, PRDs, this guide
└── .claude/               Claude Code agents and skills
```

- **Everything is one repository** (see `docs/MONOREPO-PLAN.md`). A feature that touches the
  API, the web app and docs is **one branch and one PR**; there are no submodules or gitlinks.
- The old SvelteKit frontend is archived (`ocopus-labs/frontend`); `docs/frontend/current/`
  documents it at `b6504fd`. It is not in this repo.
- Run tasks from the root: `pnpm turbo run typecheck test build`, or one workspace with
  `pnpm --filter api <script>`.

## 2. Branch & PR flow

`feature → dev → main`

- Branch every change off **`dev`** (the integration branch), name it `feat/…`, `fix/…`,
  `chore/…`, or `docs/…`.
- Open the PR against **`dev`**. `main` is production and lags behind.
- Keep unrelated features on **separate branches off `dev`** so they merge in any order. If a
  feature genuinely depends on another unmerged PR (e.g. it needs new design tokens), either
  base it on that branch and note the dependency, or merge the dependency first.
- Merge with a merge commit (`gh pr merge <n> --merge`), matching the existing history.
- End commit messages with the `Co-Authored-By:` trailer; end PR bodies with the Claude Code
  footer.

## 3. Backend (NestJS)

### Module structure
- One feature = one folder in `src/modules/{feature}/` with `module.ts`, `service.ts`,
  `controller.ts`, `index.ts` (barrel), and optional `dto/`, `config/`, `interfaces/`.
- **Import from the barrel** (`import { X } from 'src/modules/feature'`), never from
  `.service.ts` directly.
- Shared, non-`@Injectable` utilities live in `src/lib/` — never in `src/modules/` or `src/`.
- Register new modules in `src/app.module.ts`.

### Module layers and boundary lint
Every folder in `apps/api/src/modules/` belongs to one layer, listed in
`apps/api/.dependency-cruiser.cjs` (the config refuses to load if a module is missing):

| Layer | What | May import |
|---|---|---|
| `platform` | tenancy, identity, the SaaS's own billing, infra, messaging, devices/sync, compliance | platform, commerce |
| `commerce` | selling anything: catalog, orders, payments, tax, inventory, customers, loyalty, reports | platform, commerce |
| `pack-restaurant` | aggregator, delivery, floor-plan, kitchen-station, qr, reservation, service-request, table, waitlist | platform, commerce, itself |
| `pack-salon` | appointment, online-booking, resource, commission | platform, commerce, itself |

Rules: `core-imports-pack` (platform/commerce must not import a pack; invert with an event or
hook instead), `pack-*-imports-other-pack`, and `no-deep-module-import` /
`no-deep-module-import-from-shared` (outside module `x`, import `src/modules/x` (its
`index.ts`) only, never `src/modules/x/<file>`). Spec and e2e files are not checked.

- `pnpm --filter api boundaries` (CI step "API module boundaries", turbo task `boundaries`,
  ~10 s, `apps/api/scripts/boundaries.mjs`) is a ratchet (BND-2). It fails when:
  1. a violation is not in `apps/api/.dependency-cruiser-known-violations.json` (new debt);
  2. a file you changed against the base ref (`BOUNDARIES_BASE_REF`, default `origin/dev`;
     committed, uncommitted and untracked files) imports another module's internals instead of
     its barrel, even if the baseline lists it. Touch a file, clean its imports; untouched legacy
     files are grandfathered;
  3. the baseline lists violations that are gone (stale): run
     `pnpm --filter api boundaries:ratchet` and commit the smaller file;
  4. the baseline has more entries than the base ref's copy.
- New module: add it to one layer in `.dependency-cruiser.cjs`.
- `boundaries:ratchet` rewrites the baseline but refuses while any violation is new, so it can
  only shrink. `--accept-new` overrides that for a deliberate exception (say so in the PR); CI
  still fails if the file grew overall.
- **Each pack boots on its own (BND-3).** `AppModule.forPacks(packs)` is `AppModule` with only
  core plus the listed packs (`restaurant`, `salon`, `retail`; lists in `apps/api/src/app-packs.ts`,
  which `app-packs.spec.ts` checks against the `pack-*` layers). `AppModule` itself stays the
  production boot with every pack. A new pack module goes in a layer **and** in `PACK_MODULES`.
  `apps/api/test/pack-boot.e2e-spec.ts` (CI job `pack-boot`, pos_test only) boots `[]` and each
  pack with Nest's testing module and hits `/health` and core routes: lint can't prove a pack
  boots alone, this does. No pack module may load while its pack is off (strict and required in
  CI since BND-3b). When core needs something from a pack, don't import the pack: define a port
  in `apps/api/src/lib/packs/` and let the pack provide it (`{ provide: TOKEN, useExisting: Impl }`,
  found with `findPackProviders`/`findPackPort`), with a no-op or a refusal when it's absent.
  Examples: `MCP_TOOL_PROVIDERS` (a pack's assistant tools), `GUEST_DELIVERY` (guest checkout's
  delivery), `BOOKING_TABLE_SYNC`, `TABLE_STATS_READER`, `ORDER_LIFECYCLE_HOOKS`.

### Multi-tenancy & guards (security-critical)
Three global guards run in order: `AuthGuard` → `RolesGuard` → `BusinessAccessGuard`
(+ `FeatureAccessGuard`). For business-scoped routes:
- Every Prisma query **must** filter by `businessId` (tenant isolation; column `business_id`, table `businesses` since FND-1b, so raw SQL says `business_id` too). There is also a
  defense-in-depth Prisma extension, but the explicit filter is required.
- **Wire name: `businessId`.** Responses, socket payloads, queue jobs and new routes name the
  tenant `businessId` (a nested business object is `business`). `restaurantId` / `restaurant` is a
  deprecated alias with the same value until **FND-3**: existing response DTOs declare it with
  `@ApiProperty({ deprecated: true })` beside `businessId`, serializers fill both,
  `LegacyBusinessIdInterceptor` adds it on controllers that return Prisma rows, DSR exports carry
  both for one export-format version (`docs/compliance/data-export-format.md`), and queue writers
  spread `tenantJobKeys(businessId)` while workers read `jobBusinessId(data)`. Clients read
  `businessId` (`businessId ?? restaurantId` for data from older servers or saved device copies).
  Never add a new `restaurantId` field. FND-3 (removing the aliases) waits until every device active
  in the last 30 days reports an app version at or above the FND-2 release and 60 days have passed.
- A user-scoped route that carries a business id only as a value (not a tenant scope) takes
  `:businessId` with `@NotBusinessScoped()`, so `BusinessAccessGuard` doesn't resolve a membership;
  its handler must scope every read and write to the session user.
- Gate by role with `@BusinessRoles(...)` and by permission with `@RequirePermission(...)`.
- `BusinessAccessGuard` resolves membership and attaches `req.businessUser` (role, permissions,
  and `business.enabledFeatures`).

### Feature gating (dynamic feature system)
- To make an endpoint toggleable per business, add `@RequireBusinessFeature('<slug>')` from
  `src/lib/common`. The slug **must** exist in
  `src/modules/business/config/feature-registry.ts` (a slug that isn't registered is a
  permanent 403). The global `FeatureAccessGuard` enforces it (`FEATURE_DISABLED`), and there
  is a 7-day grace window that makes disabled extras read-only.
- New businesses are seeded with `getDefaultFeatures(type)`; existing ones were grandfathered.
- This is separate from **plan-tier** gating (`@RequireFeature` + `SubscriptionGuard`), which
  checks the subscription plan, not the per-business toggle.

### Errors
Throw NestJS built-ins (`BadRequestException`, `ForbiddenException`, `NotFoundException`, …)
with customer-friendly messages; let the exception filter shape the HTTP response.

### Events over inline side-effects
Cross-cutting reactions (WebSocket emits, notifications, analytics) hang off the event bus —
e.g. `order.status_changed`. Add an `@OnEvent(...)` listener in the owning module rather than
bloating the service. Listeners must be **non-blocking**: wrap work in try/catch and log
failures; a notification must never break the request that emitted the event.

### Money-path rules
Order / payment / pricing / inventory changes:
- **Always** ship unit tests.
- Re-validate prices **server-side**; never trust client-supplied amounts.
- Record side-effects (redemptions, inventory deduction, loyalty) **inside** the
  order-creation transaction so they commit atomically.

### PII
The `EndCustomer` identity domain (online-ordering customers: phone, saved addresses) is
plaintext today. The per-restaurant `Customer` model uses field-level AES-256-GCM plus a
deterministic blind index for dedup. Stay consistent with the domain you're editing; do not
introduce plaintext PII into the encrypted `Customer` path.

### Migrations (mind the dev-DB drift)
The local dev DB has schema drift, so **`prisma migrate dev` will offer to reset it — never do
that.** Instead:
1. Edit `schema.prisma` (add the model + back-relation).
2. Hand-author `prisma/migrations/<YYYYMMDDHHMMSS>_<name>/migration.sql` (match Prisma's
   generated SQL style — see existing migrations).
3. `pnpm --filter api db:generate` — regenerates the client types (reads the schema, not the
   DB). On Windows it fails while the API dev server holds the query-engine DLL.
4. `pnpm --filter api exec prisma db execute --file <migration.sql> --schema prisma/schema.prisma`
   — applies the additive change locally.
5. `pnpm --filter api exec prisma migrate resolve --applied <name>` — records it so
   `migrate deploy` won't re-run.

Migrations are authored + applied to **local dev only** here; **call out in the PR that
staging/prod still need `prisma migrate deploy`.**

### Testing
- `pnpm --filter api exec jest src/modules/<f>/<file>.spec.ts` for one file;
  `pnpm --filter api test` for all (baseline 124 suites / 2022 tests).
- Mock `PrismaService` with `jest.fn()`s. For services that use `$transaction`, mock it to run
  both the callback form (`cb(prismaMock)`) and the array form (`Promise.all(arg)`).
- The only expected standing failure is `app.controller.spec.ts` (a pre-existing ESM-parse
  issue) — everything else must pass.

### Per-PR checklist (backend)
`pnpm --filter api typecheck` clean · `pnpm --filter api exec jest <touched>` green ·
`pnpm --filter api exec prettier --write` + `pnpm --filter api exec eslint` on touched files
(the API has pre-existing lint debt — don't add new categories; match the file's existing
style). `pnpm --filter api lint` only checks; never run `lint:fix` across the API (its
`--fix` strips Prisma-required `as object` casts and breaks `tsc`).

## 4. Web app (`apps/web`, SvelteKit 2 + Svelte 5 runes) — being rebuilt

The old frontend is archived; the new app is built from the PRDs in `docs/frontend/prd/`
(start with `00-foundations.md`), with `docs/frontend/GAPS.md` as the list of what the old
app got wrong. The packages below are planned for phase P4/P6 and may not exist yet.

### Structure
- Routes, layouts, guards and page composition live in `apps/web`. Business rules don't.
- Shared code lives in packages, in this dependency direction: `domain` ← `validation` ←
  `contract` ← `client-core` ← `ui` ← `apps/web` (PRD 00 §14).
- Roles, permissions, business types, feature registry and statuses come from
  `packages/domain`; API types and the typed client from `packages/contract` (generated from
  the API's OpenAPI); zod schemas from `packages/validation`. Don't hand-copy them.
- Data fetching uses TanStack Query through `packages/client-core` (per-query keys, real
  invalidation, no shared GET cache).
- Svelte 5 runes: `$state`, `$derived`, `$props`, `$effect`, `{#snippet}` / `{@render}`.

### UI conventions (enforced — see CLAUDE.md)
- **`packages/ui` components, never raw HTML controls.** `packages/ui` is our own library on
  Bits UI (no shadcn): `Button` (not `<button>`), `Input`/`Textarea`/`Checkbox`/`Switch`,
  `Select`/`NativeSelect`/`Combobox`, `Dialog`/`Sheet`, and `Field` (Label, Description,
  Error) for labelled fields. Missing primitives are added to `packages/ui` with a story, a
  unit test and an axe test.
- **Design tokens only**: greys → `background`/`card`/`muted`/`border`/`foreground`; brand →
  `primary`; status → `destructive`/`success`/`warning`/`info`. No `bg-gray-*` / raw hex.
  Categorical accents only with full `dark:` pairs. Until `packages/ui` ships its token lint,
  review and the `ui-convention-enforcer` agent enforce this.
- **Loading**: structure-mirroring `Skeleton`/`Shimmer` inside a `Section` boundary.

### Guest pages (storefront customization)
- The owner's settings are `settings.storefront` (versioned section; rules, limits and the
  public projection in `packages/domain/src/storefront.ts`, accent maths in
  `storefront-theme.ts`). API: `apps/api/src/modules/storefront` (Settings › Guest pages,
  cover upload into `storefront-covers/<businessId>/`) and `src/lib/storefront` (the public
  slice inside the online config, table info, tracker and privacy payloads; no extra query).
- Owner text is plain text: the service runs `cleanGuestText` (bidi/control characters out,
  length caps) and the guest pages render it as text nodes. Don't put `@Sanitize()` on that
  controller (it ate "<12") and never render storefront text with `{@html}` or into CSS: the
  theme reaches `<html>` only as numbers and enums (`$lib/store/guest-theme.ts`).
- Guest rendering: `$lib/store/` (`StoreMenuView`, `StoreInfoSheet`, `StoreFooter`); the
  settings screen and its same-origin preview frame: `$lib/settings/guest/` and
  `settings/guest-pages/`. Strings: i18n areas `store` and `settings`.
- Takedown: `POST /admin/businesses/:id/storefront/reset` (`AdminStorefrontController`, super
  admin, reason code, platform audit in the same transaction) clears the cover, announcement,
  about, links and featured title. Owner help: `docs/help/guest-pages.md`. New image presets
  need `tools/cloudinary/allow-presets.mjs --apply` (see `docs/api-audit/PRE-DEPLOY-CHECKS.md` §4).
- E2E: `tests/e2e/guest-customization.spec.ts` (GC2, needs a guest-host server and a second
  server with no guest host), `guest-settings.spec.ts` (GC3), `guest-polish.spec.ts` (GC4).

### Per-PR checklist (web)
`pnpm turbo run typecheck test build --filter=web...` green · per-file eslint and prettier on
touched files (watch the CRLF gotcha: this environment writes CRLF but the repo is LF).

## 5. Recipe — add a feature end to end

Example: a new business-scoped, toggleable feature ("promos"). API and web land in **one
branch and one PR**.

**API**
1. `git checkout dev && git checkout -b feat/promos`.
2. Add model(s) + back-relation to `apps/api/prisma/schema.prisma`; hand-author the
   migration (§3).
3. Create `apps/api/src/modules/promo/` (module, service, controller, dto, index); register
   in `app.module.ts`.
4. Service holds the logic + validation; controller is thin, `@BusinessRoles(...)`-guarded.
   If it should be toggleable, add the slug to `feature-registry.ts` and
   `@RequireBusinessFeature('promos')`.
5. Write `*.spec.ts` for the service. Typecheck + jest + prettier + per-file eslint.

**Web** (same branch)
6. Regenerate the contract once `packages/contract` exists, so the new endpoints are typed.
7. Build the page in `apps/web` against its PRD, from `packages/ui` components + tokens, with
   data through `packages/client-core`.
8. `pnpm turbo run typecheck test build`, commit, and open one PR → `dev`. Note any unapplied
   migration in the PR.

## 6. Gotchas seen in practice
- **Stale `.git/index.lock`** appears in these repos (editor git poller). If it's 0 bytes and
  minutes-to-hours old with no live commit, it's safe to `rm -f .git/index.lock` and retry.
- Verify the current branch with `git rev-parse --abbrev-ref HEAD` — don't trust a stale
  session snapshot.
- When basing a frontend feature on `dev`, remember which design tokens exist on `dev` vs an
  unmerged UI branch; using a token that only exists on the other branch renders as no colour.
