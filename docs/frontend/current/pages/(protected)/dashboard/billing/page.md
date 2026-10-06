# Billing: plan and modules

- **Route:** `/dashboard/billing` · **File:** `frontend/src/routes/(protected)/dashboard/billing/+page.svelte` (section layout `billing/+layout.server.ts`, `billing/+layout.svelte`)
- **Area:** `(protected)/dashboard` › billing (tabs: Plan & modules · [Usage](usage/page.md) · [Invoices](invoices/page.md))

## Purpose
Shows the account's current subscription and the available plans, and starts a Dodo checkout to change plan. It also lists the add-on module catalogue, which is informational only.

## Access
- **Who:** any signed-in user. The subscription is per user account, not per business. No role or feature gate applies.
- **Redirects and guards:** inherited from the dashboard layout (login redirect). See [dashboard](../page.md).

## Inputs
- **Route params:** none.
- **Query params:** none.
- **Parent layout data used:**
  - `subscription`, from the dashboard layout (`GET /subscription/me`).
  - `plans` and `usage`, from the billing layout.

## Data loaded
| When | Call | Purpose | Notes |
|---|---|---|---|
| billing layout (server) | `GET /subscription/plans` (`subscription.ts#getSubscriptionPlans`) | Plan cards | `@AllowAnonymous`, server `@HttpCacheTTL(300)`. Failure → `[]`. |
| billing layout (server) | `GET /subscription/usage` (`#getSubscriptionUsage`) | Used by the Usage tab | Failure → `null`. Loaded once and shared by all three tabs. |
| parent | `GET /subscription/me` | Current plan and status | From the dashboard layout |

Static copy comes from `lib/config/pricing.ts`: `TIER_COPY` (tier highlights and the "Most popular" flag), `ADDON_MODULES`, `MODULE_GROUP_LABELS` and `BILLING_SCOPE` ("per outlet").

## Client state
- `busySlug`: the plan whose checkout is starting. It blocks concurrent clicks.
- `error`: the checkout error message.
- `downgradeDialogOpen` and `downgradeTargetSlug`.
- Derived values:
  - `isCurrent`: the slug matches the current plan.
  - `isUpgrade`: the plan's `sortOrder` is above the current plan's. With no subscription, anything other than `free` counts.
  - `isDowngrade`: the plan's `sortOrder` is below the current plan's.
  - `statusBadge` maps subscription status: `active → Active`, `trialing → Trial`, `past_due → Past due`, `canceled → Cancelled`. Anything else is shown raw.
- Layout state: `openingPortal`. `hasBillingAccount = subscription.hasBillingAccount`.

## User actions
| Action | Preconditions | Call | On success | On failure |
|---|---|---|---|---|
| Upgrade to plan | Plan is above the current one | `POST /subscription/checkout` `{planSlug}` (`#createCheckout`) | Full-page redirect to `checkoutUrl` (Dodo). Dodo returns the user to `/dashboard/subscriptions/result?from=checkout` (see [result](../subscriptions/result/page.md)). | Inline error alert. 400 if the plan has no `dodoProductId`. |
| Downgrade to plan | Plan is below the current one | Confirm dialog, then **the same `POST /subscription/checkout`** | As above | As above |
| Contact for plan | Plan is neither above nor below (e.g. an enterprise tier) | — | Goes to `TIER_COPY.href` or `/contact` | — |
| Payment portal (header) | `hasBillingAccount` | `POST /subscription/portal` (`#getCustomerPortalUrl`) | Opens `url` in a new tab | Toast |
| Manage modules | — | — | Goes to `/dashboard/businesses`. Modules are toggled per outlet in each business's settings. | — |

## UI states
- **Past due:** a "Payment failed" alert pointing to the payment portal.
- **Cancel scheduled:** when `cancelAtPeriodEnd`, a notice says the account moves to Starter at period end.
- **Current plan card** shows the price when above 0, the renewal or cancel date (`currentPeriodEnd`, formatted `en-IN`) and the tier copy.
- **No plans** (plans fetch failed): an empty message in place of the cards.
- **Busy:** a spinner on the clicked plan's button.
- **Downgrade confirm:** lists the limits that change (orders/month, outlets, team members) and says it takes effect at period end with data kept.

## Realtime
None.

## Validation rules
None client-side. The server rejects plans that can't be bought.

## Navigation
- **Reached from:**
  - the sidebar
  - the dashboard plan link and upgrade strip
  - the Usage alerts
  - the empty Invoices state
  - the `/dashboard/subscriptions` redirect (308)
- **Links / goes to:**
  - the Dodo checkout (external)
  - the Dodo portal (new tab)
  - `/dashboard/businesses`
  - `/contact`

## Design references

Visual references (inspiration, not spec; see [design-refs/README.md](../../../../../design-refs/README.md)): [R01](../../../../../design-refs/R01-shell-sidebar-transactions-table.png) · [R13](../../../../../design-refs/R13-settings-section-form-completion.png)

- **Page header (R01):** title and subtitle; on the right, "Payment portal" (only when `hasBillingAccount`) as the secondary action. No period picker or export: nothing here is filtered.
- **Current-plan card (R01 plan card):** plan `displayName`, `priceMonthly` in ₹ with `en-IN` grouping, status from the full enum, and the renewal or cancel date (`currentPeriodEnd`, `cancelAtPeriodEnd`). With `past_due`, plan changes are disabled and "Update payment method" (portal) is the primary action.
- **Plan choice (R13 radio cards):** one card per plan from `GET /subscription/plans`, with the current plan marked. Picking a paid plan runs change-plan (`DASHBOARD-BILLING-SA-01`); checkout is used only when there's no paid subscription. Moving to free is the cancel flow (`DASHBOARD-BILLING-SA-02`). Each card lists its limits with the user's current count (`DASHBOARD-BILLING-SA-04`).
- **Modules (R13 "Upgrade plan" badge):** a feature above the current tier carries "Requires <tier>". "Manage modules" goes to the business's `settings/features`.
- **Don't copy:** R01's "Pro plan ends in 10 days" trial countdown (trials aren't implemented, IDT-39).

## Known issues and rebuild notes
- **There's no real plan-change path.**
  - Upgrades and downgrades both create a *new* Dodo checkout. `POST /subscription/change-plan` is never called, and `subscription.ts` has no function for it.
  - The backend `changePlan` uses Dodo's change-plan API for an active subscription and only falls back to checkout otherwise.
  - Today a paying user who changes plan can end up with a second subscription.
  - The downgrade dialog's "takes effect at the end of your current billing period" is not what the code does.
  - Rebuild: call `/subscription/change-plan`. Handle `{message}` (changed in place) vs `{checkoutUrl}` (redirect). Invalidate `GET /subscription/me` afterwards. (09-frontend-contract §2.)
  - `change-plan` changes in place only when the subscription is `active` **and** has a `dodoSubscriptionId`; otherwise it returns `{checkoutUrl, message}`. `{message}` doesn't mean the row has changed yet: the webhook updates it. The free plan has no `dodoProductId`, so a move to free 400s on both endpoints and must go through cancel.
- **There's no cancel UI.** `cancelSubscription` (`POST /subscription/cancel`) exists in `lib/api/subscription.ts` but nothing calls it. Users can only cancel through the Dodo portal, and only if `hasBillingAccount`. `POST /subscription/cancel` calls Dodo, sets `cancelAtPeriodEnd` (period end, not immediate) and returns `{message, success, cancelAtPeriodEnd: true}`. It 400s on the free plan and 404s with no active subscription. No endpoint undoes a scheduled cancel.
- **`GET /subscription/business/:businessId` is unused.**
- **Status mapping:** the backend may send other statuses (e.g. `cancelled` with two Ls, `expired`). The fallback badge shows them raw. Use a complete enum in the rebuild.
- **The Dodo webhook is the source of truth.** `/webhook/dodo` handles `subscription.active`, `updated`, `cancelled`, `past_due` and `trialing`, plus `payment.succeeded`, `failed`, `refunded` and `dispute.*`. The UI must never assume a plan changed until `GET /subscription/me` says so.
- **`returnUrl` is open.** `CreateCheckoutDto.returnUrl` accepts any `@IsUrl()`, and the backend appends `?from=checkout` to it. The UI never sends it; the rebuild must not either, and the backend should allowlist it.

## Must fix in the rebuild

| ID | Priority | Problem today | Required behaviour | Source |
|---|---|---|---|---|
| `DASHBOARD-BILLING-MF-01` | P0 | Upgrade and downgrade both open a new Dodo checkout; a paying user can end up with two subscriptions and be billed twice. | Use `POST /subscription/change-plan`; never open a second checkout while a paid subscription is active. | `billing/+page.svelte:65`, 09-frontend-contract §2 |
| `DASHBOARD-BILLING-MF-02` | P1 | The downgrade dialog promises *takes effect at period end, data kept*; nothing implements that. | Copy must match what change-plan and Dodo actually do. | `billing/+page.svelte:75` |
| `DASHBOARD-BILLING-MF-03` | P1 | Downgrading to free goes to checkout, which 400s (the free plan has no `dodoProductId`). | A move to free is the cancel flow. | `subscription.service.ts#createCheckoutSession` |
| `DASHBOARD-BILLING-MF-04` | P1 | The plan badge in the layout isn't refreshed after a change, and the UI may assume success early. | Re-fetch `GET /subscription/me` after every billing action; trust only it (the webhook is the source of truth). | Known issues |
| `DASHBOARD-BILLING-MF-05` | P1 | Status badge maps 4 statuses and shows anything else raw. | Full status enum from the shared contract package. | Known issues |
| `DASHBOARD-BILLING-MF-06` | P2 | The portal opens with `window.open` after an await; popup blockers eat it. | Open synchronously or navigate the tab. | [invoices](invoices/page.md) |
| `DASHBOARD-BILLING-MF-07` | P2 | A failed plans fetch reads as *no plans*. | Error state with retry. | `billing/+layout.server.ts` |

## Should add

| ID | Priority | Capability | Backend support | Source |
|---|---|---|---|---|
| `DASHBOARD-BILLING-SA-01` | P0 | Plan change: `POST /subscription/change-plan {planSlug}`. `{message}` means changed in place via Dodo (only when `active` with a `dodoSubscriptionId`); `{checkoutUrl, message}` means redirect to checkout. Then poll `GET /subscription/me` for the target plan. | existing | `subscription.controller.ts:141`, 09-frontend-contract §2 |
| `DASHBOARD-BILLING-SA-02` | P0 | Cancel subscription: confirm dialog, then `POST /subscription/cancel`; show *cancels on <currentPeriodEnd>* from `cancelAtPeriodEnd`. Handle 400 (free plan) and 404 (none). | existing; undo needs backend work | `subscription.controller.ts:164`, `lib/api/subscription.ts#cancelSubscription` (uncalled) |
| `DASHBOARD-BILLING-SA-03` | P2 | Per-business subscription view (`GET /subscription/business/:businessId`) if billing stays per outlet. | existing, unused | 09-frontend-contract §2 |
| `DASHBOARD-BILLING-SA-04` | P2 | Plan cards built from the plan rows, not the static `TIER_COPY`: limits (outlets, team members, orders per month; unlimited / not-included semantics) with the user's current usage beside each, so a downgrade shows what would exceed the new limit. | existing: `GET /subscription/plans` (`maxLocations`, `maxTeamMembers`, `maxOrdersPerMonth`, `features`) and `GET /subscription/usage` | design-refs R13 |
