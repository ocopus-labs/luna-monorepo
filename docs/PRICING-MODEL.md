# Pricing Model

**Status:** Structure shipped, add-on billing NOT built · **Date:** 2026-07-19
**Source of truth for copy:** `frontend/src/lib/config/pricing.ts`
**Source of truth for prices/limits:** `GET /subscription/plans` (seeded in `apps/api/prisma/seed.ts`)

---

## 1. The model

**Tiers + à-la-carte modules, priced per outlet.**

- Every plan includes the **core**: POS, Orders, Customers. Never billed separately, never disabled.
- Everything else is a **module** you switch on per outlet and off again when you don't need it.
- Three tiers set the limits (outlets, team members, orders) and unlock the platform features. Modules ride on top.

Why: most shops use a fraction of a bundled plan but pay for all of it. Petpooja and Posist force the bundle at roughly ₹10–13k/year per outlet. Entering below that on a single module, then expanding as the customer switches more on, is the wedge — low upfront barrier, revenue that grows with the account rather than with a contract renegotiation.

**Per outlet, not per account.** A second location adds only the modules that location actually needs. This is what makes multi-outlet growth the expansion engine; per-account pricing would flatten revenue exactly when a customer is growing.

---

## 2. What is real vs provisional

| Thing | Status |
|---|---|
| Tier prices — ₹2,499 / ₹8,499 per month | **Real.** Seeded, live, purchasable via Dodo. |
| Tier limits — outlets / team / orders | **Real.** Enforced by `usage-tracking.service.ts`. |
| Module catalogue (21 modules, names, descriptions, grouping) | **Real.** Mirrors `feature-registry.ts`; enforcement is live via `@RequireBusinessFeature`. |
| **Per-module prices (₹299–₹599/outlet/mo)** | **PROVISIONAL — not commercially approved.** Structure only. Willingness to pay has not been validated with design partners. |
| **Per-module billing** | **NOT BUILT.** There is no way to charge for a module today. See §4. |
| Yearly prices | Seeded and displayed, but **not purchasable** — there is no yearly Dodo product and no interval field in the checkout DTO. |

The module prices in `pricing.ts` exist so the pages have believable structure. **Do not launch on them.** Validate with the first design-partner restaurants first, then set them in one place (`MODULE_CATALOGUE[].addOnMonthly`).

---

## 3. What the current code actually does

Worth being blunt, because the shipped entitlement model does not match the pricing story yet:

- **18 of 21 features are `minimumTier: FREE`.** Only `kds` is PRO; only `api` and `white-label` are ENTERPRISE.
- `business.service.ts:862` — `const extraSlots = tier === 'FREE' ? typeConfig.freeExtraSlots : 999;`

So today: Starter gets 2–3 module slots, and **any paid tier gets effectively unlimited modules**. The real current model is a bundle. The à-la-carte page describes where we're going; the `999` is what's actually enforced.

That gap is fine while modules aren't separately billable — nobody is being overcharged — but it must close before module pricing goes live, or customers will see prices for things they already have.

---

## 4. What has to be built for per-outlet module billing

In dependency order. Nothing here is started.

1. **Move subscription ownership from User to Business.** `Subscription.userId` today; features live on `Restaurant.enabledFeatures`. Per-outlet billing needs the subscription (or a per-outlet billing record) to hang off the outlet. This is the big migration and the reason to decide it now rather than after there's real billing data.
2. **A price per module.** `FeatureDefinition` has no price, no SKU, no billable flag. Needs either a `ModulePrice` table or a payment-provider price ID per module slug.
3. **Multi-line checkout.** `dodo.service.ts:51` sends `product_cart: [{ product_id, quantity: 1 }]` — one product, quantity one. Module billing needs a cart of line items, and a subscription line-item model in Prisma to mirror it.
4. **Data-driven entitlements.** `plan.service.ts:99-116` is a hardcoded switch over 6 camelCase keys with `default: return false`. It cannot see the 21-slug registry. Adding a billable module today means editing that function. Replace it with a lookup over `FEATURE_REGISTRY` slugs.
5. **Replace the `999`.** Paid-tier slots must become "what you've paid for" rather than unlimited.
6. **Proration on toggle.** Turning a module on mid-period should charge prorated; turning it off should stop billing at period end (the copy on the pricing page and FAQ promises exactly this).
7. **Refund/dispute handling.** `dodo-webhook.controller.ts` logs `payment.refunded` and `payment.dispute.*` and changes nothing. A chargeback currently has zero effect on entitlements.

Also worth closing while in here: the two feature vocabularies (6 camelCase plan keys vs 21 kebab-case registry slugs) with no mapping table, and `@RequireFeature` + `SubscriptionGuard`, which protects exactly one controller and is otherwise vestigial.

---

## 5. Where the copy lives

All plan/module/FAQ copy is in **`frontend/src/lib/config/pricing.ts`**. Before this, it was hardcoded in five places that had already drifted:

- the public pricing page's `plans[]`
- the same page's separate `comparisonFeatures[]`
- `upgrade-prompt-dialog.svelte` (claimed Pro = 5 outlets / 15 members)
- the pricing page's tier cards (claimed Pro = 3 locations / 10 staff)
- `getPlanFeaturesList()` in the API client

They disagreed with each other and with the seeded plan. Rule going forward: **prices and limits come from the API; positioning copy comes from `pricing.ts`; nothing is hardcoded in a page.**

That rule is enforced structurally, not just by convention: the outlets / team / orders rows of the comparison table are **derived from plan data at render time** and prepended to `COMPARISON_ROWS`, and the tier bullets no longer repeat the numbers the cards already show. So the table cannot contradict the cards, and a seed change moves both.

If you add a feature slug to `apps/api/.../feature-registry.ts`, add it to `MODULE_CATALOGUE` too — that's what the pricing page and the billing modules tab render.

---

## 6. Surface layout

`/dashboard/subscriptions` and `/dashboard/billing` were ~90% duplicates (same fetch, same status badge, same plan+price block, a byte-identical portal handler). Merged into one destination:

- **`/dashboard/billing`** — Plan & modules
- **`/dashboard/billing/usage`** — outlet / order / team meters
- **`/dashboard/billing/invoices`** — payment portal + billing details

`/dashboard/subscriptions` now 308-redirects to `/dashboard/billing`.

**Do not delete `/dashboard/subscriptions/result`.** The backend hardcodes it as the Dodo checkout return URL (`subscription.service.ts:143`). Moving it requires a coordinated backend change, and deploying the frontend first would break in-flight checkouts.
