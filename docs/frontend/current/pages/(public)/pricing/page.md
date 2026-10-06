# Pricing

- **Route:** `/pricing` · **File:** `frontend/src/routes/(public)/pricing/+page.svelte` + `+page.server.ts`
- **Area:** (public) / marketing

## Purpose
Show the subscription tiers, add-on modules, a feature comparison table and a pricing FAQ.

## Access
- **Who:** anonymous. `/pricing` is on the hook's public allowlist.
- **Redirects and guards:** none.

## Inputs
None.

## Data loaded
| When | Call | Purpose | Notes |
|---|---|---|---|
| server load | `GET /subscription/plans` (`lib/api/subscription.ts#getSubscriptionPlans`) | Authoritative prices and limits per plan (`slug`, `priceMonthly`, `priceYearly`, `currency`, `maxLocations`, `maxTeamMembers`, `maxOrdersPerMonth`) | Anonymous. Backend `@HttpCacheTTL(300)`. On error the load returns `plans: []` and the page falls back to `TIER_FALLBACK`. |
| static | `lib/config/pricing.ts` | `TIER_COPY` (names, highlights, CTA `href`), `TIER_FALLBACK`, `CORE_MODULES`, `ADDON_MODULES` (with `addOnMonthly`, `minimumTier`, `dependsOn`), `COMPARISON_ROWS`, `PRICING_FAQ`, `BILLING_SCOPE` | Positioning copy. Numbers come from the API. |

## Client state
- `billingCycle`: `'monthly' | 'yearly'` toggle.
- Derived `tiers`: each `TIER_COPY` entry is merged with the matching plan by `slug`, falling back to `TIER_FALLBACK`.
  - `yearlySavingPct = round((1 − yearly/(monthly×12))×100)`, shown only when it is above 0.
  - `bestYearlySavingPct` is the highest saving across tiers and is shown on the toggle.
- Derived comparison rows: the Outlets, Team members and Orders/month rows come from the live tier values (`-1` → "Unlimited"). The qualitative rows come from config.
- Money is formatted with `Intl.NumberFormat('en-IN', currency)`.

## User actions
| Action | Preconditions | Call | On success | On failure |
|---|---|---|---|---|
| Toggle monthly/yearly | — | — | Prices switch. In yearly mode, tiers without an annual price show a note instead. | — |
| Tier CTA | — | — | `TIER_COPY.href`: free → `/register`, pro → `/register?plan=pro`, enterprise → `/contact` | — |
| Bottom CTAs | — | — | `/register`, `/contact` | — |

## UI states
- An API outage silently shows the fallback prices.
- Yearly prices are shown as a per-month equivalent with the % saving.

## Realtime
None.

## Validation rules
None.

## Navigation
- **Reached from:** header, footer, landing, integrations.
- **Links / goes to:** `/register`, `/register?plan=pro`, `/contact`.

## Known issues and rebuild notes
- `?plan=pro` is ignored by `/register`.
- Keep the "API numbers + config copy" split. Never hardcode prices in copy.

## Must fix in the rebuild

| ID | Priority | Problem today | Required behaviour | Source |
|---|---|---|---|---|
| `PRICING-MF-01` | P1 | The `(public)` layout never sees the session on `/pricing` (hooks skip it), so `user` is always null | Read the session where the header needs it, without making the page require one | `(public)/+layout.server.ts:4` |
| `PRICING-MF-02` | P1 | `MODULE_CATALOGUE` omits `ai-assistant`; `?plan=pro` ignored by register | Catalogue from the shared registry; plan carried into sign-up | `lib/config/pricing.ts:169` |

## Should add

| ID | Priority | Capability | Backend support | Source |
|---|---|---|---|---|
| — | — | Nothing beyond the must-fix rows | — | — |
