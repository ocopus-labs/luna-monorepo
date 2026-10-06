---
name: add-frontend-feature
description: Add a page, route, or component to the new SvelteKit web app (apps/web) following this repo's conventions — PRD-driven scope, route classes, the shared packages (domain, contract, client-core, ui), packages/ui primitives on Bits UI, design tokens, and Section/skeleton loading states. Use when building any new web surface or packages/ui component.
---

# Adding a web feature

`apps/web` is a new SvelteKit 2 + Svelte 5 (runes) + Tailwind v4 app, built area by area
from the PRDs in `docs/frontend/prd/` (phases P6/P7 in `docs/MONOREPO-PLAN.md`). The old
frontend is archived (`ocopus-labs/frontend@b6504fd`, documented in
`docs/frontend/current/`) — use it for reference only, never copy its patterns blindly;
`docs/frontend/GAPS.md` lists what it got wrong.

> **Status:** `apps/web` and the `packages/domain`, `contract`, `validation`,
> `client-core` and `ui` packages are planned (P4/P6) and may not exist yet. If what
> you need is missing, build it in the package that owns it (below) rather than
> working around it in a route, and say so.

## Start from the PRD

Find the PRD for the area (`docs/frontend/prd/NN-*.md`) and read
`00-foundations.md` first — it defines the rules every area relies on: route classes and
auth (§5), data fetching and `SectionState` (§6), the error-code handler map (§7),
money-path idempotency (§8), realtime (§9), storage hygiene (§11), formatting (§12), the
design system (§13) and package boundaries (§14). Cite the requirement ids
(`FND-FR-*`, area `*-FR-*`) you implement.

## Where things go

```
apps/web/src/
  routes/            route classes per PRD 00 §5 (public / customer / staff …)
                     business-scoped staff pages keep the business in the path
packages/
  domain/            roles, permissions, business types, feature registry, statuses,
                     error codes, capability manifest — never re-declare these in apps/web
  contract/          generated OpenAPI types + typed client (never hand-edit)
  validation/        zod schemas generated from the contract, plus refinements
  client-core/       staffClient/customerClient, query layer, SectionState, error
                     handlers, attempt store, socket manager, offline queue, storage
                     registry, formatting; Svelte rune bindings under client-core/svelte
  ui/                our components on Bits UI + Tailwind v4 tokens, with stories and
                     axe tests — check here FIRST
```

Dependency direction (PRD 00 §14, lint-enforced): `domain` ← `validation` ← `contract`
← `client-core` ← `ui` ← `apps/web`. `ui` never imports client-core state; client-core
has no Svelte import outside `client-core/svelte`. No domain literals (role names,
statuses, `/api/` paths) in `apps/web` — import them.

## The UI rules (enforced in review)

**packages/ui primitives, never raw HTML controls.** Outside `packages/ui`:

| Raw | Use instead |
|---|---|
| `<button>` | packages/ui Button — `variant` / `size` props, not hand-rolled classes |
| `<input>` / checkbox | Input / Checkbox (or Switch, Radio) |
| `<textarea>` | Textarea |
| `<select>` | Select |
| `<dialog>` | Dialog / Sheet / AlertDialog |
| `<label>` + control | the packages/ui field primitive (label, description, error) |

There is no shadcn. A primitive that does not exist yet is added to `packages/ui` on Bits
UI, with a story, a unit test and an axe test (FND-FR-87).

**Design tokens only.** Semantic tokens from the Tailwind v4 `@theme` —
`background`/`card`/`muted`/`border`/`foreground` for greys, `primary` for brand,
`destructive`/`success`/`warning`/`info` for status. Never `bg-gray-*`, `text-gray-*`,
or `bg-[#…]`. Categorical accents (blue = delivery/info, amber = loyalty/COD) are allowed
**only** with a full `dark:` pair. Until the token lint (FND-FR-90) ships in packages/ui,
this is enforced by review and flagged on edit by the `check-frontend-conventions` hook.

**Loading and empty states** go through the packages/ui `Section` boundary rendering a
`SectionState` (loading → structure-mirroring skeleton, empty, error with retry,
forbidden, feature-disabled). No hand-rolled `animate-pulse` bars, no
`.catch(() => empty)`.

**Navigation** prefers `goto()` from `$app/navigation`.

## API calls and gating

- Call the API through the `packages/contract` client via `packages/client-core`
  (staff routes use `staffClient`, customer routes `customerClient`), never raw `fetch`
  with a hand-built `/api/v1/...` string.
- Queries are uncached by default; give cached queries an explicit key and TTL and
  invalidate them after writes (FND-FR-30).
- UI gating reads the capability map from `packages/domain` (generated from the API's
  `@BusinessRoles` / `@RequireBusinessFeature` decorators), so it matches the backend by
  construction. Handle `403 FEATURE_DISABLED` through the error handler map.
- If an endpoint you need does not exist, the API change is in the same repo and the
  same PR — add it under `apps/api` (see `add-backend-module`) and regenerate the
  contract. Check `docs/FRONTEND-API-PENDING.md` and `docs/frontend/GAPS.md` first.

Env vars: `PUBLIC_API_BASE`, `PUBLIC_SUPPORT_EMAIL`, plus whatever the PRD for the area
lists.

## Verify

From the repo root (only the scripts that exist yet will run):
```bash
pnpm turbo run typecheck test build --filter=web --filter=ui --filter=client-core
pnpm --filter web exec eslint <file>     # per file while lint debt exists
```

See the `verify-changes` skill for the full gate.
