# Pricing v3: what code must change

- **Date:** 2026-10-23
- **Status:** plan only. Nothing here is implemented. Build only after the user approves `PLANS.md`, including the open questions in §9.
- **Base:** `origin/dev` `2d3ca9ac`. Paths are relative to the monorepo root.

## 0. Principles

- **One source of truth.**
  - The registry in `packages/domain/src/feature-registry.ts` decides access.
  - The API guard (`FeatureAccessGuard`), the toggles (`BusinessService.enableFeature`), the expiry trim (`subscription.service.ts` ~L561), the web `can()` and the plan cards (`apps/web/src/lib/billing/plan-features.ts`) all read it.
  - Every change below goes through the registry first.
- **"A plan grants, a toggle enables" (D7) stays.**
  - Features the owner turns on stay toggles: online ordering, online bookings, reviews.
  - Capabilities the plan simply has are `planOnly`: themes, branding removal, LAN hub, accounting integrations, attendance, inventory automation, priority support, franchise, custom domain.
- **Public guest paths need a guard variant.** `FeatureAccessGuard` returns early when there is no `request.businessUser`, so `@RequireBusinessFeature` does nothing on `/order-online/:slug/*`, `/public/*` and `/customer-auth/*`. Today those paths check `enabledFeatures.includes(...)` only.
  - Add one helper, `assertBusinessFeatureGranted(restaurant, slug)`, in `apps/api/src/lib/billing/` (next to `resolveEntitlement`). It reads the tier from the same cached access state and throws a guest-safe 404/409 code (`ONLINE_ORDERING_UNAVAILABLE`, …), never `FEATURE_NOT_IN_PLAN`. Guests must not see plan language.
- **Money-path rule.** Any change touching checkout/order creation (online-ordering gate, device limit on offline sync) ships with unit tests (CLAUDE.md).
- **Migrations.** Hand-author them, apply them to the dev and test DBs only, and call out in the PR that they are not on staging/prod.

---

## 1. Registry changes (`packages/domain/src/feature-registry.ts`)

### 1.1 New slugs

| Slug | Tier | Type | dependsOn | Gates | Offered to |
|---|---|---|---|---|---|
| `online-ordering` | STARTER | toggle | `menu` | Online pickup checkout, quote, coupon preview, payment intents; Settings › Online ordering writes | restaurant, cafe, bar, food_truck (plus retail later) |
| `online-bookings` | STARTER | toggle | `reservations` | Guest booking create/slots; Settings › Online bookings. **Not** the token tracker/cancel/.ics, which must keep working for bookings already made. | restaurant, cafe, bar, food_truck |
| `reviews` | STARTER | toggle | — | Guest review submit (visit, dish, booking), public reviews page, staff Reviews page, moderation. Delivery feedback rides `delivery`. | all food types |
| `guest-page-themes` | STARTER | planOnly | — | Storefront fields beyond basic identity: palette/theme, banner, announcement, featured row, menu link | all |
| `attendance` | GROWTH | planOnly | `team` | `POST team/shifts/clock-in`, `clock-out`, overtime reads | all |
| `lan-hub` | PRO | planOnly | `pos` | `POST devices/:deviceId/hub` (designate); hub key/replica endpoints used by the desktop hub | all |
| `accounting-integrations` | PRO | planOnly | — | `accounting/export` with provider ≠ `generic-csv` | all |
| `inventory-automation` | PRO | planOnly | `inventory` | `purchase-orders/auto-reorder/rules*`, `analytics/predictions/*` | all with inventory |
| `priority-support` | PRO | planOnly | — | Nothing enforced. Shown on cards and in Settings › Billing; read by the support tooling. | all |
| `franchise` | ENTERPRISE | planOnly | — | Franchise create / add location / sync (see §3.9) | all |
| `custom-domain` | ENTERPRISE | planOnly, `backed: false` until D2 | — | Nothing yet | all |

### 1.2 Changed slugs

| Slug | Today | New | Note |
|---|---|---|---|
| `white-label` | ENTERPRISE | **PRO**, planOnly | Relabel it "Remove Powered by Luna". `STOREFRONT_PLAN_POLICY.poweredByRemovable` becomes `featureGranted(tier, 'white-label')` (§3.6). |
| `ai-assistant` | PRO | **GROWTH** | Only if the Growth taster is approved. The allowance (50) does the limiting; `aiMessagesPerPeriod` on the Growth plan row becomes 50. The comment in the registry about PRO must be rewritten. |
| `api` | ENTERPRISE | unchanged | Optionally move the tier check from `api-key.service.ts` to `@RequireBusinessFeature('api')`. |
| `delivery` | GROWTH | unchanged | Remove `'delivery'` from `HIDDEN` in `apps/web/src/lib/billing/plan-features.ts` (D5 is over). |

### 1.3 Related edits

- `BUSINESS_TYPE_CONFIGS`: add the new toggle slugs to `availableFeatures` per type. `online-ordering` and `reviews` should be in `defaultExtras` for restaurant/cafe/food_truck: default-on, and the plan decides.
- `DEFAULT_CONFIG`: unchanged.
- `PLAN_FEATURE_LABELS` and `subscription.mapper.ts#featuresForPlan`: add the display keys `onlineOrdering`, `reviews`, `lanHub`, `accountingIntegrations`, `prioritySupport`, `franchise`. The DTO is `apps/api/src/modules/subscription/dto/subscription-response.dto.ts`; the key map is `subscription.service.ts` ~L79.
- **Tests that must change:**
  - `apps/api/src/modules/business/config/feature-registry.spec.ts` (tiers, picks, planOnly never in `enabledFeatures`);
  - `business-types.spec.ts`;
  - `apps/web/src/lib/access/capability-parity.test.ts`;
  - `apps/web/src/lib/billing/billing.test.ts`.
- The generated route-capability manifest (`findRouteCapability`) must be regenerated after the decorators change.

## 2. Plan limits schema

### 2.1 `SubscriptionPlan` (apps/api/prisma/schema.prisma ~L2920)

```prisma
/// Registered (paired) devices per business; -1 = unlimited.
maxDevices              Int @default(-1) @map("max_devices")
/// Campaign emails per business-local month; -1 = unlimited, 0 = none.
campaignEmailsPerPeriod Int @default(0)  @map("campaign_emails_per_period")
/// Message credits (paise) granted each month once the credit ledger ships.
includedCreditsPaise    Int @default(0)  @map("included_credits_paise")
```

- Drop `maxLocations` in the same migration. It has been deprecated (D6) and read by nothing for a release.
- Migration name: `plans_v3_limits`.

### 2.2 Per-business grants (grandfathering, comps, future add-ons)

```prisma
model BusinessFeatureGrant {
  id           String    @id @default(uuid())
  restaurantId String    @map("restaurant_id")
  slug         String                     // registry slug
  source       String                     // grandfather | comp | addon
  expiresAt    DateTime? @map("expires_at")
  createdBy    String?   @map("created_by")
  createdAt    DateTime  @default(now()) @map("created_at")
  @@unique([restaurantId, slug, source])
  @@index([restaurantId])
  @@map("business_feature_grants")
}
```

Plus `BusinessLimitGrant` (or a JSON column on the same table) for `devices` (+N) once the device add-on is sold.

- `featureGranted(tier, slug, enabledFeatures, grants?)` gains an optional `grants: readonly string[]` (unexpired slugs).
- `resolveEntitlement` loads the grants with the subscription and caches them in the same `biz-features` access state. `FeatureAccessGuard`, `planFeaturesForTier` and `CapabilitiesService` pass them through, so the web and the API stay identical.
- The expiry trim job must skip slugs with a live grant, and switch them off when the grant expires (with the usual read-only grace).

### 2.3 Entitlement and usage

- `apps/api/src/lib/billing/entitlement.ts`: `limits` becomes `{ teamMembers, ordersPerMonth, aiMessages, devices, campaignEmails }`. Update `toPlanRef` and the Free fallback constant (`maxDevices: 1`).
- `apps/api/src/modules/subscription/usage-tracking.service.ts`:
  - add `checkDeviceLimit(restaurantId, db?)`, which counts active non-revoked `Device` rows;
  - add a `devices` metric to `getBusinessUsage` (`GET /business/:id/billing/usage`);
  - extend the `BusinessUsage.metric` union.
- `apps/api/prisma/seed.ts`:

  | Plan | maxDevices | aiMessagesPerPeriod | campaignEmailsPerPeriod |
  |---|---|---|---|
  | Free | 1 | — | — |
  | Starter | 3 | — | — |
  | Growth | -1 | **50** (if the taster is approved) | — |
  | Pro | -1 | — | 2000 |
  | Enterprise | -1 | — | -1 |

  - Update the descriptions to the new themes.
  - Seeded `features` JSON stays display-only.
- Admin DTOs (`apps/api/src/modules/admin/dto/create-plan.dto.ts`, `update-plan.dto.ts`): add `maxDevices`, `campaignEmailsPerPeriod`, `includedCreditsPaise` (`@IsInt() @Min(-1)`). Following D22, a change to `maxDevices` on a plan with subscribers needs a new version, like the other limits. `campaignEmailsPerPeriod` and `includedCreditsPaise` are planning numbers and are not frozen, like `aiMessagesPerPeriod`.

## 3. Missing gates: ungated today, tier-gated in v3

| # | Feature | File(s) | Change | Tests |
|---|---|---|---|---|
| 3.1 | Online pickup ordering | `apps/api/src/modules/customer-order/online-order.controller.ts` (L95 checkout, L139 quote, L183 coupon preview, L198/214/241 payment); `online-order.service.ts` (`publicOnlineConfig`, `getOnlineMenu`) | `assertBusinessFeatureGranted(r, 'online-ordering')` in the service before any price/checkout work. `config` returns `acceptsOrders: false` instead of throwing, so the page renders view-only. Staff settings `PUT business/:businessId/online-ordering/settings` gets `@RequireBusinessFeature('online-ordering')`; the GET stays open for the upsell card. | **money path:** checkout refused when not granted; quote/coupon unaffected by the client; grace path |
| 3.2 | QR self-order and delivery on public paths | `customer-order.service.ts#assertSelfOrderAvailable` (~L193); `online-order.service.ts#publicOnlineConfig` (~L325) | Replace `enabledFeatures.includes('qr-ordering' / 'delivery')` with `featureGranted(tier, slug, enabledFeatures, grants)`, so a downgrade takes effect without waiting for the trim job | unit |
| 3.3 | Online bookings | `apps/api/src/modules/online-booking/online-booking.controller.ts` L95/102/112 (public create/slots), L212/220 (settings) | Public: `assertBusinessFeatureGranted(r, 'online-bookings')` (guest copy: "This outlet takes bookings by phone"). Settings: `@RequireBusinessFeature('online-bookings')`. Token tracker/cancel/.ics stay ungated. | unit |
| 3.4 | Reviews | `apps/api/src/modules/review/review.controller.ts`: guest submit L129/206/253, public lists L279/295, staff L309–429 | Guest submit/list: helper with slug `reviews`. Staff routes: `@RequireBusinessFeature('reviews')` (reads allowed during grace). Delivery feedback L231 stays under `delivery`. The `guest-notify` review prompts skip businesses without the grant. | unit |
| 3.5 | Guest page themes | `apps/api/src/modules/storefront/storefront.service.ts` (save path), `packages/domain/src/storefront.ts` (projection) | On save, reject theme fields without `guest-page-themes` (`FEATURE_NOT_IN_PLAN` with `details.fields`). In the projection, render basic identity only when not granted. Saved values are kept, not deleted, so they return on upgrade. | unit (save + projection) |
| 3.6 | Remove "Powered by Luna" | `packages/domain/src/storefront.ts` `STOREFRONT_PLAN_POLICY` (L52), `storefront.service.ts` L654, `apps/web/src/lib/store/StoreFooter.svelte` L87 | Change `poweredByRemovable` from a constant to `featureGranted(tier,'white-label')`; add an owner toggle `storefront.poweredBy`. Check guest email templates (`EMAIL_MARK_URL`) and the receipt footer for the same mark, and gate them the same way. | unit |
| 3.7 | Attendance | `apps/api/src/modules/team/team.controller.ts` L292 `shifts/clock-in`, L311 `shifts/clock-out` (+ overtime reads) | `@RequireBusinessFeature('attendance')`. Clock-out stays allowed during grace (`@AllowGraceWrites`) so nobody is left clocked in. | unit |
| 3.8 | LAN hub | `apps/api/src/modules/device/device.controller.ts` L174 `:deviceId/hub` (designate); hub-related reads in `device-public.controller.ts` | `@RequireBusinessFeature('lan-hub')` on designate. On loss of grant, the hub flag is cleared by the trim job and tills fall back to cloud + per-device offline; the desktop must handle the 403 gracefully. | unit + desktop smoke |
| 3.9 | Franchise / HQ | `apps/api/src/modules/franchise/franchise.controller.ts` (create L35, add location L114/136, sync L282/316) | Franchise routes have no `:businessId`. Add `Franchise.contractTier` (ENTERPRISE when sold, set by platform admin), checked in `validateFranchiseAccess` for writes. Reads stay available for existing franchises during the grant. | unit |
| 3.10 | Accounting integrations | `apps/api/src/modules/accounting/accounting.controller.ts` L61 `export` | If `dto.provider !== 'generic-csv'`, require `accounting-integrations` (service check, since the decorator can't see the body). Downloads of past exports stay open. | unit |
| 3.11 | Inventory automation | `apps/api/src/modules/purchase-order/purchase-order.controller.ts` L126/137 (`auto-reorder/rules`); `apps/api/src/modules/analytics/predictions/prediction.controller.ts` (no gate today) | `@RequireBusinessFeature('inventory-automation')`. Predictions also need a tenant-scope review: they have no feature gate today; run the tenant-isolation-auditor. | unit |
| 3.12 | Device limit | `apps/api/src/modules/device/device.controller.ts` L95 `pair` (code creation) and the claim in `device-public.controller.ts`; `offline/offline-grant.controller.ts` | `checkDeviceLimit` before issuing a pairing code and again on claim, inside a transaction with an advisory lock (as the team seats do). Error: `DEVICE_LIMIT` with `{ used, limit }`. Existing devices over the limit are never revoked automatically (migration §8). | unit (race) |
| 3.13 | Assistant taster | `apps/api/src/modules/agent/agent-allowance.service.ts` | No code change if `ai-assistant` → GROWTH and the plan row holds 50. Verify that the allowance-exhausted state (`apps/web/src/lib/assistant/states.ts`) shows the Pro upsell, not a dead end. | unit |
| 3.14 | Campaign email allowance | `apps/api/src/modules/customer/campaigns/campaign-dispatch.service.ts` (+ `MarketingSendCounter`) | Enforce `campaignEmailsPerPeriod` at dispatch; block with `CAMPAIGN_ALLOWANCE_EXHAUSTED` until credits exist | unit |

**Unchanged on purpose:**
- the `aggregator` settings (D-AG-2, books);
- `tax`, `tax/einvoice`, `privacy-request`, `cash-drawer`, `manager-approval`, `receipt` (email), `offline` (per-device selling);
- the `display` board, `push`, `owner-home`, `account/outlets/today`.

## 4. Upgrade prompts and paywall UX (apps/web)

**One shared pattern.** `PlanLockedNotice.svelte` (exists) for whole pages, and an inline variant for a locked section or field. Every prompt names the plan and its price, says what the owner gets, and has one button to Settings › Billing with `?plan=<tier>`.
- The `can()` deny reason for a plan miss (`FEATURE_NOT_IN_PLAN`) should render **visible-but-locked** in the nav (lock glyph + tier chip). Today it hides the item.
- Hiding stays for role denials.

| Location | Trigger | Prompt |
|---|---|---|
| POS (`routes/(protected)/[business]/[slug]/pos`) | Bills ≥ 80 % / 100 % of 300 | `BillingBanner.svelte`: "240 of 300 bills used this month", then "Bills paused for new orders. Starter removes the limit." Check how the existing order-quota error is shown and keep it. |
| Settings › Devices (`settings/devices`) + device pair flow (`(device)/pair`) | `DEVICE_LIMIT` | Dialog: "Free includes 1 device. Starter includes 3 (₹299/mo); Growth unlimited." Starter also offers "Add a device ₹99/mo" once add-on billing exists. |
| Settings › Billing › Usage (`lib/billing/UsageMeters.svelte`) | Always | Add a devices meter (and assistant / campaign emails where present) |
| Settings › Online ordering (`settings/online-ordering`) | Not granted | Card: zero-commission ordering on your Luna page, with a preview screenshot; Starter |
| Settings › Online bookings (`settings/online-bookings`) | Not granted | Same pattern; Starter |
| Reviews (`[slug]/reviews`) + Settings › Guest pages › Reviews | Not granted | Starter |
| Settings › Guest pages (`settings/guest-pages`) | Theme section not granted | Inline lock on theme/banner/announcement/featured; identity fields stay editable; the live preview shows the locked look with a watermark "Starter" |
| Settings › Guest pages, footer row | `white-label` not granted | "Powered by Luna. Remove on Pro." |
| Team › Attendance tab (`[slug]/team`) | Not granted | Growth |
| Settings › Offline (`settings/offline`), hub section | `lan-hub` not granted | Pro: "Keep every till in sync when the internet drops" |
| Settings › Accounting (`settings/accounting`) | Provider picker | Tally/Zoho/QB/Xero locked with a Pro chip; CSV enabled |
| Inventory › Purchase orders, auto-reorder section | Not granted | Pro |
| Assistant (`[slug]/assistant`) | Allowance exhausted (Growth 50) | "You've used this month's 50 messages. Pro includes 1,000." |
| Plan cards (`lib/billing/PlanCards.svelte`, `plan-features.ts`) | — | Regenerate from the registry: add the new slugs to `featureLine`; remove `delivery` from `HIDDEN`; add limit lines (devices, assistant); move "franchise" behind the registry (`franchise` slug) instead of the hard-coded `m.billing_feature_franchise()` |
| **Guest side** (`routes/(store)/…`) | Business lacks `online-ordering` / `online-bookings` / `reviews` | Never a plan message. Show "Order at the counter", "Call to book" (tap-to-call) or no review sheet. Strings go in the en/hi/mr catalogs (`packages/i18n/messages`). |
| Marketing (`apps/marketing/src/content/claims.ts`, `faq.ts`) | — | Update the plan claims, the device limit and Free's view-only page |

## 5. Admin plan editor (`apps/web/src/routes/(protected)/admin/plans/[id]/+page.svelte`, `new`)

1. Add fields for `maxDevices`, `campaignEmailsPerPeriod`, `includedCreditsPaise`, next to the existing `maxTeamMembers` / `maxOrdersPerMonth` / `aiMessagesPerPeriod` / `aiTrialMessages`. Show `-1` as "Unlimited" with a checkbox, using the existing pattern.
2. Add a read-only **"What this tier grants"** panel generated from the registry (`planFeaturesForTier(tier)`), grouped by area. This replaces the free-form `features` JSON editing. The JSON is display-only (D7) and invites drift.
3. On the admin business detail page (`admin/businesses/[id]`), add a **Feature grants** panel:
   - list, add and revoke `BusinessFeatureGrant` rows (slug picker from the registry, source `comp`/`grandfather`, expiry date, reason);
   - each change is audited in `PlatformAuditLog` and needs step-up, as plan moves do.
4. Version warning (D22): editing `maxDevices` on a plan with subscribers prompts "create a new version".

## 6. Credits and add-on billing (later; not needed for the tier mapping)

- **Prepaid message-credit ledger.** Reuse the `AiAllowanceLedger` / `AiAllowancePeriod` pattern:
  - a wallet per business in paise;
  - debits per send at the rates in PLANS.md §4;
  - Razorpay one-time orders for the packs;
  - a GST platform invoice per pack (`platform-invoice`).
- **AI packs.** Add a ledger credit row to the allowance period (`+1,000`, 90-day expiry).
- **Extra device add-on.** Needs a Razorpay subscription add-on (or a second plan line) and a `BusinessLimitGrant` row.
- **Multi-outlet discount.** Razorpay offer/coupon applied at checkout when the payer already has 1–3 paid businesses.

---

## 7. Proposed PR plan

One build agent at a time. Each PR is reviewed, verified, merged and redeployed before the next.

| PR | Scope | Depends on | Size | Migrations |
|---|---|---|---|---|
| **P1: registry v3** | `packages/domain` §1. New slugs, tier moves (`white-label` → PRO; `ai-assistant` → GROWTH if approved), type configs, `PLAN_FEATURE_LABELS`, mapper, card generator (remove the delivery hide, new lines, franchise from the registry), spec and parity updates. No gates yet: new toggle slugs default-on, so nothing breaks. | — | M | none |
| **P2: limits + grants** | §2. `maxDevices` / `campaignEmailsPerPeriod` / `includedCreditsPaise`, drop `maxLocations`, `BusinessFeatureGrant`; `resolveEntitlement` + access cache + `featureGranted(…, grants)`; usage metric for devices; seed; admin DTOs; trim job respects grants. | P1 | M | `plans_v3_limits`, `business_feature_grants` (dev + test only) |
| **P3: grandfather job** | One-off script/command: for every business currently *using* a feature that moves up (online ordering on, any review, online-booking settings saved, a theme set, >1 device, clock-ins in the last 30 days, a non-CSV accounting export, a hub designated, auto-reorder rules), insert a `grandfather` grant expiring in 90 days. Add notice emails (day 0 / −30 / −7) and an in-app banner via `announcement` or a business notice. **Must run before P4 is deployed.** | P2 | S | none |
| **P4: API gates** | §3.1–3.14, with the public-path helper `assertBusinessFeatureGranted` and guest-safe error codes. Money-path tests for checkout; race test for the device limit. Run the tenant-isolation-auditor and money-path-reviewer agents on the diff. | P2, P3 | L | none |
| **P5: web paywall UX** | §4. Locked-not-hidden nav, notices, device dialog, usage meters, guest-side states, i18n strings (en/hi/mr), plan cards. Playwright checks for one locked page per tier and for the guest view-only page. | P1, P4 | L | none |
| **P6: admin editor + grants panel** | §5 | P2 | M | none |
| **P7: marketing + docs** | Pricing page and claims, FAQ, `docs/PRICING-MODEL.md` (stale since 2026-07) replaced by a pointer to `pricing-v3/PLANS.md`, help docs for the device limit | P5 | S | none |
| **P8 (later): credits + add-ons** | §6. Credit ledger, packs, AI packs, device add-on, multi-outlet discount | P2 | L | `message_credits` |

- **Critical path to launch:** P1 → P2 → P3 → P4 → P5. P6 and P7 can run alongside P5 or after it; P8 follows launch.
- **Gate before P4 merges.** Confirm on staging/prod how many businesses P3 grants to. If any paying subscriber would lose a feature they use, they get a grant, never a silent cutoff.
- **Verification per PR:** the `verify-changes` gate (typecheck, tests, build, per-file lint, design tokens). Never run repo-wide `npm run lint` in the API (CLAUDE.md).
