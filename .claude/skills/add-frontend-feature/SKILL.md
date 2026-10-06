---
name: add-frontend-feature
description: Add a page, route, or component to the SvelteKit frontend following this repo's enforced conventions — route groups, business-scoped paths, typed API clients, shadcn primitives, design tokens, and Shimmer loading states. Use when building any new frontend surface.
---

# Adding a frontend feature

SvelteKit 2 + Svelte 5 (runes) + Tailwind v4. The UI conventions below are enforced in
review — violations get sent back.

## Where things go

```
frontend/src/
  routes/
    (auth)/          (public)/          (protected)/
    (protected)/[business]/[slug]/...   ← business-scoped pages
  lib/
    api/             one typed client module per backend feature
    components/ui/   shadcn-svelte primitives (55+) — check here FIRST
    components/<domain>/   pos, global, chart, …
    auth.ts          Better Auth client
```

Business-scoped pages live under `(protected)/[business]/[slug]/` — the dynamic
segments drive multi-tenant navigation.

## Before building a component

Check `src/lib/components/ui/` and `@ieedan/shadcn-svelte-extras`. There are 55+
primitives already; duplicating one is a review finding.

## The enforced UI rules

**Use shadcn primitives, never raw HTML controls.** Outside `src/lib/components/ui/`:

| Raw | Use instead |
|---|---|
| `<button>` | `Button` from `$lib/components/ui/button` — drive it with `variant` (`default`/`outline`/`secondary`/`ghost`/`destructive`) and `size` (`default`/`sm`/`lg`/`icon`/`icon-sm`), not hand-rolled classes |
| `<input>` | `Input` |
| `<input type="checkbox">` | `Checkbox` |
| `<textarea>` | `Textarea` |
| `<select>` | `Select` / `NativeSelect` |
| `<label>` + input | `Field.Field` + `Field.Label` (+ `Field.Description` / `Field.Error`) |

Canonical Field pattern:
`src/lib/components/business-setup/business-essentials-step.svelte`.

**Design tokens only.** Semantic tokens — `background`/`card`/`muted`/`border`/
`foreground` for greys, `primary` for brand, `destructive`/`success`/`warning` for
status. Never `bg-gray-*`, `text-gray-*`, or `bg-[#…]`.

Categorical accents (blue = delivery/info, amber = loyalty/COD) are allowed **only**
with a full `dark:` pair. An accent with no dark variant becomes unreadable in dark
mode — that is the real bug class here, not categorical colour itself.

`npm run lint:tokens` (wired into `npm run lint`) fails the build on greys and hex.

**Loading states** use structure-aware `<Shimmer>` (`@shimmer-from-structure/svelte`)
or `Skeleton`. Render `placeholder*` data while loading so the skeleton mirrors the
real layout. Do not hand-roll `animate-pulse` bars.

**Navigation** prefers `goto()` from `$app/navigation`. The ordering surface's raw
`goto(\`/…\`)` idiom is fine — `no-navigation-without-resolve` is pre-existing debt and
is not enforced.

## API calls

One typed client module per backend feature in `src/lib/api/`. Remember the backend's
global prefix is `api/v1`, and that `backend/` and `frontend/` are **separate git
repos** — a change spanning both needs two PRs. Check `docs/FRONTEND-API-PENDING.md`
for endpoints known to be missing before assuming one exists.

Env vars: `PUBLIC_API_BASE`, `PUBLIC_SUPPORT_EMAIL`, `PUBLIC_BACKEND_URL` (optional,
webhook URLs), `PUBLIC_MAP_TILE_URL` / `PUBLIC_MAP_TILE_ATTRIBUTION` (optional, for
`LocationMap`).

## Verify

From `frontend/`:
```bash
npm run check        # svelte-check
npm run lint         # prettier --check + eslint + tokens (safe — no autofix)
npm run test:e2e     # Playwright, if you touched a covered flow
```

`npm run format` is the intentional fixer. Storybook runs on 6006.
