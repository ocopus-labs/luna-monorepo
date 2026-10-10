# Platform admin and billing: design brief

- **Status:** proposal, 2026-10-10. This is the build spec for the PRD 18 web UI (the super-admin console `/admin/*` and the owner's billing) and the API work it needs on `feat/platform-admin-api`. Nothing here is built yet.
  - Behaviour comes from [PRD 18](../prd/18-platform-admin.md) (`ADM-FR-*`, `BIL-FR-*`). Where they disagree, the PRD wins unless a decision in §16 says otherwise.
  - **This brief changes PRD 18 at its core** (user decision, 2026-10-10: *"why someone who only owns one business need the plan for multiple businesses"*): **the plan belongs to the business, not the account.** Today `Subscription.userId` is the billing key and `SubscriptionPlan` carries account limits (`maxLocations`, `maxTeamMembers`, `maxOrdersPerMonth`). From phase A every business has its own subscription, its own limits, its own trial/free state and its own Dodo subscription; the account page becomes a list of businesses with their plans. Places that need a PRD or API change are marked **[PRD]** or **[API]** and listed in §12 and §16.1.
- **Builds on:** [00-foundations.md](../prd/00-foundations.md) §4 (capability map), §6.1 (`Section` states), §7 (codes), §8 (money paths and idempotency), §12 (money, time), §15 (exports and URLs); [01-auth-accounts.md](../prd/01-auth-accounts.md) (account shell, `AUTH-FR-10` plan intent); [account-area.md](account-area.md) (the shipped `/dashboard/billing` page, `PlanSummary`, `PlanCards`, `UsageMeters`, `planAction()`, the result page); [analytics-brief.md](analytics-brief.md) §3 (metric rigour), §7.1 (`src/lib/reporting`); [finance-brief.md](finance-brief.md) (`FigureStrip`, `PeriodStepper`); [17-franchise.md](../prd/17-franchise.md) (`FRN-FR-04/08/23` plan gates).
- **Evidence:**
  - An audit of `apps/api/src/modules/{admin,subscription,account,business,mail,announcement,team,order,customer-order,franchise,kitchen-station}`, `src/lib/{auth,common,queues,reporting}`, `prisma/schema.prisma`, `prisma/seed.ts`, `main.ts`, `app.module.ts` and `packages/domain/src/feature-registry.ts` on `dev` @ `a598cdb`. Findings with `file:line` are in §14 (paths relative to `apps/api/` unless they start with `packages/`).
  - What exists in `apps/web` today: the account area from #48/#49 — `/dashboard/billing` (plan summary, usage, plan cards, cancel, portal), `/dashboard/billing/{usage,invoices}` 308 into it, `/dashboard/subscriptions/result`, built on `lib/account/billing/{PlanSummary,PlanCards,UsageMeters}.svelte` and `copy.ts`. **No `/admin` routes exist** in the rebuild. The legacy admin UI is documented under [../current/pages/(protected)/admin/](../current/pages/(protected)/admin/README.md) and reviewed in [../_review/account-platform.md](../_review/account-platform.md).
  - Dodo Payments' documentation (subscriptions, change-plan, webhooks, B2B tax IDs, add-ons), read 2026-10-10; facts used are quoted in §3.3 and §5.
  - Refero screens in §1.
- **Rules that don't bend:**
  - semantic tokens only; status in `success` / `warning` / `destructive` with the word beside the colour; Solar icons via `<Icon>`;
  - **minimal cards**: figures are `FigureStrip`s, lists are divided rows, tables are tables; boxed = dialogs, sheets, the plan-summary accent panel (as built) and the drawer;
  - every figure is a **server** aggregate, one definition from §7, labelled with it ("MRR", "Collected", "Tenant sales"); no `reduce` over money in `apps/web`;
  - **one currency per figure**; mixed currencies are per-currency buckets, never summed (INR only at launch, `en-IN`, lakh grouping);
  - money is integer **paise** on the wire for platform billing figures (`amountPaise`), formatted by `formatMoney`;
  - platform month and day boundaries are **Asia/Kolkata** (D20); every range is `[start, nextStart)`;
  - **every admin mutation and every admin read of tenant data writes a platform audit row in the same transaction** (BE-PA-01);
  - Dodo is the source of truth for anything billed; the database mirrors it and never claims a state Dodo hasn't confirmed;
  - light and dark on every screen; WCAG 2.2 AA; targets ≥ 44 px.

The console is where we find out what's wrong with a customer before they tell us, and fix it without making it worse. Billing is where an owner decides one outlet at a time what it's worth paying for. Both must be boringly correct: a number on the admin overview has one meaning, and a plan state on the owner's screen is the one Dodo will charge.

---

## 1. Research

Refero screens opened and studied (images, not listings), 2026-10-10.

| Source | Took | Left |
|---|---|---|
| Weights & Biases subscriptions (`58826eae-4ef1-4f14-b5a4-79b23de1da3c`) | One block **per billed entity** (team / personal), each with plan + status on the left, usage on the right, its own Upgrade action: exactly the per-business account billing list | Bordered card per entity (we use divided rows, one row per business, details on the business's own billing page) |
| Zendesk subscription (`9262b3bd-ad4b-4add-a189-3a410bec7873`) | A table of products with plan, trial days left and cost, and a total row | The total row summing (we never total across businesses on the owner page: each is billed separately) |
| Lemon Squeezy subscribers (`17e99e23-7457-4548-97e5-8c8edba58d9c`) | Searchable subscriber table with a right-hand **drawer**: name, status pill, First seen / Revenue / MRR as an inline strip, then a **timeline** of lifecycle events | Avatar-led header |
| RevenueCat overview (`ce88c8e3-…`, `2a3d861b-…`) | The six platform figures an operator scans (active trials, active subscriptions, MRR, revenue, new customers) above a recent-transactions table | Six boxed KPI cards (we use one `FigureStrip`) |
| Mercury user activity (`da0ff7bb-32ed-4295-a044-4edbcc3b0745`) | The audit log as a dense table: time, actor, event with icon, source, IP; Filters + month chip; "Export filtered" | — |
| Stripe security history (`4e3c7127-…`) | Expandable audit rows revealing before/after details; clicking an actor filters by them | Geolocation maps |
| Cal.com impersonation (`0fd463b1-4268-44c3-9a57-91e07efe36db`) | Support access as an explicit, user-visible concept | A per-user opt-in toggle at launch (D16 explains why we notify instead) |

### 1.1 What we draw from it
- Per-entity billing rows on the account page; the full billing surface lives with the entity (the business).
- Admin lists are tables with a drawer for detail and a timeline that interleaves billing events, webhook events and admin actions.
- One inline strip of platform figures, each a link into its list.

### 1.2 What we're avoiding
- A "total you pay" on the owner page (businesses are billed separately; a total invites the question "why two charges").
- KPI card grids, gauges, donuts; MRR as a vanity number without its movement.
- Admin "God mode" edits that only change our database.

---

## 2. Scope

### 2.1 Information architecture

**Admin console** (`/admin/*`, SUPER_ADMIN only, its own shell: rail + page plane, same planes as the account shell):

| Group | Screens |
|---|---|
| Overview | pa01 Overview |
| Customers | pa02 Businesses · pa03 Business detail · pa04 Users · pa05 User detail |
| Billing | pa06 Subscriptions (by business) · pa07 Subscription drawer · pa08 Plans · pa09 Plan editor · pa10 Revenue |
| Platform | pa11 Analytics · pa12 Monitoring · pa13 Webhooks · pa14 Webhook detail · pa15 Audit log |
| Comms and config | pa16 Announcements · pa17 AI providers · pa18 Settings (maintenance) |
| Cross-shell | pa19 Impersonation banner + start/stop · pa20 Maintenance banner and `/maintenance` |

**Owner billing** (account + business shells):

| Where | Screens |
|---|---|
| `/dashboard/billing` (account) | pa21 Businesses and plans (replaces the single-plan page from #48/#49) |
| `/[business]/[slug]/settings/billing` (business) | pa22 Plan and billing for this business: summary, usage, plans, invoices, billing details (GSTIN), cancel/resume |
| `/dashboard/subscriptions/result?business=<id>` | pa23 Result (as built, now per business) |
| account and business shells | pa24 Plan-state banners per business |
| business setup / new business | pa25 Trial notice on creation |

### 2.2 In
- **Per-business billing** (§3): data model, migration of existing account subscriptions, Dodo mapping, gating, trials, GST billing details, the owner UI changes, admin "subscriptions by business".
- PRD 18 ADM-FR-01..33 and BIL-FR-01..17, re-read per business (BIL-FR-01 `GET /subscription/me` becomes `GET /business/:id/billing/subscription`; §15).
- The subscription state machine (§4), webhook rewrite (§5), plan/feature/limit matrix and one enforcement path (§6), platform metrics (§7), role matrix (§8), impersonation (§9), maintenance (§10), system email (§11).

### 2.3 Out, and why
- **What #48/#49 already ships and we only re-point:** `PlanSummary`, `PlanCards`, `UsageMeters`, `planAction()`, the cancel confirm, the portal opener (BIL-FR-11), the result page polling (BIL-FR-08). They move from account scope to business scope; their look doesn't change.
- Consolidated invoices across businesses and volume discounts (D12).
- Yearly billing at launch (D10): seeded yearly prices have no Dodo product.
- A separate `support` platform role (D15).
- Free-form admin email broadcast (D18); announcements stay in-app.
- Undo of a scheduled cancel beyond `resume` (exists: `POST /subscription/resume`); retention offers.
- Franchise-level subscriptions (`Subscription.franchiseId`, `schema.prisma:2211`): unused, each location pays its own plan (D12/D13).
- Non-INR currencies, non-Indian billing addresses, SMS (PRD 18 §3).
- Platform switches other than maintenance (BE-38).

---

## 3. Per-business billing (the core change)

### 3.1 Data model

`subscriptions` becomes **one live row per business** (migration `20261023100000_business_billing`, §13):

| Column | Change |
|---|---|
| `restaurant_id` | **new**, FK → `restaurants`, NOT NULL after backfill |
| `billing_user_id` | **renamed** from `user_id`: the payer (owner at checkout); the Dodo customer is per payer (`dodo_customer_id`) |
| `status` | CHECK in `trialing, active, past_due, on_hold, canceled, expired, failed` (today a free string: `active, past_due, canceled, trialing`, `schema.prisma:2189`) |
| `source` | **new**: `free`, `trial`, `dodo`, `comp` (migration complimentary), `admin` (manual, D-flagged) |
| `billing_interval` | **new**: `month` (only value at launch) |
| `past_due_ends_at` | **new**, from `subscription.past_due` (`past_due_ends_at`, not returned by Dodo's GET: store it) |
| `pending_plan_id`, `pending_plan_effective_at` | **new**: a scheduled downgrade (`effective_at: next_billing_date`) |
| `comp_until` | **new**: end of the migration complimentary period (§3.2) |
| `last_event_at` | **new**: `timestamp` of the last applied Dodo event (out-of-order guard, §5) |
| `tax_id`, `billing_legal_name`, `billing_state_code`, `billing_pincode` | **new**: snapshot sent to Dodo (§3.7) |
| `franchise_id` | left in place, unused |

- **Live-row uniqueness:** `CREATE UNIQUE INDEX subscriptions_one_live_per_business ON subscriptions (restaurant_id) WHERE status IN ('trialing','active','past_due','on_hold')`. A `canceled`/`expired` row is history; the business always has exactly one live row (a Free row counts as live, `status = active`, `source = free`, period `NULL`).
- **Plan limits are per business** (`subscription_plans`): `max_team_members` and `max_orders_per_month` apply to the one business; `max_locations` is **deprecated** (column kept one release, read by nothing; D6). `-1` stays the storage sentinel; the API keeps `null` = unlimited, `0` = not included (`subscription.mapper.ts:59-61`).
- **Usage:** `usage_records` keyed `(restaurant_id, period_start)` (calendar month, Asia/Kolkata), no longer by subscription (today `@@unique([subscriptionId, restaurantId, periodStart])`, `schema.prisma:2241`), so a plan change mid-month doesn't split the count.
- **New tables:** `trial_grants` (§3.4), `subscription_payments` (Dodo payments mirror: invoices and collected revenue, §3.7, §7), `subscription_mrr_events` (MRR movement ledger, §7), `platform_audit_logs` (§8).
- **One resolver:** `src/lib/billing/entitlement.ts` (shared utility, no `@Injectable`): `resolveEntitlement(prisma, restaurantId, now)` → `{ plan, tier, status, entitled: 'paid'|'trial'|'grace'|'free', periodEnd, cancelAtPeriodEnd, pendingPlan }`. It replaces the three disagreeing readers — `getActiveSubscription` (`subscription.service.ts:65-77`), `getSubscriptionForRestaurant` (`usage-tracking.service.ts:89-95`), `getBusinessTier` (`business/business.service.ts:915-925`) — and is cached in the existing business-context access cache keyed by `restaurantId` (invalidated per business by the webhook, not per owner as `invalidateOwnerBusinesses` does today, `lib/common/utils/access-cache.util.ts:375-393`).

### 3.2 Migrating existing account subscriptions

Recommended default (D5): **every business an account subscriber owns today keeps the owner's current plan, free, until the owner's next renewal; after that each business is billed on its own.**

1. **Free accounts** (no paid Dodo subscription): every owned business gets a Free row. No email.
2. **Paid accounts:** for each owner with a live paid subscription:
   - The **primary business** — the oldest `active` business they own — takes over the existing row (`restaurant_id` set, `source = dodo`, Dodo subscription untouched, `metadata.restaurant_id` PATCHed onto the Dodo subscription). Nothing about the charge changes, so no proration and no credit.
   - Every **other** business they own gets a row on the same plan with `source = comp`, `comp_until = currentPeriodEnd` of the primary, no Dodo id.
   - Before `comp_until` the owner may swap which business is primary once (pa21 "Move this plan to…"); the swap is a `metadata` PATCH plus two row updates in one transaction, audited.
   - At `comp_until`, each comp business with no paid subscription of its own drops to Free; extras over the Free tier enter the existing 7-day read-only grace (`Restaurant.featureGraceExpiresAt`, `lib/common/guards/feature-access.guard.ts:53-66`); members over the Free seat count keep access, new invites are refused.
   - Emails to the billing user (§11, respect `MAIL_DELIVERY`): at migration ("Your plan now belongs to <primary>; <n> other businesses stay on <plan> free until <date>"), at T-14 and T-3 days, and at T0 with one "Keep <plan> for <business>" link per business (each opens that business's checkout; RBI e-mandates need a new mandate per subscription, so we can't charge a new subscription without the owner's checkout).
   - **Grandfathering:** none beyond the comp period (D5). An owner on a plan since retired keeps the plan id on the primary (plans are versioned, D22).
3. **Owners with no business** but a paid subscription (possible today): the row is left on the user with `restaurant_id` NULL, flagged in pa06 "Needs a business"; support cancels at period end with a notice. The NOT NULL constraint is added in phase B after this queue is empty.
4. The backfill runs inside the migration's data step for the row moves and as a one-off script (`scripts/migrate-business-billing.ts`, idempotent, dry-run first) for the Dodo `metadata` PATCH and emails, because those call out.

### 3.3 Dodo mapping: one subscription per business (D2)

- **One Dodo subscription per business**, same Dodo customer per payer. `metadata = { restaurant_id, billing_user_id, plan_slug, env }` (server-written at checkout, signed in the webhook).
- **Rejected: one subscription with `quantity` or seat add-ons.** Dodo's add-ons carry one quantity at one product's price, so businesses on different plans can't share one; cancelling one outlet becomes a quantity change with credits that "are not transferable between subscriptions"; and a per-business GSTIN and billing state can't be set per unit (§3.7). Add-ons stay available later for extra seats inside one business.
- Dodo facts this relies on: `subscription.*` events include `renewed`, `on_hold`, `past_due` (with `past_due_ends_at`, only when the grace period is enabled in Dodo settings: we enable it at 7 days, D9), `plan_changed`, `cancelled`, `expired`, `failed`, `updated`; change-plan takes `proration_billing_mode` (`prorated_immediately`, `full_immediately`, `difference_immediately`, `do_not_bill`) and `effective_at` (`immediately` | `next_billing_date`; a second scheduled change 409s until the first is deleted); `cancel_at_next_billing_date` via `PATCH /subscriptions/{id}`; plan changes are rejected while `past_due`; INR e-mandates have a ₹15,000 default floor (`mandate_min_amount_inr_paise`), above which renewals need the cardholder's approval.
- **To verify with Dodo before phase A ships** (blocker list §17): that `tax_id` and `customer_business_name` can differ per subscription for one customer (the docs show them editable on `PATCH /subscriptions/{id}`, with no customer-level tax id), and Dodo's merchant-of-record status for domestic Indian sales (§3.7).

### 3.4 Plan gating, per business

- **A plan grants, a toggle enables.** The business's plan tier (from `resolveEntitlement`) decides which registry features are *available* (`FeatureDefinition.minimumTier`, `packages/domain/src/feature-registry.ts:229-273`) and how many extra slots it has (`freeExtraSlots` on FREE, `business.service.ts:944`); the owner's toggles (`Restaurant.enabledFeatures`) decide which of those are *on*. `FeatureAccessGuard` checks both: a slug that is enabled but no longer granted (after a downgrade, trial end, comp end or `on_hold`) is read-only for the grace window, then `FEATURE_NOT_IN_PLAN` (403, `{feature, requiredTier}`) and switched off by the expiry job.
- **One mechanism** (D7): `SubscriptionGuard` + `@RequireFeature` (used only on `kitchen-station.controller.ts:31-32`; `api` checked in `mcp/api-key.service.ts:133`) are retired into that check. The plan's `features` JSON becomes display-only and is generated from the registry, so the two can't disagree again (today the seed says Free has `inventory: false`, `prisma/seed.ts:128-140`, while the registry makes inventory and expenses FREE-tier, slot-limited, `feature-registry.ts:133-158`, and nothing enforces the seed's flags).
- **Limits** (`PLAN_LIMIT_REACHED`, 403, `{metric, limit, used, businessId}`), all per business:
  - *Team members:* invite and accept, existing advisory lock (`team/team-invitation.service.ts:563-590`).
  - *Orders per month:* checked **and counted inside the order-creation transaction** with `UPDATE usage_records SET orders_count = orders_count + 1 WHERE restaurant_id = $1 AND period_start = $2 AND (limit = -1 OR orders_count < limit) RETURNING orders_count` (row upserted first); zero rows → `PLAN_LIMIT_REACHED`. Replaces check-then-async-increment in `order/order.service.ts:1461-1469`, `lib/queues/order-events.processor.ts:54-62`, `customer-order/customer-order.service.ts:630,780`, `customer-order/online-order.service.ts:754,1008`. Online and QR orders get the customer-safe copy "This outlet can't take online orders right now".
  - *Locations:* no longer a plan limit (every business pays for itself). `LOCATION_LIMIT_REACHED` (`business.service.ts:109`) is removed; the abuse cap moves to the trial rule (§3.5).
- `@BusinessRoles` for billing writes: BUSINESS_OWNER (and FRANCHISE_OWNER for a franchise location they own); reads of plan name and status: every member, so the banner can show (D21).

### 3.5 New businesses and trials (D4)

- A new business starts on a **Free** row. If its owner has **never had a trial**, it starts a **14-day Pro trial** instead (`status = trialing`, `source = trial`, `trial_end`), app-side: no Dodo subscription and no card until the owner upgrades. pa25 states it on creation ("Pro free for 14 days, then Free unless you choose a plan").
- **Trial once per owner, across all their businesses:** `trial_grants (owner_user_id PK, restaurant_id, plan_id, started_at, ends_at, gstin_key UNIQUE NULL)`. Farming defences, all server-side:
  - the PK: one trial per user account;
  - `gstin_key` (normalised GSTIN, HMAC with the blind-index key): a GSTIN that has already had a trial on any account can't start another;
  - creating a business doesn't start a trial for a user created < 24 h ago without a verified email (Better Auth `emailVerified`);
  - transferring a trialing business to another owner ends the trial (the trial is the owner's, not the business's).
- **Trial end** (hourly job + lazily in `resolveEntitlement`): no paid subscription → Free row, grace as in §3.2. A checkout during the trial starts billing at once (`prorated_immediately`, no Dodo trial), and the trial row is closed.

### 3.6 Multi-outlet owners and franchise (D12, D13)
- **No consolidated invoice and no volume discount at launch.** Each business has its own Dodo subscription, payment and invoice. Owners of 5+ outlets see "Talk to us" on Enterprise (BIL-FR-12). A volume discount, if wanted later, is a Dodo discount code applied at checkout from the third business (server-chosen, never client-sent).
- **PRD 17 franchise:** `checkMultiLocationAccess` (`subscription.service.ts:476-500`) gates franchise creation on `maxLocations`; it moves to a registry feature `franchise` with `minimumTier: PRO`, checked on the **founding business's** plan (FRN-FR-04/08 keep their upgrade CTA, now into that business's billing). Each location keeps its own plan; the franchise console never shows a location's paid features it hasn't bought. `FRN-FR-23`'s location-limit 403 disappears **[PRD]**.
- Ownership transfer (admin `adminTransferOwnership`, `admin.service.ts:2543`, and the team transfer) keeps the subscription on the business, schedules cancel at period end on the old payer's Dodo subscription and asks the new owner to subscribe before that date (email + pa24 banner) (D3).

### 3.7 GST on subscription invoices (D11)
- Dodo issues the subscription invoice (with Dodo's tax details and the tax applied) and returns `invoice_id` / `invoice_url` on the payment; we **don't** issue a second GST invoice for the same charge.
- Per business, the owner fills **billing details** on pa22: legal name, GSTIN (optional; format + checksum validated with the tax module's GSTIN validator), billing state and pincode. Prefilled from the business's tax settings (`registrationNumber`, `tax/tax.service.ts:112`) and address. We send them as `tax_id`, `customer_business_name`, `billing.state`/`zipcode`/`country: IN` at checkout and on change (`PATCH /subscriptions/{id}`), so the place of supply on the invoice is the business's state. Without a GSTIN the invoice is B2C.
- Plan prices are shown **"₹2,499 + 18% GST"** (GST-exclusive) once the Dodo products are configured tax-exclusive; until confirmed the cards say nothing about GST (account-area §7).
- `subscription_payments` mirrors each `payment.succeeded`/`refund.*` (Dodo payment id UNIQUE, `restaurant_id`, `subscription_id`, `amount_paise`, `tax_paise`, `currency`, `invoice_id`, `invoice_url`, `paid_at`, `refunded_paise`), so pa22 lists invoices without opening the portal, and §7 can count collected money.
- **Blocker:** if Dodo is not merchant of record for an Indian business selling to Indian buyers, we must issue our own GST invoices (CGST+SGST intra-state, IGST inter-state, our GSTIN, FY numbering). That would be a separate invoice module and changes D11.

### 3.8 UX changes from #48/#49
- **pa21 `/dashboard/billing`** becomes a list: one divided row per owned business — name and type icon, plan, status pill (Trial · 9 days left / Active / Payment failed / On hold / Cancels 12 Nov / Free), renews or ends on, monthly price, **Manage** → pa22. Above it, the trial line ("Your free trial: used on Bandra, ended 3 Oct" or "available") and, during migration, the comp notice with "Move this plan to…". No account total. Businesses where the user is a member but not owner aren't listed. `/dashboard/billing/{usage,invoices}` 308 to pa21.
- **pa22 `/[business]/[slug]/settings/billing`** is the shipped billing page moved into the business: `PlanSummary` (now this business), `UsageMeters` (team, orders this month; the outlets meter is removed), `PlanCards` (exceed warnings per business), invoices (from `subscription_payments`: date, period, amount incl. GST, "Invoice" link to `invoice_url`), billing details, cancel/resume. Managers see a read-only summary and "Ask <owner> to change the plan".
- **pa06 admin subscriptions** are rows per business (business, payer, plan, status, MRR contribution, renews/ends, source, Dodo id).

### 3.9 What happens to the account-scoped API
`GET /subscription/me`, `/usage`, `POST /checkout`, `/change-plan`, `/cancel`, `/resume`, `/portal` (`subscription/subscription.controller.ts`) return **410 `ENDPOINT_RETIRED`** one release after the business routes ship (§12); `GET /subscription/plans` stays; `GET /subscription/business/:businessId` (cached 60 s and never invalidated, `subscription.controller.ts:92-95`) is replaced by the business route.

---

## 4. Subscription state machine

States per business row. "Entitled" is what `resolveEntitlement` grants.

| State | Meaning | Entitled to |
|---|---|---|
| `active` + `source=free` | Free plan, no period | Free tier |
| `trialing` | App-side trial (§3.5) | trial plan until `trial_end` |
| `active` (paid / `comp`) | Paid by Dodo, or comp until `comp_until` | plan |
| `active` + `cancelAtPeriodEnd` | Cancel scheduled at Dodo | plan until `current_period_end` |
| `past_due` | Renewal failed, Dodo grace open | plan until `past_due_ends_at` (full access, banner) |
| `on_hold` | Grace over or plan-change charge failed; Dodo stopped renewals | Free tier; extras read-only for 7 days |
| `canceled` | Terminal history row | — (a Free row is live) |
| `expired` | Term ended (Dodo) | — (a Free row is live) |
| `failed` | Initial mandate failed; never live | — |

Transitions (each writes `subscription_mrr_events` where MRR changes and `platform_audit_logs` when an admin causes it):

1. **Create business** → Free, or `trialing` if the owner has no `trial_grants` row (§3.5).
2. **Trial end** (`now ≥ trial_end`, no paid sub) → close trial row, new Free row; grace on extras.
3. **Checkout** (from Free or trial only; BIL-FR-03: refused with `ALREADY_SUBSCRIBED` when the business has a live row with a Dodo id) → Dodo `pending`; no local change until the webhook. `subscription.active` (matched by `metadata.restaurant_id` and the Dodo id) → close the Free/trial row, new `active` row, period from `previous_billing_date`/`next_billing_date` (not `created_at`/`expires_at`, BE-PA-13).
4. **Renewal** `subscription.renewed` → period advances; `payment.succeeded` records the payment.
5. **Renewal fails** `subscription.past_due` → `past_due`, `past_due_ends_at` stored. Plan changes disabled (Dodo rejects them) with "Update payment method" (BIL-FR-04).
6. **Grace over / plan-change charge fails** `subscription.on_hold` → `on_hold`; entitlement drops to Free with read-only grace; owner email (§11).
7. **Recovery** (`updatePaymentMethod` charge succeeds) `subscription.active` from `past_due`/`on_hold` → `active`; grace cleared (IDT-08).
8. **Owner cancels** → `PATCH cancel_at_next_billing_date: true`; local `cancelAtPeriodEnd = true` only after Dodo returns 200; `subscription.updated` confirms. **Resume** → PATCH `false`.
9. **Dodo `subscription.cancelled`** → row `canceled`, `canceledAt`; if it was scheduled and `now < current_period_end`, the row stays the entitlement until then (resolver), then the expiry job opens a Free row. Immediate (admin) cancel → Free row now.
10. **`subscription.expired`** → `expired`, new Free row.
11. **Upgrade** (paid → higher price) → `change-plan` `prorated_immediately`, `effective_at: immediately`, `on_payment_failure: prevent_change`; local plan changes on `subscription.plan_changed` only.
12. **Downgrade** (paid → lower paid) → `effective_at: next_billing_date`; `pending_plan_id` stored from the 200; pa22 shows "Changes to Starter on 12 Nov" with "Keep Pro" (DELETE the scheduled change). At effect (`plan_changed`), extras and seats over the new plan go to grace. BIL-FR-06's "Dodo prorates immediately" copy is replaced **[PRD]** (D8).
13. **Paid → Free** = cancel (8).
14. **`comp` end** (`now ≥ comp_until`, no own Dodo sub) → Free row, grace (§3.2).
15. **Admin actions** go through the same service as the owner's (BE-PA-10): cancel (at period end default, or immediately), change plan (same proration rules, reason required), extend trial (app-side `trial_end` only, ≤ 30 days total, once), comp a business (`source = admin`, `comp_until`, reason; no Dodo). Never a raw `status`/`currentPeriodEnd` write.

Invariants (unit-tested): one live row per business (index); a row with a Dodo id is only changed by a Dodo event or a Dodo-confirmed call; `cancelAtPeriodEnd` never coexists with `canceled` (today admin writes both, `admin.service.ts:1153`, `:1806`); a `trialing` row has `trial_end`; `past_due` has `past_due_ends_at`.

---

## 5. Webhook handling plan

`POST /webhook/dodo` (`subscription/dodo/dodo-webhook.controller.ts`). Signature verification stays as is (verified, §14.2).

1. **Verify** (unchanged): SDK `webhooks.unwrap`, Standard Webhooks HMAC-SHA256, ±5 min tolerance, raw body (`main.ts:193-199`), fail closed.
2. **Claim atomically:** `INSERT INTO webhook_events (event_id, …, status='processing') ON CONFLICT (event_id) DO UPDATE SET status='processing', attempts = attempts + 1 WHERE webhook_events.status IN ('pending','failed') OR (webhook_events.status = 'processing' AND updated_at < now() - interval '5 minutes') RETURNING id`. No row returned → already processed or in flight: `processed`/`ignored` answer 200; in flight answers **409** so Dodo retries later (replaces `findUnique`-then-`upsert`, `controller:110-132`).
3. **Order:** compare `payload.timestamp` with `subscriptions.last_event_at` for the matched row; older → `status='stale'`, 200, no state change (each Dodo delivery carries the latest state, so a newer one has already applied it). Match by **Dodo subscription id** first, `metadata.restaurant_id` second; never by user (BE-PA-07).
4. **Dispatch on real event names** (`dodopayments` SDK union): `subscription.{active, renewed, updated, past_due, on_hold, plan_changed, cancelled, expired, failed, paused, unpaused}`, `payment.{succeeded, failed}`, `refund.{succeeded, failed}`, `dispute.*` (record + admin alert), `dunning.*` (record). `subscription.updated` maps `data.status` and `cancel_at_next_billing_date` explicitly; it never means "activate". Unknown type → `ignored`.
5. **Inside one transaction:** the state change, the `subscription_mrr_events` row, the `subscription_payments` row, `last_event_at`, `webhook_events.status='processed'`. Cache invalidation for that `restaurant_id` after commit.
6. **Failures:**
   - transient (DB, Dodo API) → `failed`, respond **500** so Dodo's 8-attempt schedule retries; our own retry job re-runs the **handler** from the stored payload (`processWebhookEvent`), not just a status flip (today `dodo-webhook-retry.service.ts:45-52` and `lib/queues/webhook-retry.processor.ts:25-31` set `pending_retry` and nothing reads it);
   - permanent (no matching subscription or plan, missing metadata) → `needs_attention`, 200, shown on pa13 with the reason and an admin alert; not silently `processed` (today `subscription.service.ts:363-369`, `:398`, `:422`, `controller:248-253`);
   - admin **Retry** (pa14) re-runs the handler and records the attempt (BE-10).
7. **Statuses:** `processing`, `processed`, `ignored`, `stale`, `failed`, `needs_attention` (`pending_retry` migrated to `failed`). One `attempts` counter (today incremented twice, `controller:160` + retry `:50`).
8. **Reconcile** daily at 04:00 IST: page Dodo's subscription list and diff status, product and `next_billing_date` against live rows; differences open `needs_attention` items, never auto-overwrite a row an admin touched in the last hour.

---

## 6. Plan, feature and limit matrix

Per business, per month. Prices from `prisma/seed.ts:115-188`, INR, GST-exclusive once confirmed (D11).

| | Free | Pro | Enterprise |
|---|---|---|---|
| Price / month | ₹0 | ₹2,499 | ₹8,499 |
| Yearly | hidden at launch (D10) | hidden | hidden |
| Team members (this business) | 2 | 15 | Unlimited |
| Orders / month (this business) | 100 | Unlimited | Unlimited |
| Extra feature slots | `freeExtraSlots` per type (2–3) | all available | all available |
| Registry FREE-tier features (POS, orders, menu, tables, customers, inventory, expenses, loyalty, coupons, campaigns, team, analytics, delivery, scheduling, …) | within slots | yes | yes |
| `kds` (Kitchen display), `ai-assistant` (PRO) | — | yes | yes |
| `api`, `white-label` (ENTERPRISE) | — | — | yes |
| `franchise` (new, PRO; founding business) | — | yes | yes |
| Trial | 14-day Pro, once per owner | — | — |

**Enforcement** (§3.4): tier and slots → `FeatureAccessGuard` (`FEATURE_NOT_IN_PLAN`, `FEATURE_SLOTS_EXHAUSTED`, `FEATURE_GRACE_READONLY`); seats → team invite/accept (`PLAN_LIMIT_REACHED`, metric `teamMembers`); orders → in-transaction counter (`PLAN_LIMIT_REACHED`, metric `ordersPerMonth`); no subscription row → Free limits (never "allowed", BE-PA-08). Analytics "basic/advanced" (`features.analytics`) is retired: the analytics brief made `analytics` core for every type (BE-ANA-17), and nothing in Analytics A/B gates on the level.

**Plan editor rules** (ADM-FR-24, D22): a plan with any live or scheduled subscription has `priceMonthly`, `currency`, `dodoProductId` and limits **frozen**; changing them means "Create a new version" (new slug suffix, new Dodo product), and existing subscribers stay on the old version until moved by change-plan. Archived and non-public plans can't be bought (today `plan.service.ts:54-64` returns them). `dodoProductId` is validated against Dodo's product API on save.

---

## 7. Platform metrics (exact definitions)

**Common rules.** INR bucket only at launch; other currencies are separate buckets, never added. Platform billing money is **ex-GST** paise from Dodo amounts (recurring price after recurring discounts), never from `subscription_plans.priceMonthly` (display only, it can drift from the Dodo product). "Paying" = row with `status IN ('active','past_due')`, `source = 'dodo'`, recurring amount > 0. Months and days are Asia/Kolkata; a month M is `[M-01 00:00 IST, M+1-01 00:00 IST)`. Comparisons use `compareRange` from `src/lib/reporting/compare.ts:46` (previous period of equal length). Every response carries `asOf`.

| # | Metric | Definition |
|---|---|---|
| P1 | **MRR** at instant T | Σ over paying business subscriptions at T of the monthly-normalised recurring amount (monthly = amount; yearly = amount ÷ 12, rounded to the paisa per subscription). **Includes** `past_due` (shown separately as "at risk") and cancel-scheduled until their period end. **Excludes** trials, `comp`, `admin` comps, `on_hold`, Free. Computed from the latest `subscription_mrr_events.mrr_after_paise` per subscription with `occurred_at ≤ T`. |
| P2 | **MRR movement** over [a, b) | From `subscription_mrr_events` in [a, b): **New** (0 → x, first paid subscription of that business), **Expansion** (x → y > x), **Contraction** (x → y, 0 < y < x), **Churn** (x → 0: canceled at effect, expired, on_hold), **Reactivation** (0 → x for a business that paid before). Net new = New + Expansion + Reactivation − Contraction − Churn. **Parity:** MRR(b) − MRR(a) = Net new (spec). |
| P3 | **Paying businesses** at T | Count of businesses in P1's set. |
| P4 | **Logo churn rate**, month M | Businesses paying at M start and not paying at M end ÷ businesses paying at M start. A business that leaves and returns within M is not churned. 0 paying at start → "—", never NaN. |
| P5 | **Gross MRR churn rate**, month M | (Churn + Contraction in M) ÷ MRR at M start. |
| P6 | **Net MRR retention**, month M | (MRR at M start + Expansion + Reactivation − Contraction − Churn, counting only businesses paying at M start) ÷ MRR at M start. |
| P7 | **ARPB** | MRR ÷ paying businesses at T. |
| P8 | **Trials** | Active trials at T; **Trial conversion** for trials ending in [a, b) = those whose business became paying within 7 days after `trial_end` ÷ trials ending in [a, b). |
| P9 | **Collected** over [a, b) | Σ `subscription_payments.amount_paise` with `paid_at` in [a, b), status succeeded, minus `refunded_paise` of refunds with `refunded_at` in [a, b). Shown ex-GST and incl. GST. This is cash; it is not MRR. |
| P10 | **Active businesses** (operational) | `restaurants.status = 'active'`, not deleted, with ≥ 1 invoice in the last 30 days by the reporting library's invoice rule (`invoiceWindowSql`, `src/lib/reporting/sql.ts:87`). Distinct from P3. |
| P11 | **Tenant sales (GMV)** over [a, b) | Σ M1 net sales (`salesFiguresBy`, `src/lib/reporting/sales.ts:229`) across businesses, **per currency**, each business's own day boundaries. Labelled "Tenant sales", never "revenue". |
| P12 | **Past due / on hold** | Counts and MRR of rows in each state at T; the attention list on pa01. |

Retired: `revenue-breakdown.byPlan` = `priceMonthly × count(active|trialing)` (`admin.service.ts:2280`, counts trials and ignores discounts); live-stats revenue from all orders including cancelled (`:350-357`); `totalRevenue` over completed payments without refunds or `deletedAt` (`:236-240`); server-local month start (`:152`); top businesses ranked across currencies (`:1088-1091`); count-based refund rate (`:2257`). Replacements in §12.

Backfill: phase A starts writing `subscription_mrr_events` with the migration (one `new` event per paying row at its current amount, `occurred_at = migration time`, flagged `backfill`), so P2 is exact from that date and pa10 says "Movement from 23 Oct 2026".

---

## 8. Role × capability

Platform roles: `user`, `super_admin` (BE-37: the role endpoint accepts exactly these two; today it accepts every `USER_ROLES` value including business roles, BE-PA-03). No `support` role at launch (D15).

| Capability | super_admin | business owner | manager | other members |
|---|---|---|---|---|
| `/admin/*` (server: class `@Roles([SUPER_ADMIN])`, `admin.controller.ts:39`, verified) | yes | — | — | — |
| Grant/revoke `super_admin` | yes, not self, never the last one, step-up | — | — | — |
| Impersonate (read mode) | yes, reason | — | — | — |
| Impersonate (write mode) | yes, reason + step-up | — | — | — |
| Admin billing actions (cancel, change plan, extend trial, comp) | yes, reason, via Dodo | — | — | — |
| Plan editor, maintenance, settings | yes, step-up for price and maintenance | — | — | — |
| Reveal masked tenant PII in admin | yes, audited per reveal | — | — | — |
| Business billing: checkout, change, cancel, resume, billing details, portal, invoices | — | yes (BUSINESS_OWNER; FRANCHISE_OWNER for owned locations) | read status | status banner only |
| Account billing list (pa21) | — | own businesses | — | — |

**Step-up** = a 2FA check within the last 15 minutes (`session.lastVerifiedAt`), required for: granting `super_admin`, impersonation write mode, plan price/product changes, turning maintenance on, bulk actions over 10 rows. Super admins must have 2FA on to use `/admin` (layout + server check).

**Platform audit** (`platform_audit_logs`): `actor_user_id`, `action`, `target_type`, `target_id`, `restaurant_id` (nullable), `reason`, `before`/`after` (PII-free JSON), `impersonation_session_id`, `ip`, `user_agent`, `created_at`; append-only (no update/delete route). Written in the same transaction as the action. Reads of tenant data (business detail, orders, payments, audit tabs, reveal) write `admin.read.*` rows (one per page view, not per row). pa15 shows platform rows and, filtered by business, that business's tenant `audit_logs`.

**End-customer PII in admin** (D19): order and payment tabs use explicit `select`s; `customerInfo` and `deliveryAddress` show name initial + masked phone (`98•••••210`), no address; `gatewayResponse` is never returned (today full rows, `admin.service.ts:2630`, `:2665`). EndCustomer and encrypted `Customer` data never appear in admin lists; a Reveal on one order decrypts the snapshot server-side for that response only and is audited.

---

## 9. Impersonation and support access

PRD 18 has impersonation (ADM-FR-02..04). Model (D16):

- **Start** (pa05/pa03 → dialog): reason (required, ≤ 500), mode **Read only** (default) or **Allow changes** (step-up), duration 30 min (max 60). Target must not be `super_admin`, banned or the admin; one active impersonation per admin.
- **Server:** an `ImpersonationSession` row (add `reason`, `mode`, `ended_at`, `end_reason`), a Better Auth session for the target **with `impersonatedBy` set** (`schema.prisma:1849`; today not set, `admin.service.ts:2097-2106`), and properly signed session cookies (today a raw UUID, `:2091`, and stop looks the cookie up as a token, `:2139`). A global guard reads `impersonatedBy`:
  - read mode: every non-GET → 403 `IMPERSONATION_READ_ONLY`;
  - both modes: always blocked — billing checkout/change/cancel/portal, payment credentials, refunds, payouts, account deletion, password/2FA/session changes, team ownership transfer, API keys;
  - every allowed write carries `impersonatorId` into the tenant `audit_logs.details` and a platform audit row.
- **Status** `GET /api/v1/auth-state/impersonation` (BE-08; any session) → `{active, adminId, adminName, targetUserId, targetName, mode, expiresAt}`; pa19 banner in all four shells from it (never `document.cookie`).
- **Stop** `POST /admin/impersonate/stop`: authenticated by the impersonation session (not `@AllowAnonymous`, today `admin.controller.ts:750`), re-checks the admin is still `super_admin` and the admin session is unexpired, revokes the target session, restores the admin's; client wipe + hard reload (ADM-FR-03).
- **Consent and transparency:** no per-tenant opt-in at launch (a support tool you have to ask permission for doesn't help the owner whose POS is broken at 8 pm); instead the target gets an email at start ("Ocopus support viewed your account: reason, time, read-only") and a row in their account Security page "Support access" (from `ImpersonationSession`), and the business's audit log shows the impersonated writes. A per-business "Allow support to make changes" toggle is a later option (D16).

---

## 10. Maintenance mode

Exists today: global `MaintenanceGuard` (`lib/common/guards/maintenance.guard.ts`, `app.module.ts:180`), `platform.maintenance_mode` setting, exempt prefixes `/api/auth`, `/api/v1/admin`, `/webhook`, `/health` (`:27-36`), per-process 30 s cache (`:52`), fail-open on DB error (`:80`). Plan (D17):

- **Setting** `maintenance = { on: boolean, message ≤ 200, until?: ISO }` (validated; today any string, `admin.service.ts:2313`); change requires step-up and writes a platform audit row.
- **Propagation:** cache TTL 5 s plus a Redis pub/sub nudge so every API instance flips within a second; fail-open on DB error stays (if the DB is down, everything fails anyway) but logs an error.
- **Bypass by role, not just path:** a `super_admin` session passes the guard on every route (so an admin can check the product before turning it off); impersonated sessions don't.
- **Sockets:** the gateway handshake refuses non-admins with `{maintenance:true}`.
- **Responses:** 503 `{code:'MAINTENANCE', message, until}`; the web's 503 handler routes non-admins to `/maintenance` (shows message and until), never inside `/admin` (ADM-FR-06). Webhooks keep flowing (exempt), so billing state stays current.
- pa18 is the only setting (BE-38); pa20 is the persistent "Maintenance is ON" banner across `/admin/*` with Turn off.

---

## 11. System email and broadcast caps

- **No admin free-form broadcast at launch** (D18). Announcements stay in-app (`/announcements/active`); targeting is fixed to read `BusinessUser` roles and each business's plan (today it compares the global `session.user.role`, `announcement.controller.ts:106`, and never passes a plan, `announcement.service.ts:101`), so `business_owners` works; `specific_plan` stays dropped (Q39).
- **Remove `/mail/*`** (`mail/mail.controller.ts:21-90`): any super admin can send raw HTML with arbitrary links to any address (BE-PA-29).
- **Billing notices** (migration §3.2, trial ending T-3, payment failed, on hold, comp ending, support access §9) go through one job, `BillingNoticeJob`, on `MailService`:
  - templates only, recipients = billing users of the affected businesses, de-duplicated per (notice key, user) in a `notice_deliveries` table so a retry never sends twice;
  - throttle 60 emails/min, 2,000/day platform cap (env `BILLING_NOTICE_DAILY_CAP`); the migration batch is spread over days if it exceeds the cap, with T-14 moved earlier so everyone has ≥ 14 days' notice;
  - `MAIL_DELIVERY=off` (`mail/mail-config.service.ts:40`, `mail.service.ts:100-118`) → logged as `suppressed`, the delivery row still written, so turning mail on doesn't resend history;
  - transactional (no marketing consent needed), with the business name in the subject.
- `MailService.sendBulk` (unbounded `Promise.all`, `mail.service.ts:229`, no callers) is deleted.

---

## 12. API proposal

### 12.1 Business billing (`/api/v1/business/:businessId/billing`, `@BusinessRoles` per §8)

| Route | Returns / does |
|---|---|
| `GET subscription` | entitlement (§3.1 resolver) + row: plan, status, source, period, `cancelAtPeriodEnd`, `pendingPlan`, `trialEndsAt`, `compUntil`, `pastDueEndsAt`, `hasBillingAccount`; uncached |
| `GET usage` | `[{metric:'teamMembers'|'ordersPerMonth', used, limit:null|0|n}]`, month in IST |
| `GET invoices?cursor` | `subscription_payments` rows (amounts in paise, `invoiceUrl`), 20 per page |
| `GET/PUT billing-details` | legal name, GSTIN, state, pincode; PUT validates and PATCHes Dodo when a subscription exists |
| `POST checkout {planSlug}` | `{checkoutUrl}`; only from Free/trial (`ALREADY_SUBSCRIBED` otherwise); server `returnUrl` = `/dashboard/subscriptions/result?business=<id>` |
| `POST change-plan {planSlug}` | `{status:'changed'|'scheduled', effectiveAt}`; never returns a checkout (IDT-11) |
| `DELETE change-plan/scheduled` | cancel a scheduled downgrade |
| `POST cancel`, `POST resume` | Dodo PATCH first, then local |
| `POST portal` | `{url}` |

Account: `GET /api/v1/subscription/businesses` → pa21 rows (owned businesses with plan, status, dates, price) + `trial: {used, businessName?, endedAt?}` + migration notice. `GET /subscription/plans` unchanged. Old account routes: §3.9.

### 12.2 Admin (`/api/v1/admin`, SUPER_ADMIN)
- `GET subscriptions?status&planId&source&search&cursor` (business name, payer email, plan, status, MRR paise, period end), `GET subscriptions/:id` (row + timeline: mrr events, webhook events, platform audit rows, payments), `POST subscriptions/:id/{cancel {mode:'period_end'|'immediate', reason}, change-plan {planSlug, reason}, extend-trial {days, reason}, comp {until, reason}}` via the billing service; bulk subscription actions removed (BE-PA-02).
- `GET metrics/overview?at` (P1, P3, P7, P8, P10, P12 + webhook health), `GET metrics/mrr?from&to&grain=month` (P1 series + P2 per month), `GET metrics/churn?month` (P4–P6 + churned businesses list), `GET metrics/collected?from&to` (P9), `GET metrics/tenant-sales?from&to` (P11, ≤ 366 days).
- `GET audit/platform?actor&action&target&from&to&cursor`, `GET audit/platform/export` (streamed CSV).
- Exports stream with cursor batches (today clamped to 100 rows by `MAX_PAGE_LIMIT`, `admin.service.ts:55`, while the controller asks for 10,000, `admin.controller.ts:96,234,354,440`), hard cap 50,000 rows with a `truncated` trailer.
- Inline-typed bodies (`admin.controller.ts:149`, `:290`) get class DTOs with whitelist; business `settings` edits accept an allowlist of keys and never payment credentials or tax config.

---

## 13. Data model and migrations

Hand-authored, never `migrate dev`/`reset` (dev DB drift). **`20261023100000_business_billing`** (after Analytics B's `20261021100000`):

- `subscriptions`: columns in §3.1; `RENAME COLUMN user_id TO billing_user_id`; status CHECK; partial unique index; index `(restaurant_id, status)`; data step: backfill `restaurant_id` (§3.2 rules), Free rows for every business without one, `comp` rows, close duplicate monthly Free rows (today `ensureSubscription` creates a new Free row each month and the old one stays `active`, `subscription.service.ts:140-155`).
- `usage_records`: drop the old unique, add `UNIQUE (restaurant_id, period_start)`, fold existing rows by summing `orders_count` per business and month.
- New: `trial_grants`, `subscription_payments`, `subscription_mrr_events` (+ backfill `new` events), `platform_audit_logs`, `notice_deliveries`.
- `webhook_events`: `attempts` (rename `retry_count`), `event_timestamp`, `dodo_subscription_id`, `restaurant_id`, `next_attempt_at`, status set of §5; `pending_retry` → `failed`.
- `impersonation_sessions`: `reason`, `mode`, `ended_at`, `end_reason`.
- `subscription_plans`: `max_locations` comment "deprecated"; `version`, `supersedes_plan_id`.
- Phase B: `20261024100000_business_billing_not_null` (`restaurant_id` NOT NULL once the "Needs a business" queue is empty). Phase C needs none.
- Prisma client regenerated; `pnpm contract:generate` for the new DTOs and error codes (`ALREADY_SUBSCRIBED`, `FEATURE_NOT_IN_PLAN`, `IMPERSONATION_READ_ONLY`, `MAINTENANCE`, `PLAN_LIMIT_REACHED` details) in `packages/domain/src/errors.ts`.
- **Not applied to staging/prod from this branch**; the PR says so, and the §3.2 script runs after deploy with a dry run first.

---

## 14. Backend findings (BE-PA-NN)

### 14.1 P0
| ID | Finding | Fix |
|---|---|---|
| BE-PA-01 | **Admin actions are never audited.** `AuditLog.restaurantId` is NOT NULL (`prisma/schema.prisma:1821`) and `AuditLogService.create` returns early without one (`lib/common/services/audit-log.service.ts:22-23`). Role change (`admin.service.ts:930`), plan change (`:1262`), settings (`:2335`), reset password (`:2375`), verify email (`:2403`), disable 2FA (`:2427`), session revokes (`:2470`, `:2487`), delete user (`:2533`) write nothing; ban/unban audit only onto the user's businesses (`:1717`). Impersonation only logs (`:2119`, `:2165`). | `platform_audit_logs` (§8), written in each action's transaction; IDT-22. |
| BE-PA-02 | **Bulk subscription cancel always fails**: `tx.auditLog.create({restaurantId: null})` inside an interactive transaction (`admin.service.ts:1813`) aborts the Postgres transaction; the per-item try/catch (`:1817`) can't recover. Bulk business action has the same shape (`:1751`). | Remove bulk subscription actions; bulk business = one transaction per item, failures listed (ADM-FR-09). |
| BE-PA-03 | **Role escalation and lockout**: `updateUserGlobalRole` (`admin.service.ts:917-946`) sets any `USER_ROLES` value (`dto/update-user-role.dto.ts`) including `super_admin` and business roles as a global role; no self-change, last-super-admin or session-revoke rule, no audit. | DTO `user | super_admin`; refuse self and last admin; step-up to grant; revoke target sessions; audit. |
| BE-PA-04 | **Admin reset password returns a password that doesn't work**: generated (`admin.service.ts:2359`), never hashed or stored, returned in the body (`:2392`). | Remove; "Send reset code" through the email-OTP flow (ADM-FR-20, BE-06). |
| BE-PA-05 | **Real Dodo lifecycle events are ignored and marked processed**: handlers exist for `subscription.trialing`, `payment.refunded`, `payment.dispute.*` (`dodo-webhook.controller.ts:209-225`), which Dodo never sends; `subscription.renewed`, `on_hold`, `expired`, `failed`, `plan_changed`, `paused`, `refund.*`, `dispute.*` fall to `default` (`:227`). A failed renewal that reaches `on_hold`, or an expiry, never changes our state. | §5 step 4. |
| BE-PA-06 | **`subscription.updated` always activates** (`dodo-webhook.controller.ts:187-190` → `subscription.service.ts:244-256`): writes `active`, `cancelAtPeriodEnd:false`, `canceledAt:null` regardless of `data.status`. The owner's own cancel triggers `updated`, which wipes the scheduled cancel; an `updated` with `on_hold` reactivates. | Map `data.status` and `cancel_at_next_billing_date`. |
| BE-PA-07 | **A late event revives a cancelled plan**: `activateSubscription` matches by `userId` (`subscription.service.ts:237-240`), `handleCancellation` nulls `dodoSubscriptionId` (`:380`), and nothing compares event timestamps. | Match by Dodo id; `last_event_at` guard (§5 step 3). |
| BE-PA-08 | **The Free order limit fails open**: `checkOrderLimit` returns `allowed:true` with no subscription row (`usage-tracking.service.ts:134-141`), and the reader only counts `active|trialing` (`:89-95`), so owners who never opened billing and every `past_due` owner have unlimited orders. | Resolver (§3.1); no row = Free limits; counter in the order transaction (§3.4). |
| BE-PA-09 | **Double billing**: `createCheckoutSession` never checks for a live paid Dodo subscription (`subscription.service.ts:164-210`); `changePlan` calls Dodo only for `active` and falls back to a new checkout for `trialing`/`past_due` (`:516-549`); `activateSubscription` then overwrites `dodoSubscriptionId`, orphaning the first subscription, which keeps charging. | `ALREADY_SUBSCRIBED`; change-plan never returns a checkout (IDT-11). |
| BE-PA-10 | **Admin billing actions only edit our database**: change plan writes `planId`, `active`, `currentPeriodEnd = now + 1 year` (`admin.service.ts:1240-1252`); cancel writes `canceled` and `cancelAtPeriodEnd:true` together (`:1153`); extend trial moves `currentPeriodEnd`, not `trialEnd`, on rows that never exist (`:1163`, `:1191`). Dodo keeps billing; the next webhook diverges. No cache invalidation, no audit. | Route through the billing service (§4 step 15); hidden until then (ADM-FR-22). |
| BE-PA-11 | **The billing key is the account, and three readers disagree**: `getBusinessTier` finds any `active|trialing` subscription of the owner with no `orderBy` and ignores `past_due` (`business/business.service.ts:915-925`); `getActiveSubscription` includes `past_due` with a period filter (`subscription.service.ts:65-77`); usage-tracking has neither (`usage-tracking.service.ts:89-95`). | Per-business model + one resolver (§3). |

### 14.2 Verified, no work
- Every admin handler is server-side SUPER_ADMIN (class `@Roles`, `admin.controller.ts:39`; global guard `app.module.ts:217`; role read fresh, no cookie cache, `lib/auth/auth.config.ts:221`); the only exception is `impersonate/stop` (BE-PA-23).
- Better Auth admin-plugin HTTP endpoints are disabled (`lib/auth/disabled-auth-paths.ts:16-32`).
- Dodo signature verification: SDK `unwrap`, constant-time, ±5 min, raw body, fail closed (`dodo/dodo.service.ts:160-184`, `main.ts:193-199`, `dodo-webhook.controller.ts:85-90`).
- Checkout `returnUrl` is allowlisted to frontend origins (`subscription.service.ts:171-176`, `lib/common/utils/frontend-url.util.ts:51-69`); no client price accepted.
- Ban: sets reason/expiry and deletes sessions in one transaction, refuses super admins and self (`admin.service.ts:1654-1664`, `admin-ban.spec.ts:81-137`).
- Team seats: advisory lock on accept (`team/team-invitation.service.ts:568-583`).
- Order payments through Dodo dedupe on `dodo:<payment_id>` (`settleGatewayPayment`).

### 14.3 P1
| ID | Finding | Fix |
|---|---|---|
| BE-PA-12 | The franchise gate counts owned businesses against the account plan's `maxLocations` (`subscription.service.ts:476-500`), and business creation enforces `LOCATION_LIMIT_REACHED` the same way (`business/business.service.ts:109`, with a check-then-create race to `:139`). Both lose their meaning once each business pays for itself. | `franchise` registry feature on the founding business (D13); drop the location limit (D6). |
| BE-PA-13 | Billing period from `created_at`/`expires_at` with a now + 30 days fallback (`dodo-webhook.controller.ts:255-259`, `:316`); `updateBillingPeriod` never runs because payments carry no `expires_at` (`subscription.service.ts:416`). | `previous_billing_date`/`next_billing_date`; handle `renewed`. |
| BE-PA-14 | Idempotency is check-then-upsert (`dodo-webhook.controller.ts:110-132`); in-flight `pending` rows are reprocessed; retry never re-runs the handler (`dodo-webhook-retry.service.ts:45-52`, `lib/queues/webhook-retry.processor.ts:25-31`, admin `admin.service.ts:1548`); permanent failures acked 200 and lost (`controller:174`); `retryCount` incremented twice (`:160`, retry `:50`). | §5 steps 2, 6, 7. |
| BE-PA-15 | Free row expires monthly and a new one is created on read, leaving duplicates `active` (`subscription.service.ts:140-155`); no unique constraint, so `ensureSubscription` races. | One live row per business, Free has no period (§3.1). |
| BE-PA-16 | Trials don't exist: nothing writes `trialStart`/`trialEnd`; the account "Trial ends in N days" alert is dead (`account/account.service.ts:1237`). | §3.5. |
| BE-PA-17 | Plan feature flags aren't enforced: `@RequireFeature` only on kitchen stations (`kitchen-station/kitchen-station.controller.ts:31-32`); seed flags (`prisma/seed.ts:128-140`) contradict the registry tiers (`packages/domain/src/feature-registry.ts:133-158`). | One mechanism (§3.4, D7). |
| BE-PA-18 | Downgrades are prorated immediately like upgrades; no `effective_at` (`dodo/dodo.service.ts:98-104`); local plan waits for `plan_changed`, which is unhandled. | §4 steps 11–12. |
| BE-PA-19 | Refunds unhandled: a refunded subscription keeps its plan; no record. | `refund.*` → `subscription_payments`; admin decides cancel. |
| BE-PA-20 | Order limit race: check, then async increment through BullMQ with errors swallowed (`lib/queues/order-events.processor.ts:54-62`) or outside the transaction (`customer-order/customer-order.service.ts:780`, `customer-order/online-order.service.ts:1008`). | In-transaction conditional increment (§3.4). Money path: unit tests. |
| BE-PA-21 | Tenant data and end-customer PII to admins, unmasked and unaudited: business detail with member emails and order pricing (`admin.service.ts:562`), full order rows incl. `customerInfo` and plaintext `deliveryAddress` (`:2630`, `schema.prisma:1014-1016`), payments incl. `gatewayResponse` (`:2665`). | Explicit selects, masking, Reveal + read audit (§8). |
| BE-PA-22 | Admin business edit replaces `address`/`contact` wholesale and shallow-merges arbitrary `settings` JSON, incl. payment credentials and tax config (`admin.controller.ts:149` inline type, `admin.service.ts:700`); profile email change keeps `emailVerified`, no uniqueness pre-check (500), no session revoke, returns the full user row (`admin.controller.ts:290`, `admin.service.ts:906`). | DTOs, merge (BE-11), settings allowlist; email change resets verification and revokes sessions. |
| BE-PA-23 | Impersonation: no `impersonatedBy` on the session (`admin.service.ts:2097-2106`), raw-UUID cookie (`:2091`, `admin.controller.ts:724`), stop looks the signed cookie up as a token (`:2139`, likely never matches: verify), stop is `@AllowAnonymous` and doesn't re-check role or expiry (`admin.controller.ts:750`), banned targets allowed, no audit. | §9. |
| BE-PA-24 | `adminDeleteUser` hard-deletes, ignoring subscriptions and the Dodo customer, invalidates caches before the transaction (`admin.service.ts:2499-2536`). | Refuse while they own businesses (BE-12) or pay for any; anonymise; cancel Dodo at period end; audit. |
| BE-PA-25 | `adminTransferOwnership` doesn't check the new owner is active/unbanned and leaves billing on the old owner (`admin.service.ts:2543`, billing by owner `:1289`). | §3.6 transfer rule. |
| BE-PA-26 | Plan CRUD: price, currency and `dodoProductId` editable on plans with subscribers, no Dodo validation, no audit; trialing subs not counted in the slug guard (`admin.service.ts:1884`, `:1934-2020`, `:1952`); archive toggles freely (`:2034`); archived/private plans purchasable (`subscription/plan.service.ts:54-64`). | Versioning (D22), validation, audit. |
| BE-PA-27 | Platform figures are wrong or ambiguous (§7 "Retired"): pseudo-MRR (`admin.service.ts:2280`), cancelled orders as revenue (`:350-357`), hours of different days merged in DB time (`:396-406`), top businesses ranked across currencies (`:1088-1091`), unrefunded totals (`:236-240`), server-local month (`:152`), count-based refund rate (`:2257`), business `totalRevenue` not split by currency (`:629`). | §7 and §12.2 metrics routes. |
| BE-PA-29 | `/mail/send|welcome|verify|reset-password|notify` accept any recipient, raw HTML and arbitrary links, no DTO, cap or audit (`mail/mail.controller.ts:21-90`): a phishing tool if an admin account is taken over. | Remove (§11). |

### 14.4 P2
| ID | Finding | Fix |
|---|---|---|
| BE-PA-30 | Exports silently capped at 100 rows (`admin.service.ts:55` vs `admin.controller.ts:96,234,354,440`). | Streamed exports (§12.2). |
| BE-PA-31 | `GET /admin/analytics` has no range cap (`admin.service.ts:1013`). | ≤ 366 days via `resolveAnalyticsRange` (`src/lib/reporting/range.ts:42`). |
| BE-PA-32 | Maintenance: per-process 30 s cache, path-only exemption, sockets uncovered, setting unvalidated (`maintenance.guard.ts:27-36`, `:52`, `:80`; `admin.service.ts:2313`). | §10. |
| BE-PA-33 | Announcement targeting compares the global role and never passes a plan (`announcement/announcement.controller.ts:106`, `announcement.service.ts:101`). | §11. |
| BE-PA-34 | Unknown subscription ids and metadata-less events are marked processed silently (`subscription.service.ts:363-369`, `:398`, `:422`; `dodo-webhook.controller.ts:248-253`, `:529-534`). | `needs_attention` (§5). |
| BE-PA-35 | `GET subscription/business/:businessId` cached 60 s and never invalidated by webhooks (`subscription.controller.ts:92-95`). | Retired (§3.9). |
| BE-PA-36 | A paid renewal resets the calendar-month order count (`subscription.service.ts:436`). | Usage per business and calendar month only (§3.1). |
| BE-PA-37 | Yearly prices exist but can't be bought (one `dodoProductId`, no interval); DB price is display-only and can drift from the Dodo product. | D10; validate product price on save (§6). |
| BE-PA-38 | Ban `expiresIn` has no maximum (`dto/ban-user.dto.ts`). | ≤ 365 days or permanent. |
| BE-PA-39 | Plan detail mislabels total subscribers as `revenueAggregate` and counts only `active` (`admin.service.ts:1868-1875`). | Live/trialing/scheduled counts. |
| BE-PA-40 | INR e-mandate floor ₹15,000: a yearly Enterprise renewal (₹84,990) needs cardholder approval each time; nothing tells the owner. | When yearly ships, pa22 explains it and the T-3 notice links to approve. |
| BE-PA-41 | `getPlanBySlug` allows a change to the same plan. | 400 `SAME_PLAN`. |

---

## 15. Screens

`docs/frontend/design/screens/platform-admin/` at 375 / 768 / 1280 px (admin: 1024 and 1280 only; below 1024 the console shows "Use a larger screen" except pa19/pa20), light and dark.

### 15.1 Admin (phase B unless marked)
- **pa01 Overview** — `FigureStrip`: MRR (with net-new this month), Paying businesses, Trials, At risk (past due + on hold, MRR), Active businesses (P10), Webhooks needing attention; each links to its list. Below: "Needs attention" rows (on hold, past due ending in 48 h, `needs_attention` webhooks, "Needs a business" migration rows), recent businesses, recent sign-ups, activity feed (`since` refresh, ADM-FR-31). Empty platform: "—", never NaN.
- **pa02 Businesses** — table: name, type, owner, plan, billing status, created, status; filters status (incl. deleted), type (all `BUSINESS_TYPES`), plan, billing status; bulk suspend/activate (≤ 50, step-up over 10); export.
- **pa03 Business detail** — header (name, type, status, plan pill, owner); tabs Overview · Billing (this business's subscription, timeline, admin billing actions with reason) · Orders · Payments (masked, paginated 20, `en-IN`) · Audit (tenant + platform rows); actions Suspend/Activate/Restore, Transfer ownership (user picker; confirm states the old owner becomes manager and billing moves per §3.6), Impersonate owner.
- **pa04 Users / pa05 User detail** — role, banned, 2FA filters; detail with owned businesses (each with its plan), sessions, ban (timed), verify email, disable 2FA, send reset code, role (step-up), impersonate, delete (refusal lists owned/paid businesses).
- **pa06 Subscriptions** (**phase A, read-only**) — one row per business subscription; filters status, plan, source; search business/payer; MRR column in INR. Row → **pa07 drawer**: strip (Plan, Status, MRR, Renews/Ends, Source), billing details (GSTIN masked), timeline (mrr events, webhook events, payments, admin actions, newest first), actions (phase B).
- **pa08 Plans / pa09 Plan editor** — versioned plans; editor: name, description, price (₹, read-only currency INR), limits (blank = Unlimited, 0 = Not included, preview text), registry features (read-only list from the tier), Dodo product id (validated), public/sort; frozen fields on plans with subscribers with "Create new version".
- **pa10 Revenue** (phase C) — MRR line (12 months) with movement bars (New, Expansion, Reactivation up; Contraction, Churn down; `ComparisonBars`), strip P4–P7, P9; churned businesses table for the month; "Movement from 23 Oct 2026".
- **pa11 Analytics** (phase C) — tenant sales P11 per currency, orders, new users/businesses with prior-range deltas (ADM-FR-32), top businesses per currency linking to pa03 (ADM-FR-33).
- **pa12 Monitoring** (phase C) — live stats and health, two independent uncached 10 s pollers paused when hidden (ADM-FR-29).
- **pa13 Webhooks / pa14 detail** — status filter (§5 set), type, business; detail: payload (redacted of card data), attempts, linked subscription, Retry (re-runs the handler).
- **pa15 Audit log** — Mercury-style table: time, actor, action, target, business, reason; expandable before/after (Stripe); filters applied before export.
- **pa16 Announcements**, **pa17 AI providers** (phase C) — PRD as is.
- **pa18 Settings** — maintenance only: switch, message, until; confirm states the effect (ADM-FR-05).
- **pa19 Impersonation** — start dialog (reason, mode, duration); banner in all four shells (`role="region"`, labelled; admin name, target, mode, time left, Stop); "Expired" state.
- **pa20 Maintenance** — banner across `/admin/*`; `/maintenance` page for non-admins (message, until, status link).

### 15.2 Owner billing (phase A)
- **pa21 `/dashboard/billing`** — §3.8. States: loading (Shimmer of rows), error with retry, one business, many businesses, during migration (comp notice + "Move this plan to…"), trial in progress, every status pill.
- **pa22 `/[business]/[slug]/settings/billing`** — §3.8; states per §4 (Free, Trial, Active, Cancel scheduled, Downgrade scheduled, Past due, On hold, Comp until); manager read-only variant.
- **pa23 Result** — as built, target = business + plan slug (BIL-FR-07 key `billing.targetPlan.<businessId>`); success only when that business's `GET subscription` shows the target.
- **pa24 Banners** — per business in the business shell: trial ending (≤ 3 days), past due (portal), on hold (choose a plan), cancel scheduled (date), comp ending (≤ 14 days), grace read-only (expiry). Account shell rail card summarises the worst state across owned businesses (as built, now per business).
- **pa25 New business** — the setup wizard's launch step states "Pro free for 14 days" or "Starts on Free" (trial used), with the reason.

---

## 16. Decisions (defaults used unless the user overrides)

| # | Decision | Recommended default |
|---|---|---|
| D1 | Billing unit | **The business.** Each business has its own plan, limits, trial/free state and Dodo subscription; the account page lists them. **Decided by the user, 2026-10-10.** |
| D2 | Dodo shape | One Dodo subscription per business, one Dodo customer per payer, `metadata.restaurant_id`. Alternative: one subscription with quantity/add-ons (rejected, §3.3). **default — confirm** |
| D3 | Payer | The business owner at checkout (`billing_user_id`); ownership transfer keeps the subscription on the business, cancels the old payer's at period end and asks the new owner to subscribe. **default — confirm** |
| D4 | Trial | 14-day Pro trial, **once per owner across all their businesses**, app-side without a card, on the first business created (or any business while unused); GSTIN key and email verification against farming. **default — confirm** |
| D5 | Migration | Existing subscribers keep their plan on **every current business, free, until their next renewal**; the oldest business keeps the Dodo subscription (swappable once); the others then bill separately or fall to Free with 7-day grace; notices at migration, T-14, T-3, T0 (respecting `MAIL_DELIVERY`). No other grandfathering. **default — confirm** |
| D6 | Limits | Per business: team members and orders/month; `maxLocations` deprecated (no location limit; abuse handled by the trial rule). **default — confirm** |
| D7 | Feature source of truth | The registry's `minimumTier` + extra slots per business tier; plan `features` JSON generated for display; `SubscriptionGuard`/`@RequireFeature` folded into `FeatureAccessGuard`. A plan grants, a toggle enables. **default — confirm** |
| D8 | Plan changes | Upgrades prorated immediately; downgrades at the next billing date with "Keep <plan>". Replaces BIL-FR-06's copy. **default — confirm** |
| D9 | Failed payments | Dodo grace 7 days (`past_due`, full access, banner), then `on_hold` = Free tier with 7-day read-only grace on extras. **default — confirm** |
| D10 | Interval | Monthly only at launch; yearly hidden until it has Dodo products and the e-mandate copy (BE-PA-40). **default — confirm** |
| D11 | GST | Dodo issues the invoice; we send GSTIN, legal name and billing state per business so place of supply is the business's state; prices shown "+ 18% GST" once the Dodo products are tax-exclusive. If Dodo isn't merchant of record for domestic sales, we build our own GST invoices (blocker). **default — confirm** |
| D12 | Multi-outlet | No consolidated invoice, no volume discount at launch; "Talk to us" for 5+ outlets; franchise locations each pay their own plan; franchise-level subscriptions unused. **default — confirm** |
| D13 | Franchise gate | A `franchise` registry feature (PRO) on the founding business replaces the `maxLocations` gate; the location-limit 403 is removed from PRD 17. **default — confirm** |
| D14 | MRR | Ex-GST, after recurring discounts, from Dodo amounts; includes past due (shown as at risk) and cancel-scheduled until their end; excludes trials, comps, on hold. **default — confirm** |
| D15 | Admin roles | SUPER_ADMIN only, 2FA required, step-up for escalation, impersonation write mode, plan prices, maintenance and large bulk actions. No support role at launch. **default — confirm** |
| D16 | Impersonation | Read-only by default, 30 min (max 60), reason required, write mode with step-up, money/credential/destructive routes always blocked; target notified by email and shown in Security. No per-tenant opt-in at launch. **default — confirm** |
| D17 | Maintenance | Role-based bypass for super admins, 5 s cache + pub/sub, message and until fields, sockets refused, webhooks keep flowing. **default — confirm** |
| D18 | Email | No free-form broadcast; `/mail/*` removed; templated billing notices only, 60/min and 2,000/day, idempotent per user, suppressed when `MAIL_DELIVERY=off`. **default — confirm** |
| D19 | Admin PII | Masked by default; per-order Reveal audited; EndCustomer/Customer PII never in admin lists; reads of tenant data audited per page view. **default — confirm** |
| D20 | Platform time | Asia/Kolkata month and day boundaries for every platform metric. **default — confirm** |
| D21 | Who sees business billing | Owner manages; managers see plan and status read-only; other members only banners. **default — confirm** |
| D22 | Plan versioning | Price, product and limits frozen on plans with subscribers; a change is a new version; existing subscribers stay until moved. **default — confirm** |
| D23 | Phasing | A per-business billing + webhook correctness + audit; B admin console core; C revenue metrics, analytics, monitoring. **default — confirm** |

### 16.1 Amendments to write into PRDs
- PRD 18: §2 "subscription is per user account" → per business (D1); BIL-FR-01/02/03/05/08/13/17 read `GET /business/:id/billing/subscription|usage`; BIL-FR-06 (D8); BIL-FR-13/17 drop the outlets metric; §3 "trial UI out" → trials in (D4); new BIL-FR for pa21 list, pa22 billing details/invoices, pa25; ADM-FR-22 adds "comp" and per-business rows; ADM-FR-28/29 money from §7; ADM-FR-16..21 audited in `platform_audit_logs`; ADM-FR-02/03 add read/write mode and target notice (D16).
- PRD 17: FRN-FR-04/08 gate on the founding business's plan; FRN-FR-23 location-limit 403 removed (D13).
- PRD 01: `AUTH-FR-10` plan intent opens the first business's billing.
- PRD 02: the launch step shows the trial line (pa25).

---

## 17. Build phases, tests and screenshots

Each phase is one API PR on `feat/platform-admin-api` (or a branch from it), then a **stacked** web PR. A web PR never lands before its API PR.

| Phase | API PR | Web PR (stacked) | Done when |
|---|---|---|---|
| **A. Per-business billing, webhook correctness, audit** | Migration `20261023100000_business_billing`; `src/lib/billing/entitlement.ts`; business billing routes (§12.1) + `GET /subscription/businesses`; trials (§3.5); in-transaction order counter; gating unification (D7); webhook rewrite (§5); `subscription_payments`, `subscription_mrr_events` writing; `platform_audit_logs` + audit on every existing admin mutation; `scripts/migrate-business-billing.ts` + `BillingNoticeJob`; BE-PA-01..20, -29, -34..36, -41; admin subscriptions list read-only (pa06/07); account routes deprecated | pa21, pa22 (moving `PlanSummary`/`PlanCards`/`UsageMeters`), pa23 per business, pa24, pa25, pa06/pa07 read-only in a minimal admin shell; admin billing actions not rendered | One business on Pro and one on Free under the same owner show different limits and features; a cancel survives the `updated` webhook; a replayed old `active` after `cancelled` changes nothing; 101st Free order 403s with no subscription row; a second checkout for a paying business 409s; every admin mutation has a platform audit row |
| **B. Admin console core** | Admin billing actions via the billing service (BE-PA-10, BE-09); impersonation rebuild + status endpoint (BE-PA-23, BE-08); maintenance (BE-PA-32); role endpoint (BE-PA-03, BE-37); reset → OTP (BE-PA-04); DTOs and masking (BE-PA-21/22); delete/transfer (BE-PA-24/25); plan versioning (BE-PA-26); webhook retry re-runs (BE-10); streamed exports (BE-PA-30); bulk per-item transactions (BE-PA-02); migration `20261024100000_business_billing_not_null` | pa01 (without pa10 figures beyond MRR/paying/trials), pa02–pa05, pa07 actions, pa08–pa09, pa13–pa15, pa18–pa20 | Admin change-plan shows the new product at Dodo (staging); impersonation banner in all four shells, writes 403 in read mode, stop wipes and reloads; maintenance on → admin uses every admin page and the product, non-admins land on `/maintenance`; exports download > 100 rows |
| **C. Revenue, analytics, monitoring** | Metrics routes (§12.2) on the ledger and `src/lib/reporting`; BE-PA-27, -31, -33, -37..40; announcements targeting; daily Dodo reconcile | pa10, pa11, pa12, pa16, pa17 | MRR(b) − MRR(a) = net new (spec); churn on a seeded month matches a hand count; tenant sales per currency equal the per-business M1 sums; pollers uncached and paused when hidden |

### 17.1 Unit and component
- `resolveEntitlement` for every state in §4 and every invariant; trial grant uniqueness (owner, GSTIN key); comp end; downgrade at effect; grace.
- Webhook: claim race (two concurrent identical deliveries → one handler run), stale event, every event name, `updated` with each status, permanent vs transient failure, retry re-runs.
- Order counter: concurrent 100th/101st orders on Free (one succeeds), limit `-1`, month boundary at 00:00 IST. **Money path: mandatory.**
- Metrics: P1–P9 on a seeded ledger; mixed currency stays bucketed; zero denominators.
- Web: pa21 row states; pa22 every §4 state; `planAction()` per business; banners per business; no `reduce` over money (grep test).

### 17.2 E2E (Playwright; Dodo test mode on staging for the billing flows)
- Owner with two businesses: upgrade one, the other stays Free; result page confirms the right business.
- Cancel → scheduled; resume; downgrade scheduled → "Keep Pro".
- Trial on first business; second business starts on Free with the reason.
- Migration: a seeded paid account → primary + comp rows; T-14 notice delivered once (or suppressed with `MAIL_DELIVERY=off`).
- Admin: impersonate (read) → write 403 → stop; maintenance on/off; audit rows for each.

### 17.3 Screenshots
pa01–pa25 at the sizes in §15, light and dark, produced by `apps/web/tests/screens/platform-admin.shots.ts` and `billing.shots.ts`.

### 17.4 Blockers
- **Dodo confirmations** (§3.3, §3.7): per-subscription `tax_id`/business name; merchant-of-record status for domestic Indian sales; tax-exclusive product configuration; enable the 7-day subscription grace period in Dodo settings. Phase A's checkout can't ship without the first two.
- BE-PA-05..09 block phase A's web PR (the per-business page would show states Dodo never confirmed).
- BE-PA-10 blocks rendering any admin billing action (ADM-FR-22).
- BE-PA-23 blocks impersonation in the UI (ADM-FR-02/03).

---

## 18. Sequencing with in-flight work

**Analytics B (`feat/analytics-trends-api`, worktree `analytics`, open)** changes `src/lib/reporting/{compare,index,orders,sales}.ts`, adds `reporting/trends.ts`, `analytics/analytics-cache.service.ts`, `analytics/dto/trends.dto.ts`, and adds codes to `packages/domain/src/errors.ts`.
- **Migrations:** Analytics B may take `20261021100000`; this domain's first migration is **`20261023100000_business_billing`**, then `20261024100000_business_billing_not_null` in B. If Analytics C's rollup (`sales_daily`, suggested `20261019100000_analytics_rollup` in its brief, but that stamp is now taken by `20261019100000_loyalty_coupons`) lands after us, it takes the next free stamp after `20261024100000`; if before, `20261022100000`. Coordinate in the PR.
- **`packages/domain/src/errors.ts`** and the generated `contract`/`validation`/`capabilities.json`: both regenerate. Land Analytics B first, rebase, `pnpm contract:generate`.
- **`src/lib/reporting`:** we only *read* it (P10 `invoiceWindowSql`, P11 `salesFiguresBy`, `compareRange`, `resolveAnalyticsRange`). Analytics B is changing `compare.ts` and `sales.ts`; pa10/pa11 are phase C, so they build on whatever B merged. No edits from this domain.
- **`packages/domain/src/feature-registry.ts`:** we add the `franchise` feature and stop using `PLAN_FEATURE_LABELS` for gating (D7, D13); Analytics A made `analytics` core (BE-ANA-17). Different lines; rebase.
- **Caches:** we change `lib/common/utils/access-cache.util.ts` invalidation from per-owner to per-business. If `analytics-cache.service.ts` keys any figure on plan or tier, it must call the per-business invalidation; it doesn't today on its branch (it caches report figures by business and range), so no change expected — check on rebase.
- **Analytics C (builder, rollup, multi-outlet strip):** the multi-outlet strip (analytics D13) shows each outlet's figures; with per-business plans an outlet without `analytics` features available on its plan must be omitted or labelled, not shown. P11 can read `sales_daily` for closed days once C ships; until then live SQL with the 366-day cap.
- **Order path:** Analytics B doesn't touch `order.service.ts`; our in-transaction counter changes `order/order.service.ts:1461-1469`, `customer-order.service.ts`, `online-order.service.ts`, `order-events.processor.ts`. Customers B/C (loyalty listeners, campaigns) are merged; rebase if they move.
- **Servers:** the analytics worktree owns :3000/:5173; this domain's agents use other ports or none (never 6000).

**Account area (#48/#49, merged):** pa21/pa22 move its billing components into the business; the account nav keeps "Plan and billing" → pa21; the security page gains "Support access" (§9).

**Franchise (PRD 17):** FRN-FR-04/08/23 amendments (§16.1) ship with phase A's gate change; the franchise web domain hasn't started, so no code conflict.
