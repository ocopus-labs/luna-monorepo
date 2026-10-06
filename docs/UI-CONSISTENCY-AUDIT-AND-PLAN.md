# UI Consistency — Audit & Remediation Plan

_Date: 2026-07-13 · Scope: `frontend/` (SvelteKit 2 · Svelte 5 · Tailwind v4 · shadcn-svelte)_
_Basis: full audit of all 104 `+page.svelte` files + every layout + the shared component/token layer._

---

## TL;DR

You do **not** have a missing-components problem. You have a **missing layout layer + no usage discipline** problem.

- The foundation is genuinely good: a complete shadcn OKLCH token set (light + dark), `--radius`/shadow scales, 55+ base UI components, three near-identical sidebar shells, and a `PageHeader` + `EmptyState` already built.
- The drift is that **pages ignore that foundation and hand-roll everything**: their own container widths, their own `<h1>`, their own cards, their own spinners, their own forms, and — worst — thousands of hardcoded palette colors that quietly break dark mode.
- **Do not build "templates for everything" from scratch.** That creates a _third_ competing system. Instead: (1) add the one missing token layer (spacing + type scale + container width), (2) build ~5 small layout primitives on top of shadcn, (3) migrate pages incrementally highest-traffic-first, (4) lock it with Storybook + a lint rule.

**Target model (your decision): two tiers.**
- **Tier 1 — Internal** (POS `[business]/[slug]`, `admin`, `dashboard`, `franchise`, setup): one unified system. 81 pages.
- **Tier 2 — Customer-facing** (`(public)`, `(auth)`, `(order)`, `order-online`, tracking): allowed its own branded look, but must be internally cohesive with itself and use the token system. 23 pages. **Today it is three unrelated skins.**

---

## Progress log

_Living status — update as work lands. See also memory `proj_ux_audit_color_scope`._

### ✅ Done
- **Phase 0 — Foundation.** Tokens added to `app.css`: `--success`/`--warning`/`--destructive` (light+dark, registered as `text-*`/`bg-*`/`border-*` utilities), `.text-page-title`/`.text-section-title` type scale, spacing/container. Primitives built + Storybook stories: `PageShell`, `SectionHeader`, `LoadingState`.
- **Phase 3a — Tier-2 ordering colour detox (2026-07-14).** All 7 ordering/tracking files fully tokenised (grays→`background`/`card`/`muted`/`border`/`foreground`, brand orange→`primary`, semantic green→`success`, non-veg/cancelled red→`destructive`). Kept blue (delivery/info) + amber (COD/loyalty) categorical accents and the two brand hex (`#5f259f` PhonePe, `#6366f1` Dodo modal). Founder confirmed ordering **must** support dark mode. Files: `order-online/[slug]/{+page,checkout,account}`, `(order)/order/[slug]/[tableNumber]/{+page,checkout}`, `(order)/order/track/[trackingToken]`, `(public)/waitlist/track/[token]`.
- **Phase 1 (partial) — Tier-1 status colours.** `admin/monitoring` (webhook health, live indicator, red error box) and `dashboard/subscriptions` (feature-check) → semantic tokens.
- **Loading idiom — structure-aware shimmer (2026-07-14).** The repo uses `@shimmer-from-structure/svelte` (`<Shimmer>` measures real rendered children and paints a matching skeleton — no hand-authored skeleton shapes). Fixed a latent bug: `setShimmerConfig` in `routes/+layout.svelte` referenced `--shimmer-base`/`--shimmer-highlight` **which were undefined in `app.css`** (skeletons rendered transparent). Defined both for light + dark. Adopted the idiom on the account profile section (replaced hand-rolled `animate-pulse` bars with `<Shimmer>` + a `placeholderProfile`). Pattern: render placeholder rows while loading so `<Shimmer>` has a real layout to measure. _Note: this is now the preferred loading idiom over standalone `LoadingState`/`Skeleton` shapes for content whose structure can be templated._ Also detoxed the ordering shimmer components' colours (`customer-auth/{LoyaltyCard,OrderHistoryList,SessionList}` — grays→tokens, status pills→`success`/`warning`/`destructive`).
- **Phase 3b (partial) — brand fracture (2026-07-14).** Built shared `<Logo>` (`global/logo.svelte`, grid mark + `APP_NAME` wordmark, `sm`/`md`/`lg`, interactive/static) + Storybook story. Wired into `public-header` (replacing the inline SVG) and `(auth)/+layout` (replacing the mismatched `GalleryVerticalEndIcon` + hardcoded `"RestaurantPro"`) — public & auth now share one mark. Hardcoded `"RestaurantPro"` strings routed through `APP_NAME` in ordering footers (`order-online/[slug]/{checkout,account}`) and `pwa-update-prompt`. _(Remaining "RestaurantPro" is only the admin-settings form placeholder — an example value, intentionally kept.)_

### ⚠️ Scope correction (important)
The "**274 / ~500+ / ~587**" hardcoded-colour counts **overstate the real bug**. On inspection most Tier-1 occurrences are **legitimate categorical palette maps** (`team/schedule` `templateColorMap`, `dashboard` `businessTypeColors`, analytics `rankColors`, loyalty tiers) that already carry full `dark:` variants and have no semantic-token equivalent — **leave them**. Others are `-500` mid-tones that render fine in both modes, or deliberately-styled surfaces (the always-dark KDS `kitchen-display/status` board; the colour-gradient `subscriptions/result` hero). The genuine theme-breaking colour debt was concentrated in Tier-2 ordering (now done) — not a flat 587-occurrence grind.

### ⬜ Still pending — _measured against the codebase 2026-07-14 (numbers are real, not estimates)_
- **Phase 3b — Tier-2 cohesion (structural).** ~~Shared `<Logo>`~~ ✅ · ~~kill `"RestaurantPro"` strings~~ ✅. **Not started:** ordering `AppShell` (0 shell components exist; the ~5 ordering pages still hand-roll their sticky app-bar); structural unify of the two track pages (`(order)/order/track` + `(public)/waitlist/track` — token-consistent but still separate).
- **Loading idiom rollout — partial.** `<Shimmer>` infra done + used in **5 files**; `LoadingState` in **1**. Remaining `animate-spin` = **122**, but **~48+ are legitimate button-busy spinners (Loader2 inside buttons) — not migration targets** (the count overstates the work, like the colour counts did). Real targets: **32 `animate-pulse`** hand-rolled skeleton blocks + the handful of full-region spinners → migrate to `<Shimmer>`/`Skeleton`.
- **Phase 2 — Tier-1 completion — partial.** Header/shell coverage ≈ **49 / 81** internal pages (`PageShell` 31 + direct `PageHeader` 12 + `mobile-page-header` 6) → make universal. Forms: `ui/form` **0 adoptions**, **267 raw `<label>`** → migrate to `Field`/`Form`. Raw `<table>` in **5 files** → `Table.*`. Duplicate components (2× stat-card, 2× page-header, 3× sidebar) still un-consolidated.
- **Phase 4 — Lock-in — guardrail DONE (2026-07-14).** `scripts/check-design-tokens.mjs` bans raw-hex Tailwind utilities + gray-scale utilities (whitelisting the PhonePe brand hex and the 5 legit categorical/print/always-dark files); wired into `npm run lint` as `lint:tokens` and passes clean. **Still pending:** Storybook as the canonical component gallery; short page-authoring convention doc.

---

## What's already good — keep, don't rebuild

| Asset | State |
|---|---|
| Color tokens (`app.css`) | Complete OKLCH set, light+dark, primary = orange `oklch(0.6848 0.1832 41.8733)`. Solid. |
| Radius / shadow scales | `--radius: 0.5rem` + derived; full `--shadow-2xs…2xl`. Solid. |
| shadcn base components | 55+ in `ui/` (card, button, table, dialog, form/field, empty, skeleton, spinner, sidebar…). Present, under-used. |
| `PageHeader` | `global/page-header.svelte` — title/description/actions/back. **Adopted by 31 internal pages** — make it universal. |
| `EmptyState` | `data-display/empty-state.svelte` — rich, ~36 refs. Make it _the_ canonical empty state. |
| Sidebar shells | 3 near-duplicate layouts on shared `ui/sidebar` + `nav-main`/`nav-user`. Consolidate, don't rewrite. |
| Public marketing pages | `(public)/*` are token-driven, cohesive, `font-display` serif brand. This is the Tier-2 north star. |
| Auth forms | All 5 `(auth)` pages use `Field`+`Input`+`Button` correctly. This is the form north star. |

---

## Root cause: one missing layer in the token system

`app.css` has color/radius/shadow/dark tokens — but **no spacing tokens, no container-width token, and no type scale**. There is nothing for a page shell or a heading to reference, so every page hard-codes its own sizing. Everything below flows from this gap.

Consequences measured in the audit:
- **Container width:** ≥6 distinct outer-wrapper recipes in POS core alone; `max-w-*` oscillates `lg/md/sm/2xl/3xl/7xl` across pages; one wrapper `p-2 sm:p-6 md:p-4` shrinks padding at the larger breakpoint (a bug).
- **Type scale:** page `<h1>` appears as `text-3xl`, `text-2xl tracking-tight`, and `text-2xl` (no tracking) — three scales for the same thing. Below the scale, **65 `text-[10px]/[11px]`** arbitrary sizes in ordering/tracking.

**Fix first (enables everything else):** add to `app.css`
- semantic spacing / gutter tokens (e.g. `--page-gutter`, `--page-max`, one vertical rhythm),
- a type scale + a few utility classes (`.text-page-title`, `.text-section-title`),
- optionally a `--success` token (currently `bg-success` is used at `(public)/+page.svelte:137` but **is undefined** → renders nothing).

---

## The big cross-cutting issues (ranked by consistency impact)

### 1. Hardcoded palette colors — **Critical, most widespread** — _⚠️ counts overstated; Tier-2 ordering done. See Progress log._
Named Tailwind colors (`text-green-600`, `bg-red-100 dark:bg-red-900`, `bg-gray-50 dark:bg-background`) instead of semantic tokens. Actively breaks dark mode and theming.
- POS core: **274 occurrences / 30 files** (worst: `kitchen-display/*`, `dashboard`, `team/schedule`, `expenses/*`).
- Admin/account: status colors throughout (`dashboard/+page.svelte:65-68` business-type map, `admin/monitoring` health colors).
- Ordering/tracking: **~500+ occurrences / 7 files** (`order-online/.../checkout` 131, `order-online/[slug]` 88, `(order)/.../[tableNumber]` 83, …), plus raw hex (`bg-[#5f259f]`, `color:'#6366f1'`) and a fully hardcoded `<style>` palette (~25 hex) in `(public)/display/[slug]`.
- **Signature anti-pattern:** `bg-gray-50 dark:bg-background` — a light hardcode with a dark token bolted on; only "works" in dark mode.
- **Fix:** replace with `bg-background`/`bg-card`/`text-muted-foreground`/`text-destructive`; route status colors through `StatusPill` (already exists). Define `--success`.

### 2. No page shell + `PageHeader` not universal — **High**
Every page hand-rolls its container and title. `PageHeader` exists and 31 internal pages use it — but ~15 POS pages and **all 31 admin/account pages** hand-roll `<h1>` instead.
- **Fix:** build `<PageShell>` (owns container width + gutter + vertical rhythm) and make `<PageHeader>` mandatory. Collapse the copy-pasted 3-level `@container/main flex … gap … py …` wrapper (appears ~99×/47 files in POS core) into the shell.

### 3. Loading / empty / error reinvented — **High**
- `Skeleton` component: used **~0 times**; instead **118 ad-hoc `animate-spin` icons / 40 files** (POS), plus hand-rolled `animate-pulse bg-muted` blocks (admin/franchise), plus 19 `Loader2Icon` (ordering).
- `Spinner` component: **0 internal uses**; 4 different spinner icons imported ad hoc.
- **Two competing empty states:** custom `data-display/empty-state` (winning, ~36 refs) vs unused shadcn `ui/empty`.
- **Fix:** adopt `Skeleton` for list/page loading (a shared `<LoadingState>`/`<PageSkeleton>`), `Spinner` for button-busy, and **retire `ui/empty`** in favor of `data-display/empty-state`.

### 4. Forms hand-rolled — **High**
`Form`/`Field` is imported by **0 internal pages**. POS core has **254 raw `<label>` / 30 files** and copy-pasted replicas of the `Input` class string (`customers/+page.svelte:600`, `delivery/zones`). Ordering checkout uses 6 raw `<input>`.
- **Fix:** migrate to `Field`/`Form` + `Label` + `Input` — the exact pattern the 5 auth pages already prove. Gets uniform spacing, error slots, and a11y in one sweep.

### 5. Hand-rolled surfaces, tables, buttons — **Medium**
- **Cards:** ~41 hand-rolled `rounded-lg border bg-card p-4` divs in POS, repeated stat/list clones in admin (`admin/plans:530-583`, `admin/businesses/[id]:313-333`). `ui/card` is **imported once and never rendered** across all of Tier-2.
- **Tables:** `Table.*` is the majority, but 2 raw `<table>` in POS (`team/schedule`, `cash-drawer`) and franchise `analytics`/`audit-trail` use raw HTML tables. `data-table` (sort/pagination) unused everywhere.
- **Buttons:** mostly fine internally (21 raw `<button>`, mostly icon buttons); primary CTA sometimes hardcoded orange (`dashboard:286`) defeating the theme. Ordering bypasses `Button` entirely — **~50 raw buttons**, CTA is a copy-pasted class string (`px-5 py-3.5`).

### 6. Tier-2 brand fracture — **High (Tier-2 only)**
A customer flows marketing → sign-up → order through **three unrelated skins**:
- Public: custom SVG grid logo + `{APP_NAME}` wordmark, `font-display` serif, `max-w-7xl`.
- Auth: a _different_ logo (generic `GalleryVerticalEndIcon`) + hardcoded string **"RestaurantPro"** (`(auth)/+layout.svelte:14`), no serif.
- Ordering: **no header/logo/footer at all** — bare passthrough layout, gray "mobile app" skin.
- Two `track` pages in the same group don't even match each other (`delivery/track` token-based card vs `waitlist/track` hardcoded `bg-gray-50 max-w-sm`).
- **Fix:** one shared `<Logo>` (real SVG + `APP_NAME`) across public/auth/ordering; a minimal branded ordering shell; unify the tracking pages.

### 7. Component duplication to consolidate — **Medium (prevents future forks)**
- 2× empty state (`data-display/empty-state` vs `ui/empty`) → keep the former.
- 2× stat card (`global/stat-card` [24 uses] vs `global/stats-card` [1 use]) + overlapping `data-display/{stat-comparison,metric-ring,live-counter}` → pick one naming, cull the rest.
- 2× page header (`page-header` with `back` prop vs `mobile-page-header`) → merge.
- 3× sidebar (`dashboard-sidebar`, `user-dashboard-sidebar`, `admin-sidebar`) → extract a shared `AppShell` (the breadcrumb+header block is copy-pasted across 4 layouts).
- Dead `data-display/*` set (`metric-ring`, `quick-action-card`, `activity-timeline`) — built, exported, ~0 adoption. Decide keep-or-cull before building more.

### 8. Guardrails are installed but idle — **Enable**
ESLint (flat config), Prettier (+ `prettier-plugin-tailwindcss` class sorting), and Storybook (+ a11y + chromatic addons) are all configured — but Storybook only has the 3 default template stories and ESLint has no convention rules. **Nothing prevents regression today.**

---

## The primitives to build (small, on top of shadcn)

1. **`PageShell`** — one wrapper: container max-width + horizontal gutter + vertical rhythm. Kills the ~99 hand-rolled wrappers. _(Tier 1 + a Tier-2 ordering variant.)_
2. **`PageHeader`** — already exists; make universal, drive its sizing from the new type-scale classes.
3. **`LoadingState` / `PageSkeleton`** — wraps `Skeleton`; one loading idiom.
4. **`SectionHeader` / `Section`** — the sub-page `text-lg font-semibold` + `space-y-6` pattern, standardized.
5. **`StatTile` + `ListRow`** — collapse the repeated `rounded-lg border p-3` stat/list clones (admin especially).
6. **`Logo`** (Tier-2) — shared brand mark for public/auth/ordering.
7. **Ordering `AppShell`** (Tier-2) — sticky app-bar + safe-area + branded header for the ordering flow.

---

## Phased plan (don't boil the ocean)

### Phase 0 — Foundation (0.5–1 day) — ✅ Done
- Add spacing/gutter/container + type-scale tokens & classes to `app.css`. Define `--success`.
- Build `PageShell`, `LoadingState`, `SectionHeader`. Wire `PageHeader` to the type scale.
- Write `.stories.svelte` for each new primitive + `PageHeader`/`EmptyState` (locks the contract).

### Phase 1 — Stop the bleeding, Tier 1 (2–3 days) — 🚧 Partial (status colours: `admin/monitoring`, `subscriptions`)
- **Color detox** on the worst internal offenders (`kitchen-display/*`, `dashboard`, `team/schedule`, `expenses/*`, `admin/monitoring`) → tokens + `StatusPill`.
- Roll `PageShell` + `PageHeader` across the 3 highest-traffic internal areas (POS operations, dashboard, admin).
- Replace hand-rolled loading with `LoadingState`/`Skeleton` in those areas.

### Phase 2 — Tier 1 completion (3–4 days)
- Finish `PageShell`/`PageHeader`/loading migration across remaining internal pages.
- Migrate internal forms to `Field`/`Form`; retire copy-pasted `Input` class strings.
- Convert hand-rolled cards → `Card`; 2 raw POS tables + 2 franchise tables → `Table.*`.
- Consolidate duplicated components (empty state, stat cards, page headers); extract shared `AppShell`.

### Phase 3 — Tier 2 cohesion (3–4 days) — 🚧 Colour detox done (3a); Logo/AppShell/track-unify pending (3b)
- **Color detox** on ordering/tracking (~500 occurrences, 7 files) — the single biggest Tier-2 win.
- Shared `<Logo>` across public/auth/ordering; fix `(auth)` hardcoded "RestaurantPro".
- Build the ordering `AppShell`; swap ~50 raw buttons → `Button`, hand-rolled cards → `Card`.
- Ordering checkout forms → `Field`/`Input`; kill the 65 `text-[10px]/[11px]`.
- Unify the two `track` pages; decide the fate of `(public)/display` hardcoded `<style>` (scope-out or tokenize).

### Phase 4 — Lock it in (ongoing)
- ESLint rule (or a CI grep) banning raw palette colors (`bg-gray-*`, `text-red-*`, hex in class) in `src/routes` and `text-[Npx]`.
- Storybook as the canonical component gallery; a11y + chromatic to catch visual regressions.
- Short "page authoring" convention doc: always `PageShell` + `PageHeader`, tokens only, `Field` for forms, `Skeleton` for loading.

---

## First PR recommendation

Ship **Phase 0 + one flagship page each tier** as the proof: migrate one POS operations page and one ordering page to the new shell/tokens, with before/after screenshots. That validates the primitives against the two hardest surfaces before committing to the full 104-page sweep — and gives the team a concrete pattern to copy.

---

## Appendix — surface → tier map

| Surface | Pages | Tier | Today's state |
|---|---|---|---|
| `(protected)/[business]/[slug]` (POS ops) | 50 | 1 | Card/Table mostly OK; colors, forms, loading, shell drift |
| `(protected)/admin` | 13 | 1 | `Table.*` good; headers/loading/colors drift |
| `(protected)/dashboard` | 9 | 1 | `max-w-2xl space-y-8` island; headers drift |
| `(protected)/franchise` | 8 | 1 | **Outlier**: raw HTML tables, `text-2xl` titles, hand-rolled skeletons |
| `(protected)/business/setup` | 1 | 1 | Wizard island (`max-w-3xl`) |
| `(public)` marketing | ~8 | 2 | **North star** — cohesive, token-driven |
| `(public)` display/tracking | ~3 | 2 | Hardcoded `<style>` / mismatched track pages |
| `(auth)` | 5 | 2 | Forms = north star; logo/brand mismatched |
| `(order)` + `order-online` | 6 | 2 | Hand-rolled skin: ~500 hardcoded colors, ~50 raw buttons, no Card/Button/Field |
| `maintenance` | 1 | 2 | Minor |
