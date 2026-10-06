# Coupons

- **Route:** `/[business]/[slug]/coupons` · **File:** `frontend/src/routes/(protected)/[business]/[slug]/coupons/+page.svelte` (+ `+page.ts`)
- **Area:** `(protected)/[business]/[slug]` / Marketing → Coupons

## Purpose
Create, edit and delete the promo codes customers can apply at online checkout (flat amount, percentage with an optional cap, or free delivery), with eligibility and usage limits.

## Access
- **Who:** signed-in member. Backend: every coupon route is `@BusinessRoles(SUPER_ADMIN, FRANCHISE_OWNER, RESTAURANT_OWNER, MANAGER)`, including the **list**. No `@RequireBusinessFeature`.
- **UI:**
  - The sidebar and bottom nav show it to `owner`/`restaurant_owner`/`manager` when feature `orders` is enabled.
  - On the page, `canEdit = canModify(userRole)` (false only for `viewer`/`accountant`) hides create, edit and delete.
  - Mismatch: STAFF passes `canModify` but every call 403s.
  - VIEWER/ACCOUNTANT cannot even list.
- **Redirects and guards:** parent layout only. `/coupons` is not in `ROUTE_FEATURE_MAP`. See [permissions-and-features.md](../../../../../global/permissions-and-features.md).

## Inputs
- **Route params:** `business`, `slug`.
- **Query params:** none.
- **Parent layout data used:** `businessId`, `userRole`.

## Data loaded
| When | Call | Purpose | Notes |
|---|---|---|---|
| load | `GET /business/:businessId/coupons` (`coupon.ts#listCoupons`) | Bare array `Coupon[]`, newest first | No pagination. SvelteKit `fetch`, so no client cache. Failure → `[]` plus an `error` that is never rendered. |

Verified in `routes.json`.

## Client state
- `coupons: Coupon[]` (seeded from load, then mutated locally).
- `dialogOpen`, `editingId: string|null`, `saving`, `deletingId`.
- `form` (all strings/bools): `code`, `description`, `discountType` (`flat`|`percent`|`free_delivery`, default `flat`), `discountValue`, `maxDiscount`, `minOrderValue`, `firstOrderOnly`, `totalRedemptionLimit`, `perCustomerLimit`, `validFrom`, `validUntil` (`YYYY-MM-DD`), `active` (default true).
- Derived per row:
  - Discount label: "N% off (max M)", "N off", or "Free delivery". Amounts have no currency formatting.
  - Conditions: "Min order N", "First order only", "N/customer", "Until YYYY-MM-DD".
  - Usage: `redemptionCount[/totalRedemptionLimit]`.
  - Status: Expired if `validUntil < now`, otherwise Active or Inactive.
- Persistence: none.

## User actions
| Action | Preconditions | Call | On success | On failure |
|---|---|---|---|---|
| New Coupon (header or empty-state action) | `canEdit` | Opens the dialog with an empty form | — | — |
| Edit | `canEdit` | Opens the dialog prefilled. Dates come from `validFrom/validUntil.slice(0,10)`. | — | — |
| Create | client validation passes | `POST /business/:businessId/coupons` with `CouponInput` (`coupon.ts#createCoupon`) | Prepended to the list, toast "Coupon created", dialog closed | Toast `userFriendlyError(e)` |
| Save changes | client validation passes | `PATCH /business/:businessId/coupons/:id` with the full payload (`#updateCoupon`) | Row replaced, toast "Coupon updated" | Toast |
| Delete | `canEdit`, then `confirm("Delete coupon CODE?")` | `DELETE /business/:businessId/coupons/:id` (`#deleteCoupon`). Server hard-deletes. | Removed locally, toast | Toast |
| Cancel | not saving | Closes the dialog | — | — |

Payload building:
- `code` is trimmed and upper-cased.
- `description` is trimmed; empty → omitted.
- `discountValue` is omitted for `free_delivery`.
- `maxDiscount` is sent only for `percent`.
- Numeric fields go through `parseFloat`; anything else is omitted.
- Empty dates are omitted.

## UI states
- **Loading:** blocking load. The save button shows a spinner and the dialog buttons are disabled while saving. The delete button spins while deleting.
- **Empty:** "No coupons yet — Create a promo code to offer discounts at online checkout", with an action when `canEdit`.
- **Error / forbidden:** a load failure (including 403 for STAFF/VIEWER/ACCOUNTANT) is **indistinguishable from empty**.
- **Read-only role:** the table has no actions column (and the layout banner shows).
- **Offline:** see [offline.md](../../../../../global/offline.md).

## Realtime
None. The list is not refreshed after a mutation; local state is updated from each response.

## Validation rules
| Rule | Client | Server (`CreateCouponDto` / service) |
|---|---|---|
| Code | required (after trim) | `^[A-Za-z0-9_-]+$`, ≤40 chars. Must be unique per business (400 "A coupon with this code already exists"). |
| Description | input max length 160 | ≤160 |
| Discount value | > 0 unless `free_delivery`. Percent ≤ 100. | `@Min(0)`. Flat/percent must be > 0. Percent ≤ 100 (also checked against the existing type on PATCH). |
| maxDiscount, minOrderValue | number ≥ 0 (input `min`) | ≥ 0 |
| perCustomerLimit, totalRedemptionLimit | input `min=1` | integer ≥ 1 (`parseFloat` can send 1.5, which gets a 400) |
| validFrom ≤ validUntil | not checked | 400 "validFrom must be before validUntil" |
| Date meaning | — | Business-timezone calendar days: `validFrom` = the day's first instant, `validUntil` = its last |

Redemption-time rules are enforced only server-side, and the UI does not need to repeat them: full re-validation under the coupon row lock, per-customer limits by customer id or (for guests) an HMAC phone key, first-order-only, one coupon per order, release on cancel. See `docs/api-audit/FIX-LOG.md` "Loyalty / coupons".

## Navigation
- **Reached from:** sidebar "Coupons", bottom-nav "Catalog → Coupons".
- **Links / goes to:** none.

## Known issues and rebuild notes
- **Fields can't be cleared on edit:** an emptied optional field (description, maxDiscount, minOrderValue, limits, dates) becomes `undefined`, which drops it from the JSON. So the PATCH **keeps the old value**: you cannot remove an expiry or a cap once set. Send explicit `null`s. The backend likely already accepts them (`@IsOptional` lets `null` through and `coupon.service.ts:98-125` writes every non-`undefined` field); confirm the date path through `resolveWindow`.
- **Error messages hidden:** `userFriendlyError` maps any 400 to the generic "The request was invalid…", which hides the duplicate-code, date-order and >100 % messages. Surface the server message for 400s ([errors.md](../../../../../global/errors.md)).
- **Date round-trip:** edit prefill slices the UTC ISO string. For businesses west of UTC, `validUntil` (end of day local) serialises as the next UTC date, so reopening and saving pushes the expiry a day later each time. East of UTC (e.g. India) the same happens to `validFrom` (start of day local is the previous UTC date), pulling the start a day earlier per save. Format dates in the outlet timezone ([formatting.md](../../../../../global/formatting.md)).
- **Role gating:** gate the page on manager+ (matching the backend) instead of `canModify`, and show a forbidden state rather than "No coupons yet".
- **Formatting:** amounts are shown without currency formatting.
- **Delete:** a hard delete removes the coupon record. Consider deactivate-only once redemptions exist (audit trail).
- **Feature gate:** the nav uses `orders`, but neither the backend nor `ROUTE_FEATURE_MAP` gates this page. Decide on one real slug and enforce it in both places. The registry has `orders` and `delivery` but no online-ordering slug.

## Must fix in the rebuild

| ID | Priority | Problem today | Required behaviour | Source |
|---|---|---|---|---|
| `COUPONS-MF-01` | P1 | Emptied optional fields are dropped from the PATCH, so an expiry, cap, minimum or limit can never be removed. | Send explicit `null` to clear; confirm the backend clears dates. | `coupons/+page.svelte:98`; `coupon.service.ts:98-125` |
| `COUPONS-MF-02` | P1 | Edit prefill slices the UTC ISO date, shifting `validUntil` (west of UTC) or `validFrom` (east of UTC) by a day on every save. | Show and send calendar dates in the business timezone. | `coupons/+page.svelte:90-91,186` |
| `COUPONS-MF-03` | P1 | `userFriendlyError` turns every 400 into "The request was invalid", hiding duplicate code, date order and >100 % messages. | Show the server message for 400s. | `coupons/+page.svelte:153,167` |
| `COUPONS-MF-04` | P1 | Page gated by `canModify`; STAFF see create/edit/delete but every call (including the list) 403s; a 403 shows "No coupons yet". | Gate on MANAGER+ like the backend; forbidden state for others. | `coupons/+page.svelte:33`; `coupon.controller.ts:17-30` |
| `COUPONS-MF-05` | P1 | Load failure is indistinguishable from empty (`error` never rendered). | Error state with retry. | `coupons/+page.ts` |
| `COUPONS-MF-06` | P1 | The nav gates on feature `orders`; neither the backend nor `ROUTE_FEATURE_MAP` gates the page. | One real slug enforced in nav, route map and backend. | Known issues "Feature gate" |
| `COUPONS-MF-07` | P2 | `parseFloat` lets `1.5` through for integer limits (server 400). | Integer inputs for limits. | Validation rules |
| `COUPONS-MF-08` | P2 | `validFrom ≤ validUntil` not checked client-side. | Check before submit. | Validation rules |
| `COUPONS-MF-09` | P2 | Amounts shown without currency formatting. | Business currency formatter. | Known issues "Formatting" |
| `COUPONS-MF-10` | P2 | Hard delete loses the audit trail once redemptions exist. | Prefer deactivate when `redemptionCount > 0`. | Known issues "Delete" |

## Should add

None at launch scope beyond the fixes above. Redemption-time rules stay server-side.
