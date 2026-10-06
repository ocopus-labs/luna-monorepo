# Commission

- **Route:** `/[business]/[slug]/team/commissions` · **File:** `frontend/src/routes/(protected)/[business]/[slug]/team/commissions/+page.svelte` (+ `+page.ts`)
- **Area:** Team / payroll (service verticals)

## Purpose
Monthly commission report: what each active member earned from checked-out appointment services, with per-member line statements. Owners also set each member's default commission rate here.

## Access
- **Who:** staff session. Backend `PAYROLL_ROLES` for reads: super admin, franchise owner, restaurant owner, manager, accountant. `RATE_ROLES` for `PUT …/rate`: super admin, franchise owner, restaurant owner.
- **Feature gate:** `appointments` (layout map `/team/commissions` → `appointments`, checked after `/team` → `team`). Backend `@RequireBusinessFeature('appointments')`. The sidebar link has `requiredFeature: 'appointments'`.
- **UI check:** `canSetRates` = `owner`/`restaurant_owner`/`franchise_owner`/`super_admin`, which matches `RATE_ROLES`. There is no client check for read access: STAFF/VIEWER get the load-error fallback (an empty report).
- See [global/](../../../../../../global/) for shell, gating and error handling.

## Inputs
- **Route params:** `business`, `slug`.
- **Query params:** `month` = `YYYY-MM`. Defaults to the outlet's current month in the outlet timezone.
- **Parent layout data used:** `businessId`, `userRole`, `business.timezone` (falls back to `settings.timezone`, then `UTC`), `business.settings.currency` (default `INR`).

## Data loaded
| When | Call | Purpose | Notes |
|---|---|---|---|
| load | `GET /business/:id/commissions?from&to` (`commission.ts#getCommissionReport`) | `{from, to, staff[], total}`. Each staff row has `businessUserId, name, commissionType, commissionValue, total, basis, lineCount`. | `from`/`to` are UTC instants of zoned midnight on the 1st of this month and the next (half-open). Money is per-currency maps. `depends('app:commissions')`. |
| on "Lines" | `GET /business/:id/commissions/staff/:businessUserId?from&to` (`#getCommissionStatement`) | Line items `{itemName, orderNumber, basisAmount, rateType, rateValue, amount, currency, source, earnedAt}` and `total` | Client-side |

## Client state
- `statementFor`, `statement`, `statementOpen`, `loadingStatement`.
- Rate dialog: `rateFor`, `rateType` (`''` | `percentage` | `flat`), `rateValue` (string), `savingRate`.
- Derived: `earners` (staff with `lineCount > 0`), `monthLabel`, and the per-member effective rate = `total/basis` shown only when the member has exactly one currency.
- Persistence: month is in the URL.

## User actions
| Action | Preconditions | Call | On success | On failure |
|---|---|---|---|---|
| Previous / next month | | `goto('?month=YYYY-MM')` | reload | |
| View lines | member `lineCount > 0` | statement GET | dialog shows lines and total | toast, dialog closes |
| Set rate | `canSetRates` | `PUT /business/:id/commissions/staff/:businessUserId/rate` with `{commissionType: null}` (remove) or `{commissionType, commissionValue: Number}` | toast "Commission already earned is unchanged", `invalidate('app:commissions')` | toast |

`setStaffCommissionRate` clears the client cache for `/business/:id/commissions` and `/business/:id/team`.

## UI states
- **Empty:** `staff.length === 0` gives "Nobody on the team yet". The headline shows the total for the month and "N of M people earned".
- **Error:** load failure gives the same empty report. The error is not shown.
- **Statement loading:** spinner inside the dialog.
- **Rate dialog:** value field hidden when "Not on commission". Save is disabled while saving, or when a type is chosen with an empty value.

## Realtime
None. Reload via `invalidate` after a rate change (cache cleared first).

## Validation rules
- Client: value `min=0`, `max=100` for percentage, `step=0.01`. Save is blocked if type is set and value is empty.
- Server: `commissionType ∈ {percentage, flat, null}`. When the type is non-null, `commissionValue` must be a number with ≤ 2 decimals and ≥ 0. Percentage must be ≤ 100 (400). `to` must be after `from`.
- Semantics to keep: `null` type removes the rate, which differs from value `0` (on commission, earning nothing). A rate applies to future work only. Each line keeps the rate it was computed with, and `source: 'service'` marks a per-service override.

## Navigation
- **Reached from:** sidebar Team → Commission (only when `appointments` is enabled).
- **Links / goes to:** none (order numbers are shown as text, not links).

## Known issues and rebuild notes
- Read access is not checked on the client. STAFF/VIEWER land on a silent empty report. Gate on `PAYROLL_ROLES` and show a forbidden state.
- Money is `MoneyByCurrency`. Never sum across currencies. The effective rate only makes sense for a single currency.
- Month bounds are composed in the outlet zone (DST-safe offset measurement). Keep the server-side half-open `[from, to)` contract.
- Order numbers in statements could link to `/orders/:orderId` (`orderId` is on the line).
- Server error messages (e.g. ">100%") are replaced by generic status text in `userFriendlyError`. See [global/](../../../../../../global/).
- **Backend (open, queued):** SCH-08, commission is never reversed when the order is cancelled, refunded or an item voided, and the report has no order-status filter. SCH-09, removing a member cascade-deletes their unpaid commission rows. SCH-12, a flat rate has no upper bound; a huge value overflows `DECIMAL(10,2)` and 500s the checkout. SCH-06, a MANAGER can set per-service commission (even 500%) via `PATCH /menu/items/:id`, bypassing `RATE_ROLES`.

## Must fix in the rebuild

| ID | Priority | Problem today | Required behaviour | Source |
|---|---|---|---|---|
| `TEAM-COMMISSIONS-MF-01` | P1 | No read gate: STAFF/VIEWER get a silent empty report (403 swallowed). | Gate page and nav on `PAYROLL_ROLES` (incl. accountant); forbidden state otherwise. | `commission.controller.ts:50` |
| `TEAM-COMMISSIONS-MF-02` | P1 | Load errors look like "nobody earned anything". | Distinct error state with retry. | `+page.ts` |
| `TEAM-COMMISSIONS-MF-03` | P1 | Payroll totals include commission on cancelled/refunded orders (SCH-08) with no indication. | Until the backend reverses commission, flag lines whose order is cancelled/refunded; after the fix, show reversal lines. | SCH-08 |
| `TEAM-COMMISSIONS-MF-04` | P2 | Validation messages (percentage > 100, ≤ 2 decimals) are replaced by generic text. | Show the server message per field. | `userFriendlyError` |
| `TEAM-COMMISSIONS-MF-05` | P2 | No sane upper bound on flat rates client-side. | Cap flat rates (and warn when above typical service prices) until SCH-12 lands. | SCH-12 |

## Should add

| ID | Priority | Capability | Backend support | Source |
|---|---|---|---|---|
| `TEAM-COMMISSIONS-SA-01` | P2 | Link statement order numbers to the order page. | existing (`orderId` on each line) | `commission.service.ts` |
| `TEAM-COMMISSIONS-SA-02` | P2 | Payroll export (CSV) of the month's report. | needs backend work | — |
