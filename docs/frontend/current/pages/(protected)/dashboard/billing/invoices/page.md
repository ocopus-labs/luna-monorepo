# Billing: invoices

- **Route:** `/dashboard/billing/invoices` · **File:** `frontend/src/routes/(protected)/dashboard/billing/invoices/+page.svelte` (no own load; uses the billing layout)
- **Area:** `(protected)/dashboard` › billing

## Purpose
Points the user to the payment provider's (Dodo) portal for invoices, receipts, cards and billing address, and summarises what the app knows about the subscription. Invoices are never listed in-app.

## Access
- **Who:** any signed-in user.
- **Redirects and guards:** inherited (login redirect).

## Inputs
- **Route params:** none.
- **Query params:** none.
- **Parent layout data used:** `subscription` (`plan`, `status`, `hasBillingAccount`, `currentPeriodEnd`, `cancelAtPeriodEnd`). See [billing](../page.md).

## Data loaded
| When | Call | Purpose | Notes |
|---|---|---|---|
| parent | `GET /subscription/me` | Subscription summary | No page-level fetch |

## Client state
- `openingPortal`: guards against double clicks.
- `hasBillingAccount`: true only once the account has transacted with Dodo.
- `statusBadge`: the same mapping as on [billing](../page.md).

## User actions
| Action | Preconditions | Call | On success | On failure |
|---|---|---|---|---|
| Open payment portal | `hasBillingAccount` | `POST /subscription/portal` | `window.open(url, '_blank')`. If `url` is empty, shows a toast saying the portal returned no link. | Toast with the error |
| See plans | No billing account | — | Goes to `/dashboard/billing` | — |
| Portal (layout header) | `hasBillingAccount` | as above | as above | Toast |

## UI states
- **Past due:** a "Payment failed" alert.
- **Has billing account:** explains that the portal handles invoices, receipts, payment methods and the billing address, with an Open action.
- **No billing account:** an empty state explaining that free-plan accounts have no invoices.
- **Billing details:** plan name, price, status, and the renewal or cancel date (`en-IN` format).

## Realtime
None.

## Validation rules
None.

## Navigation
- **Reached from:** the billing section tabs.
- **Links / goes to:** the Dodo portal (new tab) and `/dashboard/billing`.

## Known issues and rebuild notes
- The portal is opened with `window.open` *after* an await, so popup blockers can swallow it. Open a blank window synchronously and set its location, or navigate the current tab.
- There's no in-app invoice history. That's a product decision (provider-held). Keep it unless the backend adds an invoice list.

## Must fix in the rebuild

| ID | Priority | Problem today | Required behaviour | Source |
|---|---|---|---|---|
| `DASHBOARD-BILLING-INVOICES-MF-01` | P2 | The portal URL is opened with `window.open` after an await. | Open a window synchronously, or navigate the current tab. | Known issues |
| `DASHBOARD-BILLING-INVOICES-MF-02` | P2 | Same incomplete status-badge mapping as billing. | Shared status enum. | [billing](../page.md) |

## Should add

| ID | Priority | Capability | Backend support | Source |
|---|---|---|---|---|
| `DASHBOARD-BILLING-INVOICES-SA-01` | P2 | Show the scheduled-cancel date and link to the cancel/plan actions on billing. | existing (`cancelAtPeriodEnd`, `currentPeriodEnd`) | [billing](../page.md) |
