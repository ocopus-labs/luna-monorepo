# POS: Menu (legacy redirect)

- **Route:** `/[business]/[slug]/pos/menu` · **File:** `frontend/src/routes/(protected)/[business]/[slug]/pos/menu/+page.svelte` (+ `+page.server.ts`)
- **Area:** Tenant app / POS

## Purpose
This is a legacy URL. It permanently forwards to menu management at `/[business]/[slug]/menu/items`.

## Access
- **Who:** same as the parent `[slug]` layout (a business member). There is no extra check.
- **Redirects and guards:**
  - `+page.server.ts` throws `redirect(302, '/<business>/<slug>/menu/items')` unconditionally, on the server.
  - The parent layout's feature map runs first. On `/pos/menu` the path starts with `/pos`, not `/menu`, so the catalog feature gate (`menu`, or `services` for salon/spa/clinic) is applied only after the redirect lands on `/menu/items`.

## Inputs
- **Route params:** `business`, `slug` (used to build the target).
- **Query params:** none. Any query string is **dropped** by the redirect.
- **Parent layout data used:** none.

## Data loaded
| When | Call | Purpose | Notes |
|---|---|---|---|
| server load | none | — | Redirect only |

## Client state
None. `+page.svelte` renders only a "Redirecting to Menu Management..." placeholder, which is never seen in practice because the redirect happens on the server.

## User actions
None.

## UI states
There is only a redirect placeholder, with no loading, error or empty state.

## Realtime
None.

## Validation rules
None.

## Navigation
- **Reached from:** nothing in the current app links here: not the sidebar, not the bottom nav, no `goto`. Only old bookmarks or external links reach it.
- **Links / goes to:** `/[business]/[slug]/menu/items` (302). See the `menu/items` page doc.

## Design references
Visual references (inspiration, not spec): [R03](../../../../../../../design-refs/R03-pos-product-grid-order-panel.png), [R04](../../../../../../../design-refs/R04-floor-plan-table-details.png).
- This route only redirects to `menu/items` and renders nothing, so neither reference changes its behaviour (`POS-MENU-MF-01`: drop it, or a 308 that keeps the query).
- R03's item grid with availability badges belongs to [pos/new-order](../new-order/page.md); toggling `isAvailable` belongs to menu management on `menu/items` (PRD 08).

## Known issues and rebuild notes
- The rebuild can drop the page. If old links must keep working, keep it as a route-level redirect (prefer 301 or 308 once confirmed permanent).
- The 302 discards query params.
- The `+page.svelte` placeholder is dead code.

## Must fix in the rebuild

| ID | Priority | Problem today | Required behaviour | Source |
|---|---|---|---|---|
| `POS-MENU-MF-01` | P2 | Temporary 302 that drops the query string; dead placeholder page. | Drop the route, or keep a route-level 308 to `/menu/items` that preserves the query; no placeholder. | `pos/menu/+page.server.ts:5` |

## Should add

None. Menu management lives on `menu/items`.
