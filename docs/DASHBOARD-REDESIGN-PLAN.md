# Dashboard Redesign Plan

**Status:** Proposed · **Date:** 2026-07-15 · **Scope:** Account dashboard (`/dashboard/*`) + Business dashboard (`/[business]/[slug]/dashboard/*`)
**Direction:** Tight & data-dense (Linear / Vercel school) · **Approach:** Consolidate the design system first, then a visual-identity lift.

---

## 1. Why

The dashboards don't look bad because the code is broken — they look bad because a **good design system already exists but is applied inconsistently**. The repo has OKLCH semantic tokens, `PageShell`, `StatsCard`, the `data-display/` kit, chart wrappers, and full dark mode. Roughly 40% of the surface uses these correctly; the rest reinvents them by hand, so nothing reads as one product.

**This is a consolidation + identity problem, not a rewrite.** The single worst symptom is **five different KPI-card implementations** across pages. Fix the shared blocks, migrate every page onto them, then lift the visual language — in that order, so we don't accidentally create a sixth style.

### Reference for "good"
`frontend/src/routes/(protected)/[business]/[slug]/dashboard/+page.svelte` — uses `PageShell` + `StatsCard` + a tokenized live-ops strip + a responsive chart grid. This is the template the rest should converge on.

---

## 2. Design direction — "Tight & data-dense"

The current look is default-shadcn neutral; the warm-orange brand primary is barely used. Target a confident, compact, high-information-density ops tool. Concretely:

- **Density:** tighter vertical rhythm (`space-y-4`/`space-y-5`, not `space-y-8`), compact card padding (`p-4`), `tabular-nums` on every metric, more per screen without crowding.
- **Type:** sharpen hierarchy using the existing `.text-page-title` / `.text-section-title` scale; metrics in a clear `text-2xl`/`text-3xl` step, labels in `text-xs`/`text-sm uppercase tracking-wide text-muted-foreground`. One scale, enforced via components — no per-page overrides.
- **Color:** restrained. Neutral surfaces (`card`/`muted`/`border`), brand orange (`primary`) reserved for primary actions + the hero metric, `success`/`warning`/`destructive` strictly for status, `--chart-N` only in charts. No decorative palette classes.
- **Borders over shadows:** hairline `border-border` separation, shadows only on hover/elevation — reads sharper and more "tool-like" than soft floating cards.
- **Motion:** subtle only — `TrendBadge`/`LiveCounter` count-ups, hover elevation, chart draw-in. No bounce.

---

## 3. Phase 1 — Unify the building blocks (foundation)

Nothing here is user-facing redesign yet; it's the shared substrate every page will sit on. **Do this first.**

### 3.1 One canonical `KpiCard` — *highest impact*
Replace all five KPI/summary-card styles with a single component. Today they live at:
- `StatsCard` — `frontend/src/lib/components/global/stats-card.svelte` (the richest; keep as the base)
- analytics chip-cards — `…/dashboard/analytics/+page.svelte:310`
- reports summary cards — `…/dashboard/reports/+page.svelte:468`
- GST summary cards — `…/dashboard/reports/gst/+page.svelte:154`
- builder summary cards — `…/dashboard/reports/builder/+page.svelte:539`

**Build** `frontend/src/lib/components/global/kpi-card.svelte` (or harden `StatsCard` into it) supporting: label, value, optional `change`/`TrendBadge`, optional sparkline, optional icon chip, optional `href` drill-down, optional accent (`chart-N`). One type scale, `tabular-nums`, token-driven throughout.

**Fix the existing `StatsCard` bugs while consolidating:**
- Hardcoded `text-green-500`/`text-red-500` sparkline colors → `text-success`/`text-destructive` (`stats-card.svelte:75`).
- Self-owned gutter `px-4 lg:px-6` (`stats-card.svelte:42`) collides with `PageShell`'s gutter → doubled horizontal padding. Remove it; let `PageShell` own the gutter.
- `@xl/main` / `@5xl/main` container queries reference a `/main` container that `PageShell` names `@container/page` (`page-shell.svelte:48`) → responsive sizing never fires. Align the container name.

**Acceptance:** all five call sites import one component; grep for `text-2xl font-bold` inside dashboard pages returns nothing hand-rolled.

### 3.2 Styled `Select` trigger wrapper
The shadcn `Select.Trigger` is manually re-skinned with the same class string at inconsistent widths in ≥3 places (`w-[150px]` dashboard, `w-[160px]` analytics/reports; also 3× in account settings). Build one thin wrapper (e.g. `ui/select` default trigger styling or a `FilterSelect`) and delete the inline strings.

### 3.3 Standardize on `PageShell`
Every page renders inside `PageShell` (owns width, gutter, vertical rhythm, `PageHeader`). Bring the **report builder** in — it currently opts out with `<div class="space-y-6 pb-8">` + manual `px-6` gutters (`…/reports/builder/+page.svelte:271,292,321`). Pick a shared content width via `PageShell`'s `content`/`full` prop so account pages stop splitting into full-width vs `max-w-2xl` camps.

### 3.4 One loading / error / empty pattern
- **Loading:** structure-matching `Skeleton` (`ui/skeleton`) that mirrors the real layout — no bare spinners, no "Loading…" text, no layout shift. Replace: account home's mismatched skeleton, billing/notifications/security spinners, GST bare text (`gst:392`), and add skeletons where there are none (businesses, subscriptions, reports).
- **Error:** `Alert.Root variant="destructive"` everywhere. Replace GST's raw destructive `<div>` (`gst:147`).
- **Empty:** the shared `EmptyState` (`data-display/`) everywhere. Replace the account `businesses` hand-rolled empty state (`businesses:196`). Standardize empty padding (currently `py-8`/`py-10`/`py-16`).

### 3.5 Token cleanup + guardrail extension
- Route hardcoded palettes through tokens: account dashboard `businessTypeColors` map (`dashboard:59`) and franchise/indigo badge (`dashboard:298`); `subscriptions` `text-amber-600` (`subscriptions:255`); `bg-gray-*` fallback (`dashboard:68`); analytics `rankColors` (`analytics:204`).
- **Extend `frontend/scripts/check-design-tokens.mjs`** to catch named palette classes (`bg-green-100`, `text-red-600`, etc.), not just `-[#hex]` and `-gray-N` — these currently slip past the linter. Keep it a ratchet.

### 3.6 Extract two repeated micro-patterns
- **`SettingRow`** — "title + muted description + trailing control": duplicated 6× in notifications, 3× in settings Preferences, and in security session rows.
- **`IconTile`** — `div.size-10.rounded-lg.bg-muted` + icon: duplicated in billing (`:138`), subscriptions (`:421`), businesses.

---

## 4. Phase 2 — Visual identity lift

With the substrate unified, apply the tight-data-dense language. This is where "looks bad → looks great" actually happens.

- **Spacing & rhythm:** adopt the compact scale (§2) globally via `PageShell` + `SectionHeader`. Kill the `space-y-6`/`space-y-8` drift.
- **Type hierarchy:** enforce the `.text-page-title`/`.text-section-title` scale; standardize metric/label sizing inside `KpiCard`. Standardize icon sizing (`size-4`/`size-5`, not mixed `h-4 w-4`).
- **Cards:** hairline borders, hover elevation only, consistent radius. One card language — no more "two card idioms stacked" (live-ops strip vs KPI row on the business home).
- **Brand accent:** use `primary` orange deliberately — primary CTA, the hero metric, active nav — instead of the current near-absence.
- **Charts (see §5):** gradient area charts, fixed axes, consistent series colors.
- **Micro-interactions:** `LiveCounter` on hero metrics, `TrendBadge` deltas, chart draw-in, subtle hover.

---

## 5. Phase 3 — Chart data-presentation fixes

- **Dual-axis fix:** revenue (thousands) and orders (units) are plotted as grouped bars on one shared Y-axis, making orders invisible. Repeated on business home (`:415,:490`) and analytics (`:345,:394,:432`). Split into a secondary axis or separate charts.
- **Consistent color passing:** standardize on `var(--chart-N)` passed directly. Fix:
  - builder `hsl(var(--chart-1))` — **likely producing invalid colors / broken bars** (`builder:114`).
  - analytics hex fallback `var(--chart-5, #a78bfa)` (`analytics:402`).
- **Lean on `area-chart-interactive.svelte`** (the most polished wrapper — Card + time-range Select + gradient fills) for revenue trends instead of grouped bars.
- Replace the hacky activity dot (`text-*` class + `style="background-color: currentColor"`, business home `:449`) with a `bg-success`/`bg-destructive` map.

---

## 6. Phase 4 — Correctness bugs found during the audit

These are functional, not cosmetic — fix alongside the pages they live in:

1. **Reports Quick-Export exports the wrong report.** Every per-report card's PDF path rasterizes the single on-screen sales report regardless of which report type is clicked (`…/dashboard/reports/+page.svelte:305`). Output won't match the button label.
2. **GST hardcodes `en-IN`/`INR`** via raw `Intl.NumberFormat` (`…/reports/gst/+page.svelte:27,51`) instead of the shared `formatCurrency(value, businessCurrency)` pattern. Route through business settings.
3. **Static "Free" subscription badge** on the account businesses table (`…/dashboard/businesses/+page.svelte:161`) — hardcoded string; lies for paid accounts.

---

## 7. Page migration order

Foundation (Phase 1) lands first and unblocks everything. Then migrate pages worst-first so the biggest visual wins come early:

**Business area**
1. `reports/builder` — **highest severity** (no PageShell, raw buttons, broken chart colors)
2. `analytics` — reinvented KPI cards, dual-axis charts
3. `reports` — 3rd KPI style + export bug
4. `reports/gst` — currency + error/loading regressions
5. `dashboard` (business home) — reference page; only minor Select/token/chart polish

**Account area**
6. `subscriptions` — hand-rolled FAQ, ad-hoc warning colors
7. `settings` — triple hand-styled Select, raw `<img>` avatar → `Avatar`
8. `security` — unify field construction, extract session rows
9. `businesses` — shared `EmptyState`, real "Free"/plan badge, add skeleton
10. `dashboard` (account home) — tokenize color maps, `Badge` for pills, matched skeleton
11. `billing` / `notifications` — spinners → skeletons, extract `SettingRow`

---

## 8. Verification checklist (per the codebase guide)

Each PR must pass:
- `cd frontend && npm run check` (tsc)
- `npm run lint` (ESLint + Prettier + `lint:tokens` guardrail)
- `npm run test:e2e` for pages with interaction changes
- Manual: light + dark mode, mobile + desktop widths, loading/error/empty states all render, no layout shift on load.

**Definition of done for the redesign:** one `KpiCard`, one `Select` trigger, one loading/error/empty pattern, `PageShell` on every page, zero hand-rolled palette classes, charts on fixed/secondary axes with consistent `var(--chart-N)` colors, and the four correctness bugs fixed.

---

## 9. Open decisions

- Exact content width for `PageShell` on account pages (settings-form width vs full-width dashboards).
- Whether to keep the categorical business-type accent colors (as tokenized `dark:`-paired accents, which the guardrail allows) or collapse to neutral + `Badge`.
- Sequencing: land all of Phase 1 before any Phase 2 visual work, or vertical-slice one page end-to-end first as a visual proof-of-concept.
