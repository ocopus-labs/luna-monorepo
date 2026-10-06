# Delivery — Zones

- **Route:** `/[business]/[slug]/delivery/zones` · **File:** `frontend/src/routes/(protected)/[business]/[slug]/delivery/zones/+page.svelte` (+ `+page.ts`)
- **Area:** Delivery management

## Purpose
Managers define delivery areas here. Each zone is a polygon with a delivery fee, a minimum order amount and an estimated delivery time. The backend uses the zones to work out whether, and at what cost, an address can be delivered to.

## Access
- **Who:** staff session with business membership.
- **UI gating:** Add and Edit show only when `canModify(userRole)`, i.e. the role isn't `viewer` or `accountant`.
- **Backend roles:** the controller carries `@RequireBusinessFeature('delivery')`.
  | Endpoint | Roles |
  |---|---|
  | `GET …/delivery/zones` | SUPER_ADMIN, FRANCHISE_OWNER, BUSINESS_OWNER, MANAGER, STAFF |
  | `POST …/delivery/zones`, `PATCH …/delivery/zones/:id` | SUPER_ADMIN, FRANCHISE_OWNER, BUSINESS_OWNER, MANAGER |
- **Feature gate:** `/delivery` isn't in `ROUTE_FEATURE_MAP`, so there's no redirect. A disabled feature (and VIEWER) gets a 403 on load, which renders as empty. See [permissions-and-features](../../../../../../global/permissions-and-features.md).

## Inputs
- **Route params:** `business`, `slug`.
- **Query params:** none.
- **Parent layout data used:** `businessId`, `userRole`.

## Data loaded
| When | Call | Purpose | Notes |
|---|---|---|---|
| load | `GET /business/:businessId/delivery/zones` (`lib/api/delivery.ts#getZones`) | All zones | SvelteKit `fetch`, so no client cache. On failure: `zones: []`, and `error` is set but **not rendered**. |

**`DeliveryZone` model:**
- `id`, `name`
- `polygon: [number, number][]`, as `[lat, lng]` pairs
- `deliveryFee`, `minOrderAmount` (may arrive as decimal strings; the page coerces them with `Number()`)
- `estimatedMinutes`, `isActive`

## Client state
- `zones`: local copy.
- `searchQuery`: filters by name.
- **Add form** (strings): `name`, `deliveryFee`, `minOrderAmount`, `estimatedMinutes`, `polygonText`.
- **Edit:** `editingZone` (shallow copy) and `editPolygonText` (the polygon as pretty-printed JSON).
- **Display:**
  - Fee and minimum order as `Number(x).toFixed(2)`, with **no currency formatting** ([formatting](../../../../../../global/formatting.md)).
  - Estimate as "N min".
  - Point count as "N pts".
  - Active/Inactive badge.
- Stats: total zones, active zones, and average fee (mean of `deliveryFee`, 2 decimals, no currency).
- **Persistence:** none.

## User actions
| Action | Preconditions | Call | On success | On failure |
|---|---|---|---|---|
| Add Zone | `canModify` + validation (below) | `POST /business/:businessId/delivery/zones` `{name, polygon, deliveryFee, minOrderAmount, estimatedMinutes}` (`delivery.ts#createZone`) | Appended. Toast. Form reset. | Toast via `userFriendlyError` ([errors](../../../../../../global/errors.md)) |
| Edit → Save | `canModify`, valid polygon | `PATCH /business/:businessId/delivery/zones/:id` with the **full** payload `{name, polygon, deliveryFee, minOrderAmount, estimatedMinutes}` (`delivery.ts#updateZone`). The backend validates it against `CreateZoneDto`, so every field is required. | Row replaced. Dialog closes. | Toast |
| Search | — | none | — | — |
| Empty-state "Add Zone" | `canModify`, no zones | — | Opens the Add dialog | — |

There's no way to toggle `isActive` (the DTO has no such field) and no delete (no route).

## UI states
- **Loading:** blocking load.
- **Empty:**
  - "No delivery zones yet" (with Add for modifiers).
  - "No zones found" when the search matches nothing.
- **Error / forbidden / feature-disabled:** shown as empty.
- **Read-only roles:** no Add or Edit.
- **Offline:** none ([offline](../../../../../../global/offline.md)).

## Realtime
None.

## Validation rules
**Client, on create:**
| Field | Rule |
|---|---|
| Name | non-empty |
| Delivery fee | `parseFloat ≥ 0` |
| Minimum order | `parseFloat ≥ 0` |
| Estimated minutes | `parseInt ≥ 1` |
| Polygon | must parse as JSON: an array of ≥ 3 `[number, number]` pairs. Otherwise toast "Valid polygon coordinates required (JSON array of [lat, lng] pairs, minimum 3 points)". |

**Client, on edit:** only the polygon is checked. Fee, minimum and minutes go unchecked; `Number('')` becomes 0, and NaN is possible.

**Server:**
| Field | Rule |
|---|---|
| `name` | `@IsNotEmpty` |
| `polygon` | `@IsArray` (no shape check) |
| `deliveryFee`, `minOrderAmount` | `@IsNumber @Min(0)` |
| `estimatedMinutes` | `@IsInt @Min(1)` |

The point-in-polygon lookup is in `delivery-zone.service.ts`. The polygon isn't checked for self-intersection or closure.

## Navigation
- **Reached from:** **no in-app link** (orphan route; see [Active Deliveries](../active/page.md)).
- **Links / goes to:** nothing.

## Known issues and rebuild notes
- **Polygon entry is raw JSON** typed into a textarea. The rebuild should offer a map-based polygon editor on `LocationMap` (`PUBLIC_MAP_TILE_URL`). Keep the same `[lat, lng][]` storage, ≥ 3 points, ordered vertices, and an implicitly closed ring.
- **Edit validation is weak.** It doesn't check the numeric fields (NaN or 0 can be sent) or require integer minutes. Share one validator between create and edit.
- **Money isn't formatted** in the business currency, and float `parseFloat` values are sent for money. Follow [formatting](../../../../../../global/formatting.md) and the currency rules.
- **Missing controls:** no activate/deactivate or delete. That needs backend support (`isActive` in the DTO, a delete route).
- **Overlapping zones** aren't detected. `findZoneForPoint` returns the first match.
- **No feature guard** for `/delivery`, and load errors are hidden. Add a route guard and handle `FEATURE_DISABLED`, `FEATURE_GRACE_READONLY` and `RATE_LIMITED`.
- `IconCurrencyDollar` hard-codes a dollar glyph regardless of currency.

## Must fix in the rebuild

| ID | Priority | Problem today | Required behaviour | Source |
|---|---|---|---|---|
| `DELIVERY-ZONES-MF-01` | P1 | Edit doesn't validate numerics (NaN/0 can be sent) or integer minutes; money sent as `parseFloat` floats. | One shared validator for create/edit; decimal-safe money. | Known issues; currency-and-time |
| `DELIVERY-ZONES-MF-02` | P1 | No feature route guard; VIEWER/disabled 403s look empty; load errors hidden. | Route guard; states; handle `FEATURE_DISABLED`, `FEATURE_GRACE_READONLY`, `RATE_LIMITED`. | Access |
| `DELIVERY-ZONES-MF-03` | P1 | Overlapping zones not detected; `findZoneForPoint` returns the first match, so fees depend on order. | Warn on overlap (or backend rejects). | Known issues |
| `DELIVERY-ZONES-MF-04` | P2 | Polygon entered as raw JSON. | Map polygon editor on `LocationMap`, same `[lat, lng][]` storage, ≥ 3 points. | Known issues |
| `DELIVERY-ZONES-MF-05` | P2 | Money not formatted in business currency; dollar icon hard-coded. | Currency formatting. | formatting.md |

## Should add

| ID | Priority | Capability | Backend support | Source |
|---|---|---|---|---|
| `DELIVERY-ZONES-SA-01` | P2 | Activate/deactivate and delete zones. | needs backend work (`isActive` not in zone DTO, no delete route) | routes.json |
