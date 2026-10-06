# Online storefront

- **Route:** `/order-online/:slug` · **File:** `frontend/src/routes/order-online/[slug]/+page.svelte` + `+page.ts`
- **Area:** order-online / storefront browsing

## Purpose
A customer browses the business's online menu, chooses takeaway or delivery, configures items and builds a cart for checkout.

## Access
- **Who:** anonymous. A customer session is optional and only changes the account/sign-in entry point.
- **Backend gates:**
  - `onlineOrdering.enabled`: 400 when it is off.
  - Suspended businesses are refused (payments batch, M4).
  - No feature-registry slug is checked (CUS-34).
- **Redirects and guards:** load errors map to SvelteKit errors:
  - 404 → "Business not found".
  - 400 → "Online ordering is not available for this business".
  - Anything else → 500.

## Inputs
- **Route params:** `slug`.

## Data loaded
| When | Call | Purpose | Notes |
|---|---|---|---|
| universal load (parallel) | `GET /order-online/:slug/menu` (`lib/api/online-order.ts#getOnlineMenu`) | `categories[]` → `items[]`. Each item has `{id, name, description, price, image, isVeg, tags[] ('vegan', 'gluten-free'), modifiers{sizes, spiceLevels, addOns}, avgRating, reviewCount}` | Anonymous, 5/2s and 30/min. The server filters out unavailable items and inactive categories. |
| universal load (parallel) | `GET /order-online/:slug/config` (`#getOnlineConfig`) | See the config shape below | Same throttle |
| client | `GET /api/customer-auth/get-session` (`useCustomerSession`) | Signed-in or not | The PWA may cache it for 30 min (CUS-25). See [global/](../../../global/). |

The config response contains:
- `business{id, name, slug, type, logo, description, currency}`.
- `onlineOrdering{acceptsDelivery, acceptsTakeaway, minOrderAmount, acceptedPaymentMethods[], estimatedPrepTime, authEnabled, requirePhoneVerification}`.
- `deliveryZones[{id, name, deliveryFee, minOrderAmount, estimatedMinutes}]`.
- `businessHours`.
- `paymentMethods{dodo}`.
- `paymentGateways{stripe{enabled, publishableKey, mode}, razorpay{enabled, keyId, mode}, dodo{enabled}}`.

## Client state
- `orderType: 'takeaway' | 'delivery'`. It defaults to takeaway if that is accepted, otherwise delivery, and is restored from `online-order-type:${slug}`.
- `cart: CartItem[]`, with the same shape and pricing maths as the [QR menu](../../(order)/order/[slug]/[tableNumber]/page.md): `unitPrice = base + size + spice + Σ addOns`.
- Persistence:
  - `localStorage['online-cart:${slug}']`: loaded on mount and saved on every change, so it survives the Google OAuth round trip and reloads.
  - `localStorage['online-order-type:${slug}']`.
  - `sessionStorage['online-config:${slug}']`: the full config for checkout.
- `activeCategory`, `searchQuery`, `showSearch`, `showCart`, `showAuthModal`.
- The modifier drawer: identical to the QR menu, with defaults preselected and quantity ≥ 1.
- Derived:
  - `filteredCategories`: category filter plus name/description search.
  - `cartTotal`, `cartItemCount`.
  - `meetsMinOrder = minOrderAmount <= 0 || cartTotal >= minOrderAmount`.

## User actions
| Action | Preconditions | Call | On success | On failure |
|---|---|---|---|---|
| Switch order type | Both types accepted | — | The type is saved to localStorage | — |
| Add item, modifier drawer, cart line +/−/remove, filter, search | — | — | Same behaviour as the QR menu | — |
| Sign in | signed out | `AuthModal googleOnly` → `GET /api/customer-auth/sign-in/social?provider=google` (`customerSignIn.social`, `callbackURL = current URL`) | Returns to the storefront, with the cart kept in localStorage | — |
| My account | signed in | — | `/order-online/:slug/account` | — |
| Checkout | cart not empty, `meetsMinOrder` | — | `goto(\`${slug}/checkout\`)`, which is **relative** and resolves to `/order-online/:slug/checkout` only when the URL has no trailing slash | The button is disabled and a "minimum order" hint is shown |

## UI states
- Empty menu, empty cart, no search results.
- The order-type toggle appears only when both types are accepted. When only one is accepted, it is shown as a fixed label.
- Estimated prep time (`estimatedPrepTime`).
- Items show a star rating when `reviewCount` and `avgRating` are present.
- Diet badges.

## Realtime
None.

## Validation rules
- The minimum order is checked on the client against the pre-tax cart subtotal. The server re-checks it.
- The server reprices at checkout (base ±0.01). Unknown modifiers are still accepted at the client price (CUS-17, open).

## Navigation
- **Reached from:** the business's shared storefront link, account reorder, and the checkout redirect when the cart is empty.
- **Links / goes to:** checkout, account, Google OAuth.

## Design references
Visual references (inspiration, not spec): [R03](../../../../design-refs/R03-pos-product-grid-order-panel.png).
- **Category chips and search (R03):** "All" plus the active categories from `GET /order-online/:slug/menu`; search over name and description.
- **Item cards (R03):** image, name, veg and diet tags, rating (when `reviewCount` exists) and price in ₹ (`en-IN`). The menu API already drops unavailable items, so no "Sold out" badge appears, and there is no "Last N" badge (no count in the API).
- **Cart (R03 order panel):** order type is takeaway or delivery from the config (R03's dine-in and table selects don't apply). Lines show modifier tags, a stepper and Edit (reopens the drawer with option ids). The minimum-order hint and Checkout reflect the server quote and store hours.
- **Totals:** from the public quote including delivery fee (`ORDER-ONLINE-SLUG-MF-02`, ONL-FR-12), in `priceOrder` order with CGST + SGST. R03's promo row maps to the coupon at checkout (ONL-FR-31), not here.

## Known issues and rebuild notes
- **Store hours and closed state are ignored.** `businessHours` is loaded but never used, and the backend doesn't enforce hours either (CUS-14, queued). The rebuild needs:
  - an "open / closed / opens at" state;
  - optionally, scheduling for later;
  - a server rule to match.
- **Delivery zones aren't checked here.** There is no address or zone selection before checkout, and zone `minOrderAmount` is ignored. Delivery fees aren't charged anywhere (CUS-14).
- `acceptedPaymentMethods` isn't used to set expectations here.
- Phone OTP sign-in exists in `AuthModal`, but every caller passes `googleOnly`, so customers can't sign in by phone. Phone OTP delivery isn't production-ready anyway (CUS-07: the console SMS sender only), and new phones 500 (CUS-08). Both are queued.
- Item reviews (`GET /order-online/:slug/items/:menuItemId/reviews`) exist but aren't shown. Only the aggregate rating appears.
- Use an absolute checkout path.
- Share the menu, cart and modifier module with QR ordering.

## Must fix in the rebuild

| ID | Priority | Problem today | Required behaviour | Source |
|---|---|---|---|---|
| `ORDER-ONLINE-SLUG-MF-01` | P0 | Store hours ignored: `businessHours` loaded but unused, and the backend does not enforce them, so closed stores take orders | Open / closed / opens-at state from `businessHours` in the business timezone; block checkout when closed; server rule to match | CUS-14 (queued) |
| `ORDER-ONLINE-SLUG-MF-02` | P0 | Cart total is the client pre-tax subtotal | Server quote including tax, service charge and delivery fee | README; needs backend work |
| `ORDER-ONLINE-SLUG-MF-03` | P1 | Delivery zones and zone `minOrderAmount` not checked before checkout | Address/zone selection before checkout; zone minimums | CUS-14, CUS-15 (queued) |
| `ORDER-ONLINE-SLUG-MF-04` | P1 | Phone OTP sign-in unreachable: every `AuthModal` caller passes `googleOnly`; OTP never delivered in production; new phones 500 | Offer phone sign-in once the backend lands; until then never make it the only path | CUS-07, CUS-08 (queued) |
| `ORDER-ONLINE-SLUG-MF-05` | P1 | Relative `goto(`${slug}/checkout`)` breaks with a trailing slash | Absolute path | this page |
| `ORDER-ONLINE-SLUG-MF-06` | P1 | Customer session may be served from the PWA cache for 30 min | NetworkOnly for customer-auth | CUS-25 |

## Should add

| ID | Priority | Capability | Backend support | Source |
|---|---|---|---|---|
| `ORDER-ONLINE-SLUG-SA-01` | P0 | Order item contract for the online cart (option ids, current prices, re-resolve saved `online-cart:` against the current menu) | POS contract exists; online path needs backend work (CUS-17) | `docs/frontend/prd/_inputs/order-item-contract.md` |
| `ORDER-ONLINE-SLUG-SA-02` | P2 | Per-item reviews on the item sheet | existing `GET /order-online/:slug/items/:menuItemId/reviews` (`reviews.ts#getItemReviews`) | this page |
