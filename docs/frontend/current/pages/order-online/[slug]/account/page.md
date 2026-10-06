# Customer account

- **Route:** `/order-online/:slug/account` · **File:** `frontend/src/routes/order-online/[slug]/account/+page.svelte` + `+layout.server.ts`
- **Area:** order-online / end-customer account

## Purpose
A signed-in end customer manages their profile, saved addresses, loyalty balances, order history (including reorder and reviews) and active sessions, and can sign out.

## Access
- **Who:** an end-customer session (the customer Better Auth instance, not staff). The backend `/customer-auth/me*` routes are `@AllowAnonymous` + `CustomerAuthGuard` (CUS-01, fixed in C4).
- **Redirects and guards:** `+layout.server.ts` calls `GET {API origin}/api/customer-auth/get-session`, forwarding the request cookies. Without a `user`, it returns a **302 to `/order-online/:slug/checkout`**. That page then bounces to the storefront if the cart is empty.

## Inputs
- **Route params:** `slug`. It scopes the "this restaurant" order filter and the back link.

## Data loaded
| When | Call | Purpose | Notes |
|---|---|---|---|
| server layout | `GET /api/customer-auth/get-session` | Auth gate | Only sees the cookie if `customer.session_token` is sent to the frontend origin |
| mount | `GET /customer-auth/me` (`lib/api/customer-me.ts#getProfile`) | `{id, email, name, image, phoneNumber, phoneNumberVerified, createdAt}` | The phone is masked for display (all but the last 4 digits) |
| mount | `GET /customer-auth/me/loyalty` (`#getLoyalty`) | `loyalty[{customerId, restaurantId, restaurantName, restaurantSlug, points, tier}]`, one row per linked business | `LoyaltyCard` |
| mount | `GET /customer-auth/me/sessions` (`#getSessions`) | `sessions[{id, createdAt, updatedAt, expiresAt, ipAddress, userAgent, current}]` | `SessionList`. The device and browser are parsed from the UA. |
| mount, tab change | `GET /customer-auth/me/orders?slug=&cursor=&limit=10` (`#getOrders`) | `{orders[{id, orderNumber, status, paymentStatus, orderChannel, items, pricing, createdAt, restaurant{slug, name}}], nextCursor}` | `OrderHistoryList`. Tabs are "this restaurant" (`slug`) and "all". Cursor-paginated with "Load more". |
| mount | `GET /customer-auth/me/addresses` (`#listAddresses`) | Address book | `AddressBook` |
| review dialog | `GET /order-online/:slug/me/reviews` (`lib/api/reviews.ts#getMyReviews`) | Seeds existing ratings so a re-review edits them | `ReviewOrderDialog` |

Every client GET goes through the shared client's **30s cache**.

## Client state
- `profile`, `loyalty`, `sessions`, each with its own loading and error flags. `<Shimmer>` placeholders mirror the layout while loading.
- `OrderHistoryList`: `activeTab`, `orders`, `nextCursor`, the per-order `reordering` flag, and the review dialog (`reviewOrderId`, `reviewSlug`, `reviewItems`, de-duplicated by `menuItemId`).
- `AddressBook`: `addresses`, `formOpen`, `editingId`, `form: AddressInput{label (Home/Work/Other), line1, line2, landmark, city, state, pincode, contactPhone, isDefault}`, `saving`, `busyId`.
- Persistence: reorder writes `localStorage['online-cart:${result.slug}']`.

## User actions
| Action | Preconditions | Call | On success | On failure |
|---|---|---|---|---|
| Sign out | — | `POST /api/customer-auth/sign-out` (`customerSignOut`) | `goto('/order-online/:slug')` | Navigates regardless |
| Add address | line1, city and pincode non-empty | `POST /customer-auth/me/addresses` (`lib/api/customer-me.ts#createAddress`, called from `components/customer-auth/AddressBook.svelte:121`; 20/min) | Toast, reload the list | Toast with the message |
| Edit address | same | `PATCH /customer-auth/me/addresses/:id` (`#updateAddress`, `AddressBook.svelte:118`; 30/min) | Toast, reload | Toast |
| Delete address | `confirm()` | `DELETE /customer-auth/me/addresses/:id` (`#deleteAddress`, `AddressBook.svelte:138`) | Toast, reload | Toast |
| Set default | not already the default | `POST /customer-auth/me/addresses/:id/default` (`#setDefaultAddress`, `AddressBook.svelte:152`) | Reload | Toast |
| Reorder | — | `POST /customer-auth/me/orders/:orderId/reorder` (3/2s, 20/min), which returns `{slug, restaurantName, items[{menuItemId, name, image, quantity, basePrice, unitPrice}], unavailable[{name}]}` | **Overwrites** `online-cart:<slug>`, warns about unavailable items, then `goto('/order-online/<slug>')` | No items: "none available" toast. Error: toast. |
| Rate items | `order.status === 'completed'` | `POST /order-online/:slug/reviews` `{orderId, menuItemId, rating, comment?}`, once per rated item (3/2s, 15/min). It upserts one review per item. | Toast | Toast |
| Revoke session | — | `POST /customer-auth/me/sessions/:id/revoke` (3/2s) | Toast, reload sessions | Toast |
| Switch order tab / Load more | — | `GET /customer-auth/me/orders…` | Replace or append | Error text |

## UI states
- Per-section loading (shimmer), error text and empty states.
- The profile shows a verified-phone badge when `phoneNumberVerified`.
- Reorder and review buttons appear once loading has finished.
- The review button appears only on completed orders.

## Realtime
None.

## Validation rules
- Address: `line1`, `city` and `pincode` are required on the client. The server DTO validates the rest. The number of addresses is uncapped (CUS-37).
- Review: at least one rated item. The comment must be 1000 characters or fewer (server).

## Navigation
- **Reached from:** the storefront header (signed in).
- **Links / goes to:** the storefront (back, sign out, reorder, possibly for a different `slug`).

## Design references
Visual references (inspiration, not spec): [R02](../../../../../design-refs/R02-customer-account-order-history.png).
- **Account nav (R02):** profile, order history, addresses, loyalty points, sessions, and the privacy actions (download data, delete account). Not copied: subscriptions, wishlist, saved payment methods and referral links (no FR or backend).
- **Order list controls (R02):** "This restaurant" / "All" tabs and cursor "Load more". R02's search and sort aren't offered: `GET /customer-auth/me/orders` takes only `slug`, `cursor` and `limit`.
- **Order cards (R02):** collapsed: order number, date, restaurant, a status pill from the order status plus refund-aware payment status (ONL-FR-54), the item names and `pricing.total` in ₹ (`en-IN`). Expanded: each item with its modifiers, unit price × quantity and line total from the order's `items` (`ORDER-ONLINE-SLUG-ACCOUNT-SA-06`).
- **Track order (R02):** links to `order/track/[trackingToken]`, but `/me/orders` doesn't return the token today (same row).
- **Card actions:** Reorder (confirm before replacing the cart, ONL-FR-55) and Rate items on completed orders (ONL-FR-56).

## Known issues and rebuild notes
- **Missing GDPR UI (FE contract §2).** The backend has these routes, but the page has no buttons for them:
  - `POST /customer-auth/me/export` (3/min): a JSON export. The backend omits addresses and some PII (CUS-21).
  - `DELETE /customer-auth/me` (3/min): sets `deletionRequestedAt`, with anonymisation after 30 days. Sessions stay live, and signing in again does *not* cancel the deletion.
  - `POST /customer-auth/me/cancel-deletion`.
  
  The rebuild must add "Download my data", "Delete my account" (with the 30-day grace explained) and a "Cancel deletion" banner when deletion is pending. The profile response should expose the pending state.
- **Refresh-after-mutation is broken by the 30s client cache.** After adding, editing, deleting or defaulting an address, or revoking a session, the reload returns the cached list, so the change doesn't appear (FE §4). Use an uncached client, or invalidate `/customer-auth/me/*`.
- **Customer 401s redirect to the staff login** (`lib/api/client.ts`). An expired customer session should return to the storefront sign-in instead. See [global/](../../../../global/).
- **PII caching:** the PWA caches `/api/customer-auth/get-session` and `/api/v1/customer-auth/me/*` (CUS-25). In the rebuild these must be `NetworkOnly`.
- **SSR session gate:** it reads cookies on the frontend origin. If the customer cookie is scoped to the API origin, signed-in customers get redirected anyway. Gate on the client, or share the cookie domain.
- **Signed-out redirect** to `/checkout` is odd. Go to the storefront and open sign-in instead.
- **Reorder drops modifiers.** The cart lines get no `modifiers`, but `unitPrice` may include them, so the storefront and checkout totals disagree with what the server reprices. Reorder also silently replaces the existing cart.
- **No phone management.** The page can't add or verify a phone. That only happens through the checkout `PhoneVerifyGate`.
- Loyalty is read-only. There is no customer-side redemption (by design today; see F6 in the audit).

## Must fix in the rebuild

| ID | Priority | Problem today | Required behaviour | Source |
|---|---|---|---|---|
| `ORDER-ONLINE-SLUG-ACCOUNT-MF-01` | P0 | Customer 401 redirects to the staff `/login` | Return to storefront sign-in | `lib/api/client.ts:34-38` |
| `ORDER-ONLINE-SLUG-ACCOUNT-MF-02` | P1 | Mutations (address add/edit/delete/default, session revoke) reload through the 30 s GET cache, so changes do not appear | Uncached reads or explicit invalidation after each mutation | FE §4 |
| `ORDER-ONLINE-SLUG-ACCOUNT-MF-03` | P1 | PWA caches `/api/customer-auth/get-session` and `/customer-auth/me/*` (PII) for 30 min | NetworkOnly | CUS-25 |
| `ORDER-ONLINE-SLUG-ACCOUNT-MF-04` | P1 | SSR gate reads cookies on the frontend origin; signed-out redirect goes to `/checkout` | Gate where the customer cookie is visible; signed-out goes to the storefront and opens sign-in | `account/+layout.server.ts` |
| `ORDER-ONLINE-SLUG-ACCOUNT-MF-05` | P1 | Reorder drops modifiers and silently overwrites the cart | Reorder returns contract-shaped lines with modifiers; confirm before replacing the cart | order-item-contract.md |

## Should add

| ID | Priority | Capability | Backend support | Source |
|---|---|---|---|---|
| `ORDER-ONLINE-SLUG-ACCOUNT-SA-01` | P0 | Download my data | existing `POST /customer-auth/me/export` (omits addresses and some PII, CUS-21) | `customer-me.controller.ts:82` |
| `ORDER-ONLINE-SLUG-ACCOUNT-SA-02` | P0 | Delete my account with the 30-day grace explained | existing `DELETE /customer-auth/me` | `customer-me.controller.ts:90` |
| `ORDER-ONLINE-SLUG-ACCOUNT-SA-03` | P0 | Pending-deletion banner with Cancel deletion | existing `POST /customer-auth/me/cancel-deletion`; profile must expose `deletionRequestedAt` (needs backend work) | `customer-me.controller.ts:98`; CUS-20 |
| `ORDER-ONLINE-SLUG-ACCOUNT-SA-04` | P1 | Phone add/verify in the account | existing phone-number routes; blocked by CUS-07/08 | CUS-07/08 |
| `ORDER-ONLINE-SLUG-ACCOUNT-SA-05` | P1 | Refund/balance states in order history (`partial`, `partially_refunded`, `refunded`) | existing (`paymentStatus` in `/me/orders`) | this page |
| `ORDER-ONLINE-SLUG-ACCOUNT-SA-06` | P2 | Expandable order cards: item lines with modifiers, unit price × quantity and line total, plus a "Track order" link for open orders. | Lines: existing (`items` and `pricing` in `GET /customer-auth/me/orders`). Track link: needs backend work, `/me/orders` doesn't select the token (stored at `customerInfo.trackingToken`, `customer-me.service.ts` `getOrders`) | design-refs R02 |
