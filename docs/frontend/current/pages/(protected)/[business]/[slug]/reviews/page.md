# Reviews

- **Route:** `/[business]/[slug]/reviews` · **File:** `frontend/src/routes/(protected)/[business]/[slug]/reviews/+page.svelte` (+ `+page.ts`)
- **Area:** `(protected)/[business]/[slug]` / Customers → Reviews

## Purpose
Moderate end-customer ratings and comments on catalog items, submitted from the online storefront after an order. The page shows the average rating and lets moderators delete reviews.

## Access
- **Who:** signed-in member. Backend: `GET /business/:businessId/reviews` and `DELETE /business/:businessId/reviews/:id` are `@BusinessRoles(SUPER_ADMIN, FRANCHISE_OWNER, RESTAURANT_OWNER, MANAGER)`. No feature gate.
- **UI:**
  - The sidebar and bottom nav show it to `owner`/`restaurant_owner`/`manager` with feature `orders`.
  - On the page, `canEdit = canModify(userRole)` (false for `viewer`/`accountant`) hides delete.
  - STAFF passes `canModify` but the backend 403s both the list and delete calls.
- **Redirects and guards:** parent layout only. Not in `ROUTE_FEATURE_MAP` ([permissions-and-features.md](../../../../../global/permissions-and-features.md)).

## Inputs
- **Route params:** `business`, `slug`.
- **Query params:** none.
- **Parent layout data used:** `businessId`, `userRole`.

## Data loaded
| When | Call | Purpose | Notes |
|---|---|---|---|
| load | `GET /business/:businessId/reviews?take=100` (`reviews.ts#adminListReviews`) | `{total, reviews[{id, menuItemId, menuItemName, rating, comment, createdAt, authorName}]}` | Server clamps `take` to 1–100 (default 50) and `skip` ≥ 0. Only the first 100 load; `total` is returned but unused. SvelteKit `fetch`. Failure → `[]` plus an `error` that is never rendered. |

Verified in `routes.json`. `authorName` is a server-side display form of the `EndCustomer` name (`displayName()`).

## Client state
- `reviews: AdminReview[]` (seeded from load, updated locally on delete). `deletingId`.
- Derived: `avgRating` = the mean of loaded ratings to one decimal, with the review count.
- Dates are formatted `en-IN` as "D Mon YYYY" ([formatting.md](../../../../../global/formatting.md)).
- Persistence: none.

## User actions
| Action | Preconditions | Call | On success | On failure |
|---|---|---|---|---|
| Delete review | `canEdit`, then `confirm('Delete this review for "<item>"?')` | `DELETE /business/:businessId/reviews/:id` (`reviews.ts#adminDeleteReview`) | Removed locally (the average recalculates), toast "Review deleted" | Toast `userFriendlyError(e, 'Failed to delete review')` |

There is no reply, hide, filter, sort, search or pagination.

## UI states
- **Loading:** blocking load. The delete button spins while its request runs.
- **Empty:** "No reviews yet — Customer reviews for your menu items will appear here once orders are completed and rated."
- **Error / forbidden:** shown as the empty state (not distinguishable).
- **Data rows:** each row shows the item, star rating plus number, the comment (or a "Rating only" marker), the customer and the date.
- **Read-only role:** no actions column.
- **Offline:** [offline.md](../../../../../global/offline.md).

## Realtime
None.

## Validation rules
None client-side. Reviews are created on the storefront (`POST /order-online/:slug/reviews`, customer session, throttled). Moderation here is delete-only.

## Navigation
- **Reached from:** sidebar "Reviews", bottom-nav "Reviews".
- **Links / goes to:** none. Item names are not linked to the catalog item.

## Known issues and rebuild notes
- **Truncated data:** only the newest 100 reviews are loaded, and the "Average rating" covers just those. The rebuild needs server-side pagination using `skip`/`take`/`total`, and the overall average (and per-item averages) should come from the server.
- **Role gating:** gate the page on manager+ (matching the backend) instead of `canModify`, and show a forbidden state instead of "No reviews yet". Surface load errors.
- **Labels:** "menu items" wording is restaurant-specific. Use catalog labels per vertical ([business-context.md](../../../../../global/business-context.md)).
- **Feature gate:** the nav requires `orders`, but nothing enforces it. Align the nav, route map and backend on one slug.
- **Moderation gaps:** a hard delete is the only option. Consider hide/flag with an audit trail.
- **Unused API:** `reviews.ts#getItemReviews` (`GET /order-online/:slug/items/:menuItemId/reviews`, public, throttled) has no caller; it returns the item's reviews plus `{avgRating, count}` (`review.service.ts:97-138`). `reviews.ts#submitReview` is called only by the customer-side `customer-auth/OrderHistoryList.svelte` (out of scope here).

## Must fix in the rebuild

| ID | Priority | Problem today | Required behaviour | Source |
|---|---|---|---|---|
| `REVIEWS-MF-01` | P1 | Only the newest 100 load (`total` unused) and the average covers just those. | Server pagination (`skip`/`take`/`total`); averages from the server. | `reviews/+page.ts:9` |
| `REVIEWS-MF-02` | P1 | Page gated by `canModify`; STAFF see delete but the list and delete 403; a 403 or load failure shows "No reviews yet". | Gate on MANAGER+; forbidden and error states. | `reviews/+page.svelte:20`; `review.controller.ts:88,101` |
| `REVIEWS-MF-03` | P1 | The nav requires feature `orders`, but nothing enforces it. | One slug enforced in nav, route map and backend. | Known issues "Feature gate" |
| `REVIEWS-MF-04` | P2 | "Menu items" wording and `en-IN` date format are hard-coded. | Vertical labels; business locale/timezone. | `reviews/+page.svelte:30` |
| `REVIEWS-MF-05` | P2 | Delete errors go through `userFriendlyError`, hiding the server message. | Show the server message. | User actions |

## Should add

| ID | Priority | Capability | Backend support | Source |
|---|---|---|---|---|
| `REVIEWS-SA-01` | P2 | Per-item rating summary (average, count) and filter by item. | Partly existing: per-item aggregate via the public `GET /order-online/:slug/items/:menuItemId/reviews`; an admin aggregate needs backend work | `review.service.ts:97-156` |
| `REVIEWS-SA-02` | P2 | Hide / flag instead of hard delete, with an audit trail. | Needs backend work | Known issues "Moderation gaps" |
