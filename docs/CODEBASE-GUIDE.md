# Codebase Guide — how things should be done

This is the contributor's guide for the RestaurantPro platform: the repo layout, the
conventions that keep the code coherent, and step-by-step recipes for adding backend and
frontend features the right way. It complements `CLAUDE.md` (the quick-reference rules) with
the *why* and the *how*.

> If you change a convention here, update `CLAUDE.md` too — they must not drift.

---

## 1. Repository layout

```
ocopus/                    outer git repo — docs + gitlinks to backend/frontend
├── backend/               NestJS 11 + Prisma + PostgreSQL  (its own git repo)
├── frontend/              SvelteKit 2 + Svelte 5 + Tailwind v4  (its own git repo)
└── docs/                  architecture, audits, plans, this guide
```

- **`backend/` and `frontend/` are independent git repositories** (the outer repo tracks them
  as gitlinks — there is no `.gitmodules`). Commit backend changes in `backend/`, frontend in
  `frontend/`, and docs in the outer repo. A single feature usually means **two PRs** (one per
  repo) plus optional doc commits in the outer repo.
- Never bump the outer-repo gitlink to an unmerged feature-branch SHA.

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

### Multi-tenancy & guards (security-critical)
Three global guards run in order: `AuthGuard` → `RolesGuard` → `BusinessAccessGuard`
(+ `FeatureAccessGuard`). For business-scoped routes:
- Every Prisma query **must** filter by `restaurantId` (tenant isolation). There is also a
  defense-in-depth Prisma extension, but the explicit filter is required.
- Gate by role with `@BusinessRoles(...)` and by permission with `@RequirePermission(...)`.
- `BusinessAccessGuard` resolves membership and attaches `req.businessUser` (role, permissions,
  and `restaurant.enabledFeatures`).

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
3. `npx prisma generate` — regenerates the client types (reads the schema, not the DB).
4. `npx prisma db execute --file <migration.sql> --schema prisma/schema.prisma` — applies the
   additive change locally.
5. `npx prisma migrate resolve --applied <name>` — records it so `migrate deploy` won't re-run.

Migrations are authored + applied to **local dev only** here; **call out in the PR that
staging/prod still need `prisma migrate deploy`.**

### Testing
- `npx jest path/to/file.spec.ts` for one file; `npm run test` for all.
- Mock `PrismaService` with `jest.fn()`s. For services that use `$transaction`, mock it to run
  both the callback form (`cb(prismaMock)`) and the array form (`Promise.all(arg)`).
- The only expected standing failure is `app.controller.spec.ts` (a pre-existing ESM-parse
  issue) — everything else must pass.

### Per-PR checklist (backend)
`npx tsc --noEmit` clean · `npx jest <touched>` green · `npx prettier --write` + `npx eslint`
on touched files (the repo has pre-existing lint debt — don't add new categories; match the
file's existing style).

## 4. Frontend (SvelteKit + Svelte 5 runes)

### Structure
- File-based routes under `src/routes/` with groups `(auth)`, `(public)`, `(protected)`, and
  business-scoped `(protected)/[business]/[slug]/`.
- Typed API clients in `src/lib/api/` (one module per backend feature).
- Domain components in `src/lib/components/{feature}/`; shared shadcn primitives in
  `src/lib/components/ui/`.
- Svelte 5 runes: `$state`, `$derived`, `$props`, `$effect`, `{#snippet}` / `{@render}`.

### UI conventions (enforced — see CLAUDE.md)
- **shadcn components, never raw HTML controls**: `Button` (not `<button>`), `Input`/`Textarea`
  (not `<input>`/`<textarea>`), `Checkbox`, `Select`/`NativeSelect`, and `Field.Field` +
  `Field.Label` for labelled fields (not raw `<label>`). Canonical form example:
  `src/lib/components/business-setup/business-essentials-step.svelte`.
- **Design tokens only**: greys → `background`/`card`/`muted`/`border`/`foreground`; brand →
  `primary`; status → `destructive`/`success`/`warning`. No `bg-gray-*` / raw hex. Categorical
  blue/amber accents only with full `dark:` pairs. `scripts/check-design-tokens.mjs` (in
  `npm run lint`) fails the build otherwise.
- **Loading**: structure-aware `<Shimmer>` or `Skeleton`, rendered over `placeholder*` data.

### API clients
Follow the `src/lib/api/customer-me.ts` shape: exported types + thin functions using
`getApiClient()` / `createApiClient({ fetch })`, one per endpoint.

### Per-PR checklist (frontend)
`npm run check` adds **0 new** svelte-check errors (there's a known baseline of pre-existing
errors — compare counts) · `npm run lint:tokens` passes · `npx prettier --write` on touched
files (watch the CRLF gotcha: this environment writes CRLF but the repo is LF — always run
prettier after editing).

## 5. Recipe — add a feature end to end

Example: a new business-scoped, toggleable feature ("promos").

**Backend**
1. `git checkout dev && git checkout -b feat/promos`.
2. Add model(s) + back-relation to `schema.prisma`; hand-author the migration (§3).
3. Create `src/modules/promo/` (module, service, controller, dto, index); register in
   `app.module.ts`.
4. Service holds the logic + validation; controller is thin, `@BusinessRoles(...)`-guarded.
   If it should be toggleable, add the slug to `feature-registry.ts` and
   `@RequireBusinessFeature('promos')`.
5. Write `*.spec.ts` for the service. `tsc` + jest + prettier + eslint. Commit, push, open PR
   → `dev`. Note any unapplied migration in the PR.

**Frontend**
6. `git checkout dev && git checkout -b feat/promos` (independent files where possible).
7. Add the API client in `src/lib/api/`.
8. Build UI from shadcn primitives + tokens + Shimmer. `npm run check` (0 new errors) +
   `lint:tokens` + prettier. Commit, push, open PR → `dev`.

## 6. Gotchas seen in practice
- **Stale `.git/index.lock`** appears in these repos (editor git poller). If it's 0 bytes and
  minutes-to-hours old with no live commit, it's safe to `rm -f .git/index.lock` and retry.
- Verify the current branch with `git rev-parse --abbrev-ref HEAD` — don't trust a stale
  session snapshot.
- When basing a frontend feature on `dev`, remember which design tokens exist on `dev` vs an
  unmerged UI branch; using a token that only exists on the other branch renders as no colour.
