# Settings: Loyalty & rewards

- **Route:** `/[business]/[slug]/settings/loyalty` · **File:** `frontend/src/routes/(protected)/[business]/[slug]/settings/loyalty/+page.svelte` + `+page.ts`
- **Area:** Tenant app / settings / operations (loyalty)

## Purpose
Configure the points programme: on/off, earn and redeem rates, built-in tier thresholds and multipliers. Also manage custom tiers and create time-boxed promotions.

## Access
- **Who:** staff session. Backend, all routes `@RequireBusinessFeature('loyalty')`:
  - `GET`/`PUT /loyalty/settings`: `super_admin`, `franchise_owner`, `restaurant_owner`, `manager`.
  - `POST /loyalty/tiers` and `POST /loyalty/promotions`: the same roles.
  - `GET /loyalty/tiers` and `GET /loyalty/promotions`: any member.
- **UI gating:** none. The route isn't in `ROUTE_FEATURE_MAP`. With `loyalty` off, the settings GET 403s, `loyaltySettings` is `null`, and the page shows a load-failure message. During the grace period, saves 403 `FEATURE_GRACE_READONLY`.
- See [permissions-and-features.md](../../../../../../global/permissions-and-features.md) and [errors.md](../../../../../../global/errors.md).

## Inputs
- **Route params:** `business`, `slug`.
- **Parent layout data used:** `businessId`.

## Data loaded
| When | Call | Purpose | Notes |
|---|---|---|---|
| load (`depends('app:loyalty-settings')`) | `GET /business/:businessId/loyalty/settings` (`lib/api/loyalty.ts#getLoyaltySettings`) | `{settings: LoyaltySettings}` | Error → `null` plus an `error` string |
| mount (client) | `GET …/loyalty/tiers` (`#getLoyaltyTiers`) | Custom tiers | `Promise.allSettled` with the next row; a failure just shows empty |
| mount (client) | `GET …/loyalty/promotions?all=true` (`#getLoyaltyPromotions`) | All promotions, including inactive and ended | Same; goes through the client GET cache |

`LoyaltySettings`:
- `enabled`
- `pointsPerUnit`, `redemptionRate`, `minimumRedemption`
- `tiers{silver,gold,platinum}` (lifetime-point thresholds)
- `tierMultipliers{bronze,silver,gold,platinum}`

The backend also has **`pointsExpiryDays`** (see the rebuild notes).

## Client state
- Programme form, synced from `settings` via `$effect`:
  - `enabled`, `pointsPerUnit` (default 1), `redemptionRate` (0.1), `minimumRedemption` (100)
  - Thresholds: `tierSilver` 500, `tierGold` 2000, `tierPlatinum` 5000
  - Multipliers: `multBronze` 1.0, `multSilver` 1.25, `multGold` 1.5, `multPlatinum` 2.0
- Custom tiers: `tiers[] {id?, name, minPoints, multiplier, perks?, color?, sortOrder}`, `tiersLoaded`, `isSavingTiers`. New tiers cycle through 6 default colours.
- Promotions: `promotions[]`, `promotionsLoaded`, and the create dialog fields:
  - `promoName`
  - `promoType`: `bonus_points`, `multiplier` or `free_item`
  - `promoBonusPoints` (100), `promoMultiplier` (2.0)
  - `promoStartDate` (today), `promoEndDate` (+1 month)
- Promotion status is derived on the client: Inactive (`!active`), Scheduled (now < start), Ended (now > end), Active.

## User actions
| Action | Preconditions | Call | On success | On failure |
|---|---|---|---|---|
| Save programme | — | `PUT /business/:businessId/loyalty/settings` `{enabled, pointsPerUnit, redemptionRate, minimumRedemption, tiers, tierMultipliers}` (`#updateLoyaltySettings`) | Toast; invalidate `app:loyalty-settings` | Toast `userFriendlyError` (400 validation messages) |
| Add or remove tier row | programme enabled | none | — | — |
| Save tiers | every tier has a name | `POST …/loyalty/tiers` `{tiers: sorted by minPoints, sortOrder re-indexed}` (`#configureLoyaltyTiers`) | Replaces with the server's tiers; toast | Toast |
| Create promotion | name; both dates; end > start | `POST …/loyalty/promotions` `{name, type, startDate ISO, endDate ISO, bonusPoints? (bonus_points), multiplier? (multiplier)}` (`#createLoyaltyPromotion`) | Prepended; dialog closes; toast | Toast |

Promotions can't be edited, deactivated or deleted from this page.

## UI states
- **Load failure or feature off:** a single "couldn't load" message instead of the form.
- **Programme disabled:** only the on/off control and save are shown. The points, threshold, multiplier, custom-tier and promotion sections are hidden.
- **Tiers or promotions:** loading, empty, and list states each.
- **Saving:** the relevant control is disabled.

## Realtime
None.

## Validation rules
| Field | Client | Server (`UpdateLoyaltySettingsDto` etc.) |
|---|---|---|
| `pointsPerUnit` | min 0, step 0.1 | number, **≤ 4 decimal places**, 0–10000 |
| `redemptionRate` | min 0, step 0.01 | number ≥ 0 |
| `minimumRedemption` | min 1 | number ≥ 1 |
| `tiers.silver/gold/platinum` | min 1 | number ≥ 1 each. **No ordering check** (silver < gold < platinum isn't enforced anywhere). |
| `tierMultipliers.*` | min 1, step 0.05 | number, ≤ 4 dp, 1–10 |
| `pointsExpiryDays` | **no field** | optional int 1–3650, or `null` = never expire |
| custom tier | name required | `name` non-empty, `minPoints` int ≥ 0, `multiplier` ≥ 0.01, `perks` string[], `color` string, `sortOrder` int ≥ 0 |
| promotion | name; dates; end > start; bonus min 1; multiplier min 1.01 | `name` and `type` non-empty; `bonusPoints` int ≥ 1; `multiplier` ≥ 0.01; dates required; optional `conditions` object and `active` |

## Navigation
- **Reached from:** settings section nav ("Loyalty").
- **Links / goes to:** none.

## Design references

Visual references (inspiration, not spec; see [design-refs/README.md](../../../../../../../design-refs/README.md)): [R13](../../../../../../../design-refs/R13-settings-section-form-completion.png)

- **Cards:** Programme (on/off, earn rate, redemption rate, minimum redemption, expiry), whose sticky Save sends `PUT …/loyalty/settings`; Tiers; Promotions.
- **Expiry (R13 radio cards):** "Never" vs "After N days", mapping to `pointsExpiryDays` `null` or 1–3650 (`SETTINGS-LOYALTY-SA-01`).
- **Redemption example:** in ₹ with the shared formatter, never hard-coded.
- **Grace:** every card is read-only during grace (`SETTINGS-LOYALTY-MF-02`).

## Known issues and rebuild notes
- **Add `pointsExpiryDays`** (loyalty batch, FIX-LOG): opt-in expiry, FIFO, never negative, run nightly. The UI can't set or clear it today. Provide "never" (`null`) and 1–3650 days.
- **Bound decimal places** on the client to match the server's 4-dp precision bounds on `pointsPerUnit` and the multipliers.
- **Validate threshold ordering** (silver < gold < platinum) on the client.
- **Two overlapping tier systems:** fixed thresholds and multipliers in settings, plus custom tiers via `/loyalty/tiers`. Decide on one model in the rebuild.
- **Earn rules are server-side:** points are earned on subtotal minus discounts (behaviour change), are reversed on cancel and proportionally on refund. Help text should say this rather than "on every order".
- **Promotions:** add edit and deactivate. `free_item` has no item picker or `conditions` UI.
- **Gate on the `loyalty` feature** in the nav or route guard instead of relying on a load error.
- **Currency in help text:** the redemption example uses a hardcoded "$". Use the business currency ([formatting.md](../../../../../../global/formatting.md)).

## Must fix in the rebuild

| ID | Priority | Problem today | Required behaviour | Source |
|---|---|---|---|---|
| `SETTINGS-LOYALTY-MF-01` | P1 | With `loyalty` off, or for staff and viewers (settings GET is MANAGER+), the page shows a generic load failure. | Route-guard on `loyalty`. Separate states for `FEATURE_DISABLED`, forbidden and load error. | `loyalty.controller.ts:35` |
| `SETTINGS-LOYALTY-MF-02` | P1 | Saves during the grace period fail with a generic toast. | Handle `FEATURE_GRACE_READONLY`: disable writes and show the banner. | `feature-access.guard.ts:48` |
| `SETTINGS-LOYALTY-MF-03` | P1 | Threshold order (silver < gold < platinum) isn't validated. Decimal precision isn't bounded (the server allows ≤ 4 dp). | Client validation that matches the server. | `loyalty-settings.dto.ts` |
| `SETTINGS-LOYALTY-MF-04` | P2 | The redemption example hardcodes "$". The help text says "points on every order". | Use the business currency. Explain earning on subtotal minus discounts, reversal on cancel and pro-rata on refund. | FIX-LOG loyalty batch |

## Should add

| ID | Priority | Capability | Backend support | Source |
|---|---|---|---|---|
| `SETTINGS-LOYALTY-SA-01` | P1 | `pointsExpiryDays`: "never" (`null`) or 1–3650 days. Explain FIFO expiry, run nightly, never negative. | Existing: `PUT /loyalty/settings` (`loyalty-settings.dto.ts:81`). | FIX-LOG loyalty batch |
| `SETTINGS-LOYALTY-SA-02` | P2 | Edit and deactivate promotions. | Needs backend work (only create and list exist). | `loyalty.controller.ts:240` |
