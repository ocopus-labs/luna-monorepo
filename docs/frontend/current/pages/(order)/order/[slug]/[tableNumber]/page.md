# QR table menu

- **Route:** `/order/:slug/:tableNumber` · **File:** `frontend/src/routes/(order)/order/[slug]/[tableNumber]/+page.svelte` + `+page.ts`
- **Area:** (order) / QR self-ordering

## Purpose
A diner scans the table QR code, browses the menu, configures items and builds a cart for that table.

## Access
- **Who:** anonymous. The backend routes are `@AllowAnonymous` (5/2s, 30/min) and gated by the business's `selfOrderEnabled` setting (CUS-34: the `qr-ordering` feature flag is ignored).
- **Redirects and guards:** load errors map to SvelteKit errors:
  - 404 → "Restaurant not found".
  - 400 → "Self-ordering is not available for this restaurant".
  - Anything else → 500 "Failed to load menu", with the real error logged to the console.

## Inputs
- **Route params:** `slug` (business slug), `tableNumber` (a free string, not validated against tables).

## Data loaded
| When | Call | Purpose | Notes |
|---|---|---|---|
| universal load (parallel) | `GET /public/order/:slug` (`lib/api/customer-order.ts#getPublicBusinessInfo`) | `business`: `id, name, slug, type, logo, description, currency, ordering.requirePrepayment, paymentMethods.dodo` | Load `fetch`, so not cached |
| universal load (parallel) | `GET /public/order/:slug/menu` (`#getPublicMenu`) | `categories[]` → `items[]`. Each item has `id, name, description, price, image, isAvailable, isVegetarian/isVegan/isGlutenFree, preparationTime`, plus `modifiers{sizes[], spiceLevels[], addOns[]}` (each `{id,name,price,isDefault?}`) | The backend returns the raw item JSON, including ingredients (CUS-31) |

## Client state
- `cart: CartItem[]`. Each item is `{cartId (uuid), menuItemId, name, image, quantity, basePrice, modifiers?{size, spiceLevel, addOns[], specialInstructions}, unitPrice}`.
  - `unitPrice = basePrice + size + spice + Σ addOns`, computed on the client.
- Persistence (sessionStorage, per tab):
  - `cart:${slug}:${tableNumber}`: the cart, loaded on mount and saved on every change.
  - `business:${slug}`: the business object, for the checkout page.
- `activeCategory` (null = all), `searchQuery`, `showSearch`, `showCart`.
- Modifier drawer state:
  - `selectedMenuItem`, `modQty` (≥ 1).
  - `modSize` and `modSpice` are preselected to the `isDefault` option, or the first option.
  - `modAddOns[]`, `modInstructions`.
- Derived:
  - `filteredCategories`: the category filter plus a case-insensitive search over name and description. Categories left empty are hidden.
  - `cartTotal = Σ unitPrice × qty`, and `cartItemCount`.
  - Per-item count in the cart.

## User actions
| Action | Preconditions | Call | On success | On failure |
|---|---|---|---|---|
| Add item without modifiers | — | — | Increments the existing modifier-free line, or appends a new one | — |
| Add item with modifiers | Item has sizes, spice levels or add-ons | — | Opens the drawer. Confirming appends a **new** line, always distinct. | — |
| Pick size or spice (single choice), toggle add-ons, set quantity, add instructions | — | — | Live unit price | — |
| Change line quantity, or remove a line | — | — | Quantity 0 removes the line | — |
| Filter by category, search | — | — | — | — |
| Go to checkout | cart not empty | — | `goto('/order/:slug/:tableNumber/checkout')` | — |

## UI states
- Empty menu ("no categories"), empty cart, no search results.
- A floating cart summary appears when the cart has items and no drawer is open.
- Each item shows its diet badges, prep time and an "in cart" count.

## Realtime
None.

## Validation rules
- None on the client. Items with `isAvailable:false` aren't filtered out in the UI (the server rejects them at place time).
- The server reprices the base price (±0.01) and known modifiers. Unknown modifiers are accepted at the client price (CUS-17, open).

## Navigation
- **Reached from:** the table QR code, generated in the tenant app's QR/tables pages.
- **Links / goes to:** checkout.

## Design references
Visual references (inspiration, not spec): [R03](../../../../../../design-refs/R03-pos-product-grid-order-panel.png).
- **Category chips and search (R03):** "All" plus the categories from `GET /public/order/:slug/menu`; search over name and description; empty categories hidden.
- **Item cards (R03):** image, name, diet badges, prep time and price in ₹ (`en-IN`). The availability badge comes from `isAvailable` only: unavailable items show "Sold out" and can't be added (`ORDER-SLUG-TABLENUMBER-MF-03`). No "Last N" badge: the API returns no count.
- **Cart (R03 order panel, as a bottom sheet on phones):** the table comes from the URL, so R03's order-type and table selects don't apply. Lines show modifier tags, a quantity stepper and Edit, which reopens the drawer with the line's option ids.
- **Totals:** from the public quote (`ORDER-SLUG-TABLENUMBER-SA-02`, ONL-FR-12): subtotal → discount → service charge → CGST + SGST → total. R03's single tax line and promo row aren't copied here; the customer name and "Process transaction" belong to checkout.

## Known issues and rebuild notes
- The cart is in sessionStorage, so it is lost when the tab closes. That is acceptable for a table session, but document it.
- The cart prices and total are client-side and exclude tax. The rebuild should show a server quote, consistent with the "one tax-rate source across POS, online and QR" decision in FIX-LOG.
- Hide or disable items where `isAvailable === false`.
- The QR menu and the online storefront are near-duplicate components (same cart, modifier drawer and search). Build one shared menu and cart module, with separate persistence adapters.

## Must fix in the rebuild

| ID | Priority | Problem today | Required behaviour | Source |
|---|---|---|---|---|
| `ORDER-SLUG-TABLENUMBER-MF-01` | P0 | Cart total is client-computed and excludes tax and service charge | Show a server quote (debounced); block checkout and show "total unavailable" if it fails | FIX-LOG GST decision; order-item-contract.md |
| `ORDER-SLUG-TABLENUMBER-MF-02` | P1 | Cart lines may carry names or ids that are not current menu option ids; unknown modifiers are still accepted at the client price | Send option objects copied from the menu (`{id, name, price}`); re-resolve the saved cart against the current menu on load | order-item-contract.md; CUS-17 (open) |
| `ORDER-SLUG-TABLENUMBER-MF-03` | P1 | `isAvailable: false` items can be added | Hide or disable them | this page |
| `ORDER-SLUG-TABLENUMBER-MF-04` | P1 | `qr-ordering` feature flag ignored (only `selfOrderEnabled`) | Treat both as required; show "not available" | CUS-34 |

## Should add

| ID | Priority | Capability | Backend support | Source |
|---|---|---|---|---|
| `ORDER-SLUG-TABLENUMBER-SA-01` | P0 | Order item contract for the QR cart (option ids, current prices, preparation/removals, readable 400s) | existing for POS; QR path needs backend work to reject unknown ids (CUS-17) | `docs/frontend/prd/_inputs/order-item-contract.md` |
| `ORDER-SLUG-TABLENUMBER-SA-02` | P0 | Public quote endpoint for QR carts | needs backend work (only staff `POST /business/:id/orders/quote`) | README rebuild requirements |
| `ORDER-SLUG-TABLENUMBER-SA-03` | P2 | Shared menu/cart/modifier module with the online storefront | n/a | this page |
