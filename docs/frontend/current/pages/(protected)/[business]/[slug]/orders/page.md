# Orders: overview

- **Route:** `/[business]/[slug]/orders` · **File:** `frontend/src/routes/(protected)/[business]/[slug]/orders/+page.svelte` (+ `+page.ts`; shared `orders/+layout.svelte`)
- **Area:** Tenant app / Orders

## Purpose
Today's order summary: headline counts and revenue, a short live queue, and a prompt for orders awaiting approval. Each block links to the matching status tab.

## Access
- **Who:** any member of the business (staff session). Both backend reads (`GET …/orders/stats`, `GET …/orders/active`) have no `@BusinessRoles` and no `@RequireBusinessFeature`, so every role including VIEWER/ACCOUNTANT can read them. The UI does no role check of its own.
- **Redirects and guards:** handled by the `[slug]` layout (business context, invalid type → `/`, context failure → `/dashboard?error=business-unavailable`). `/orders` isn't in `ROUTE_FEATURE_MAP`, so no feature gate applies. See [business-context.md](../../../../../global/business-context.md) and [permissions-and-features.md](../../../../../global/permissions-and-features.md).

### Orders section layout (`orders/+layout.svelte`)
All five orders routes share this layout. It contributes one thing: a **section nav** (label "Order views") with five links.

| Item | Href | Active match |
|---|---|---|
| Overview | `/{businessType}/{slug}/orders` | exact only |
| Pending | `…/orders/pending` | prefix |
| Approval | `…/orders/pending-approval` | prefix |
| Completed | `…/orders/completed` | prefix |
| History | `…/orders/history` | prefix |

The nav is **hidden on `/orders/[orderId]`**, detected by the presence of the `orderId` param. The layout loads no data and has no state.

## Inputs
- **Route params:** `business` (business type), `slug`.
- **Query params:** none.
- **Parent layout data used:** `businessId`, `businessType`, `business.slug`, `business.settings.currency` (falls back to `USD`).

## Data loaded
| When | Call | Purpose | Notes |
|---|---|---|---|
| load (universal) | `GET /business/:businessId/orders/stats` (`lib/api/order.ts#getOrderStats`, no `date`) | `stats {totalOrders, completedOrders, cancelledOrders, totalRevenue, averageOrderValue, activeOrders}` for today | Backend `@HttpCacheTTL(15)`. Uses SvelteKit `fetch`, so the 30 s client GET cache is bypassed ([api-client.md](../../../../../global/api-client.md)). |
| load (universal) | `GET /business/:businessId/orders/active` (`#getActiveOrders`) | Open orders with status `active`, `preparing`, `ready`, `serving` or `pending_approval` | Runs alongside stats with `Promise.allSettled`, so each can fail on its own. A failure gives `stats: null` / `activeOrders: []`, plus `statsError` "Could not load order statistics." / `activeError` "Could not load the live order queue." |

## Client state
No local mutable state. Derived values:
- `awaitingApproval`: active orders with `status === 'pending_approval'`.
- `kitchenQueue`: active orders minus `pending_approval`. This is the "In the kitchen" count. It deliberately ignores `stats.activeOrders`, which counts status `active` only, so the number matches what the Pending tab lists.
- `recentActive`: `kitchenQueue` sorted by `createdAt` newest first, capped at 6.
- Status label: snake_case → Title Case. Relative time: `just now` / `Nm ago` / `Nh ago` / `Nd ago`, computed at render and not ticking.
- Money is formatted in the business currency ([formatting.md](../../../../../global/formatting.md)).
- No persistence.

## User actions
| Action | Preconditions | Call | On success | On failure |
|---|---|---|---|---|
| Open the KPI "In the kitchen" or "Completed" | stats loaded | — | Go to `…/orders/pending` or `…/orders/completed` | — |
| "Review now" | ≥ 1 pending-approval order | — | Go to `…/orders/pending-approval` | — |
| "View all" (live queue) | — | — | Go to `…/orders/pending` | — |
| Open a queue row | — | — | Go to `…/orders/:orderId` | — |
| "Today" rows: Total, Completed, In the kitchen, Awaiting approval, Cancelled | stats loaded | — | Go to `…/history`, `…/completed`, `…/pending`, `…/pending-approval`, `…/history?status=cancelled` | — |

## UI states
- **Both calls failed:** a destructive alert "Couldn't load orders" with both messages and "Try reloading the page".
- **Stats failed only:** a "Statistics unavailable" alert in place of the KPIs, and "Statistics unavailable." in the Today card. The queue still renders.
- **Queue failed only:** the `activeError` text inside the live queue card. The KPIs still render, but "In the kitchen" and "Awaiting approval" show 0 because they come from the empty active list.
- **Empty queue:** empty state "Nothing in the queue".
- **Approval prompt:** shown only when `awaitingApproval.length > 0`, with singular/plural text.
- **Loading:** none of its own. The page renders after load resolves.
- **Read-only roles:** same view; the layout shows a read-only banner.
- **Offline:** see [offline.md](../../../../../global/offline.md). The page doesn't handle it.

## Realtime
None. The page doesn't subscribe to socket events and doesn't poll. Data is fixed until the user navigates or reloads. The app shell joins the `business:<id>` socket room ([realtime.md](../../../../../global/realtime.md)), but this page ignores `order:*` events.

## Validation rules
None (read-only).

## Navigation
- **Reached from:** sidebar "Orders" (`lib/constants/sidebar-data.ts`; not feature-gated) and the "Overview" item in the orders section nav.
- **Links / goes to:** `orders/pending`, `orders/pending-approval`, `orders/completed`, `orders/history`, `orders/history?status=cancelled`, `orders/:orderId`.

## Design references
Visual references (inspiration, not spec): [R01](../../../../../../design-refs/R01-shell-sidebar-transactions-table.png).
- **Page header (R01):** title and subtitle; no period picker (the overview is today in the business timezone) and no Export (that lives on History). The one primary action is "New order" → `pos/new-order`, for roles that can create orders.
- **KPI cards (R01):** total, in the kitchen, awaiting approval, completed and net revenue (MANAGER+ and ACCOUNTANT only, ORD-FR-05), from `GET …/orders/stats` and the `GET …/orders/active` response; each tile shows unknown on its own failure. A "vs yesterday" delta comes from a second server read (`ORDERS-SA-03`), never from page sums.
- **Live queue (R01 table, compact):** order number, table or order type, status badge from the order status map in `@ocopus/domain`, total in ₹ (`en-IN`) and relative time; a row opens the order; at most 6 rows with "View all" → Pending.
- **Approval prompt:** the count is the number of `pending_approval` orders the server returned, not a tally of a paged list.

## Known issues and rebuild notes
- **Not live.** On a page labelled "Live queue", the rebuild should subscribe to `order:created`, `order:updated` and `order:completed`, or poll with an uncached client. See the README's "Rebuild requirements" (pollers) and §4 of [09-frontend-contract.md](../../../../../../../api-audit/09-frontend-contract.md).
- `stats` is server-cached for 15 s (`@HttpCacheTTL(15)`), and that cache is never invalidated (§4). Right after a completion, "Completed" and "Revenue" can lag the queue.
- "Revenue" is labelled "before refunds", but on `fix/pre-launch-audit` `orders/stats` revenue is **net**: completed orders that are `paid`/`partially_refunded`/`refunded`, minus completed refunds (`sumNetRevenue`, `order.service.ts:2808`; `lib/payments/revenue.util.ts`). The label is wrong. Note that only completed orders count, so open paid orders are excluded.
- `…/history?status=cancelled` filters correctly on the server, but the History page's status dropdown still shows "All Status" (see the history doc).
- If the active-orders call fails while stats succeed, "In the kitchen" shows 0 rather than "unknown". Show unknown in the rebuild.
- The base path mixes `data.businessType` with `business.slug`. The equivalent route params are `business`/`slug`. Use one source.

## Must fix in the rebuild

| ID | Priority | Problem today | Required behaviour | Source |
|---|---|---|---|---|
| `ORDERS-MF-01` | P1 | "Live queue" is not live: no socket subscription, no polling. | Subscribe to `order:created/updated/completed` or poll through an uncached client. | README Rebuild requirements (pollers); 09-frontend-contract §4 |
| `ORDERS-MF-02` | P1 | "Revenue" is labelled "before refunds" but the server now returns net of refunds (completed orders only). | Label it "net revenue, completed orders"; never recompute client-side. | `order.service.ts:2808`; FIX-LOG Payments |
| `ORDERS-MF-03` | P1 | Stats are server-cached 15 s and never invalidated; counts lag the queue after a completion. | Fresh stats after mutations/realtime events (backend cache bust or no cache). | `@HttpCacheTTL(15)`; §4 |
| `ORDERS-MF-04` | P1 | Active-orders failure shows "In the kitchen: 0" instead of unknown. | Unknown/error per tile. | Known issues |
| `ORDERS-MF-05` | P2 | `?status=cancelled` link lands on History with the dropdown showing "All Status". | URL-driven filters (see `ORDERS-HISTORY-MF-03`). | Known issues |
| `ORDERS-MF-06` | P2 | Base path mixes `data.businessType` with `business.slug`. | One source (route params). | Known issues |

## Should add

| ID | Priority | Capability | Backend support | Source |
|---|---|---|---|---|
| `ORDERS-SA-01` | P2 | Jump to an order by number. | existing `GET …/orders/by-number/:orderNumber`; `order.ts#getOrderByNumber` has no caller | coverage |
| `ORDERS-SA-02` | P2 | Handle `BUSINESS_SUSPENDED` / `RATE_LIMITED` as page states. | existing guard codes | README Rebuild requirements |
| `ORDERS-SA-03` | P2 | Change against yesterday on the count and revenue cards. | Existing (`GET …/orders/stats?date=<yesterday>` alongside today's read; revenue stays MANAGER+/ACCOUNTANT) | design-refs R01 |
