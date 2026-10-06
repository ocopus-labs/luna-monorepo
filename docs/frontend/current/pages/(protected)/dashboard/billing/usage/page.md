# Billing: usage

- **Route:** `/dashboard/billing/usage` · **File:** `frontend/src/routes/(protected)/dashboard/billing/usage/+page.svelte` (no own load)
- **Area:** `(protected)/dashboard` › billing

## Purpose
Shows plan-limit meters for outlets, monthly orders and team members, and warns when the order limit is close.

## Access
- **Who:** any signed-in user. Usage is account-wide, across every business the user owns.
- **Redirects and guards:** inherited.

## Inputs
- **Route params:** none.
- **Query params:** none.
- **Parent layout data used:** `usage` and `subscription` from the [billing layout](../page.md).

## Data loaded
| When | Call | Purpose | Notes |
|---|---|---|---|
| billing layout (server) | `GET /subscription/usage` | `UsageStats` | Fields: `ordersThisMonth`, `orderLimit`, `locationsCount`, `locationLimit`, `teamMembersCount`, `teamMemberLimit`, `periodStart`, `periodEnd`. On failure → `null`. |

## Client state
- `meters`: three entries.
  - outlets: `locationsCount` / `locationLimit`
  - orders: `ordersThisMonth` / `orderLimit`
  - team: `teamMembersCount` / `teamMemberLimit`
- Limit semantics: `-1` means unlimited (no bar). A limit of `> 0` is metered. `0` is not metered.
- `percentOf` = `min(100, round(used/limit·100))`.
- `orderPercentage` drives the alerts.
- `calendarPeriod` is the formatted `periodStart – periodEnd`. Orders are counted per **calendar month**, not per billing period.

## User actions
| Action | Preconditions | Call | On success | On failure |
|---|---|---|---|---|
| See plans | An alert is shown | — | Goes to `/dashboard/billing` | — |

## UI states
- **Usage null:** an error alert that deliberately shows no zeros ("refresh to try again").
- **Orders ≥ 95%:** a destructive alert saying new orders are blocked once the limit is reached, until the month rolls over.
- **Orders ≥ 80%:** a warning alert.
- **Meters:** used/limit for each, showing "Unlimited" for `-1`.

## Realtime
None. The data is loaded once per billing-section visit and shared across tabs. Switching tabs does not refresh it.

## Validation rules
None.

## Navigation
- **Reached from:** billing tabs.
- **Links / goes to:** `/dashboard/billing`.

## Known issues and rebuild notes
- Because the layout loads usage once, it's stale after the user creates orders in another tab. Refetch when the tab opens.
- The order-limit enforcement message must match the backend's behaviour when the limit is hit. Surface the server's 403 message on POS (see [errors.md](../../../../../global/errors.md)).

## Must fix in the rebuild

| ID | Priority | Problem today | Required behaviour | Source |
|---|---|---|---|---|
| `DASHBOARD-BILLING-USAGE-MF-01` | P1 | Usage is loaded once by the billing layout and is stale after orders are created elsewhere. | Re-fetch when the tab opens; no shared GET cache. | `billing/+layout.server.ts` |
| `DASHBOARD-BILLING-USAGE-MF-02` | P2 | A null usage shows *refresh to try again* with no retry action. | Inline retry. | UI states |
| `DASHBOARD-BILLING-USAGE-MF-03` | P2 | A limit of `0` is treated as unmetered. | Confirm `0` semantics against `usage-tracking.service.ts` and share them in the contract package. | Client state |

## Should add

| ID | Priority | Capability | Backend support | Source |
|---|---|---|---|---|
| `DASHBOARD-BILLING-USAGE-SA-01` | P1 | Alert CTAs start the plan-change flow (DASHBOARD-BILLING-SA-01) instead of only linking to billing. | existing | `/subscription/change-plan` |
