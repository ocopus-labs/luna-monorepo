# Subscription checkout result

- **Route:** `/dashboard/subscriptions/result` · **File:** `frontend/src/routes/(protected)/dashboard/subscriptions/result/+page.svelte` (+ `+page.server.ts`)
- **Area:** `(protected)/dashboard` › billing (the Dodo return URL)

## Purpose
The page Dodo returns the user to after checkout. It waits for the subscription webhook to activate the plan, then shows success. If activation doesn't arrive, it shows a "cancelled / not completed" outcome.

## Access
- **Who:** any signed-in user.
- **Redirects and guards:** inherited (login redirect).
- **Path contract:** the backend hardcodes this path. `subscription.service.ts#createCheckoutSession` sets `returnUrl = ${appUrl}/dashboard/subscriptions/result?from=checkout`, unless the client passes `returnUrl`, which the UI never does. **Don't move the route without a coordinated backend change.**
- **Sibling routes:**
  - `/dashboard/subscriptions` returns a `308` redirect to `/dashboard/billing`.
  - `/dashboard/subscriptions/cancelled` and `/success` return a `307` redirect here with the query string preserved (see [success](../success/page.md)).

## Inputs
- **Route params:** none.
- **Query params:**
  - `from=checkout`, added by the backend.
  - Any params Dodo appends (e.g. `subscription_id`, `status`).
  - **None of them are read.**
- **Parent layout data used:** `subscription` (from `GET /subscription/me`, server-side, uncached).

## Data loaded
| When | Call | Purpose | Notes |
|---|---|---|---|
| server load | parent `GET /subscription/me` | Starting state | SSR fetch. The client cache isn't involved. |
| client poll | `GET /subscription/me` (`subscription.ts#getMySubscription`) | Detect activation | Every 2s, up to 15 tries (about 30s). Goes through the **30s client GET cache**; see notes. |

## Client state
- `status`: `'processing' | 'success' | 'cancelled'`. It starts as `processing`.
- `pollCount`, with `maxPolls = 15` and `pollInterval = 2000`.
- `subscription`, `initialPlanId`, `initialStatus` (the last one is unused).
- `plan` and `features`: the plan and its features list (`getPlanFeaturesList`).

## Flow
1. On mount, if the loaded subscription is already on a non-free plan with `status === 'active'`, the page goes straight to `success`.
2. Otherwise it polls. The first non-free subscription with `status === 'active'` sets `success` and stops polling.
3. After 15 polls still `processing`, it sets `cancelled`.
4. The polling interval is cleared on destroy.

**End-to-end payment flow:**
1. On billing, `POST /subscription/checkout {planSlug}` returns a `checkoutUrl`.
2. Dodo hosts the checkout.
3. Dodo redirects back here.
4. Separately, Dodo calls `POST /webhook/dodo`. It is signature-verified on the raw body and deduplicated through `WebhookEvent`. `subscription.active` or `updated` updates the `Subscription` row.
5. `GET /subscription/me` reflects the change.

## User actions
| Action | Preconditions | Call | On success | On failure |
|---|---|---|---|---|
| Go to dashboard | success | — | `/dashboard` | — |
| View businesses | success | — | `/dashboard/businesses` | — |
| Manage subscription | success | — | `/dashboard/subscriptions`, which redirects to billing | — |
| Try again | cancelled | — | `/dashboard/subscriptions`, which redirects to billing | — |
| Contact support | cancelled | `mailto:PUBLIC_SUPPORT_EMAIL?subject=Subscription Help` | — | — |

## UI states
- **Processing:** "Processing payment… usually takes a few seconds".
- **Success:** the plan name, price per month and the features list.
- **Cancelled:** "payment not completed", with reasons to upgrade, try-again and support actions.

## Realtime
- Polling every 2s, 15 times. There's no socket.
- In practice the client cache (FE §4) makes **only the first poll a real request** (see [api-client.md](../../../../../global/api-client.md) and [realtime.md](../../../../../global/realtime.md)). The later polls return the cached response for up to 30s.

## Validation rules
None.

## Navigation
- **Reached from:** the Dodo checkout redirect, and the legacy `/subscriptions/success` and `/cancelled` redirects.
- **Links / goes to:** `/dashboard`, `/dashboard/businesses`, `/dashboard/billing` (via the redirect), and support email.

## Known issues and rebuild notes
- **FE §4: polling is broken by the 30s client GET cache.**
  - If the webhook lands after the first poll, every later poll returns the stale "free/inactive" response.
  - After about 30s the page declares **"cancelled" for a payment that succeeded**.
  - Fix: use an uncached client for pollers, or clear `GET /subscription/me` from the cache before each poll. (09-frontend-contract §4, P0.)
- **"Timed out" is treated as "cancelled".** The rebuild should show a distinct "still processing, we'll email you / check billing" state. It should also offer a manual re-check and keep polling with backoff.
- **Upgrades from a paid plan show false success.**
  - The check is "any active paid plan", so a user already on a paid plan who upgrades sees success immediately, with the *old* plan.
  - `initialPlanId` is captured but the `planChanged` condition is OR'd with the plain active check, which makes it meaningless.
  - Compare against the target plan instead. Pass it in the return URL, or read the Dodo `subscription_id` / `status` params.
- **Dodo's return params are ignored.** If Dodo signals cancel or failure in the query, the page still waits about 30s.
- **Old links still point to the deprecated route.** `goToSubscriptions` / `tryAgain` link to `/dashboard/subscriptions`. Link to `/dashboard/billing` directly.
- **No subscription invalidation.** The layout's `subscription` (sidebar and banners) isn't invalidated after success. Call `invalidateAll()` or `invalidate` the dashboard layout so the plan badge updates.
- **This page ignores two Dodo events.** `subscription.past_due` and `payment.failed` are handled by the webhook but never surfaced here.

## Must fix in the rebuild

| ID | Priority | Problem today | Required behaviour | Source |
|---|---|---|---|---|
| `DASHBOARD-SUBSCRIPTIONS-RESULT-MF-01` | P0 | Polls go through the 30 s GET cache; a payment that succeeded after the first poll is shown as *cancelled*. | Uncached polling. | FE §4, `result/+page.svelte:46` |
| `DASHBOARD-SUBSCRIPTIONS-RESULT-MF-02` | P1 | An upgrade from a paid plan shows success at once with the old plan (`planChanged` is OR'd away). | Succeed only when `GET /subscription/me` shows the target plan. | `result/+page.svelte:53-57` |
| `DASHBOARD-SUBSCRIPTIONS-RESULT-MF-03` | P1 | A timeout is reported as *cancelled*. | Distinct *still processing* state with manual re-check and backoff. | Known issues |
| `DASHBOARD-SUBSCRIPTIONS-RESULT-MF-04` | P1 | Dodo return params (`subscription_id`, `status`) are ignored. | Use them to short-circuit failure and cancel. | Known issues |
| `DASHBOARD-SUBSCRIPTIONS-RESULT-MF-05` | P1 | The layout's `subscription` isn't invalidated after success. | Re-fetch the layout data. | Known issues |
| `DASHBOARD-SUBSCRIPTIONS-RESULT-MF-06` | P2 | Actions link to the deprecated `/dashboard/subscriptions`. | Link to `/dashboard/billing`. | Known issues |

## Should add

| ID | Priority | Capability | Backend support | Source |
|---|---|---|---|---|
| `DASHBOARD-SUBSCRIPTIONS-RESULT-SA-01` | P1 | Remember the target plan before leaving for checkout (the backend appends only `?from=checkout`) and confirm against it. | existing (client-side) | `subscription.service.ts#createCheckoutSession` |
| `DASHBOARD-SUBSCRIPTIONS-RESULT-SA-02` | P2 | Show `past_due` from `GET /subscription/me` as a payment-failed outcome. | existing | Known issues |
