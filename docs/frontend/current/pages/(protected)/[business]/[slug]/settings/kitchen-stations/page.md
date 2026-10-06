# Settings: Kitchen stations

- **Route:** `/[business]/[slug]/settings/kitchen-stations` · **File:** `frontend/src/routes/(protected)/[business]/[slug]/settings/kitchen-stations/+page.svelte` + `+page.ts`
- **Area:** Tenant app / settings / operations (KDS routing)

## Purpose
Define kitchen stations (e.g. Grill, Bar) and assign menu categories to each, so items show only on their station's kitchen display. Warns about categories with no station.

## Access
- **Who:** staff session. Backend (all routes):
  - `@RequireBusinessFeature('kds')` **and** plan feature `@RequireFeature('kitchenDisplay')` + `SubscriptionGuard`.
  - `SubscriptionGuard` checks the **caller's own** subscription (`subscription.service.ts:404`, `checkFeatureAccess(userId)`), not the business owner's. A manager with no plan of their own gets 403 even on a Pro business. The 403 has **no code** ("This feature requires a higher subscription plan…"). Compare the API-keys plan check, which uses the owner's plan (`checkBusinessFeatureAccess`).
  - Writes and `unassigned-categories` are `@BusinessRoles(super_admin, franchise_owner, restaurant_owner, manager)`. The station list and single-station reads have no role decorator.
- **UI gating:** none. The route isn't in `ROUTE_FEATURE_MAP` (only `/kitchen-display` → `kds` is).
- **Redirects and guards:** `[slug]` layout only. A disabled feature or missing plan shows up as an empty page, because load swallows errors. See [permissions-and-features.md](../../../../../../global/permissions-and-features.md).

## Inputs
- **Route params:** `business`, `slug`.
- **Parent layout data used:** `businessId`.

## Data loaded
| When | Call | Purpose | Notes |
|---|---|---|---|
| load | `GET /business/:businessId/kitchen-stations` (`lib/api/kitchen-station.ts#getKitchenStations`) | `{stations[]}` | Error → `[]`, silently |
| load, in parallel | `GET /business/:businessId/kitchen-stations/unassigned-categories` (`#getUnassignedCategories`) | `{categories[{id,name}]}` not on any station | Error → `[]`, silently |
| after save or delete | same unassigned GET (client) | Refresh the warning | Goes through the 30 s client GET cache, so it can return stale data ([api-client.md](../../../../../../global/api-client.md)) |

`KitchenStation`: `id, restaurantId, name, displayColor, categoryIds[], sortOrder, isActive`.

## Client state
- `stations`, `unassignedCategories`: local copies, updated in place after mutations.
- `allKnownCategories`: an id → name map built from the unassigned list only. **Names of categories already assigned to a station aren't known**, so they show as raw ids. `getCategories` is imported but never called.
- Dialog: `editingStation | null`, `formName`, `formColor` (default `#6366f1`; 8 preset swatches plus a free colour input), `formCategoryIds[]`.
- `dialogCategories`: the edited station's own categories plus the unassigned ones. A category on another station can't be picked.
- Delete confirm: `deleteTargetId`.

## User actions
| Action | Preconditions | Call | On success | On failure |
|---|---|---|---|---|
| Add station | — | `POST /business/:businessId/kitchen-stations` `{name, displayColor, categoryIds}` (`#createKitchenStation`) | Appends `station`; closes dialog; refreshes unassigned | Toast `userFriendlyError` |
| Edit station | — | `PATCH …/kitchen-stations/:stationId` `{name, displayColor, categoryIds}` (`#updateKitchenStation`) | Replaces the station locally | Toast |
| Delete station | confirm | `DELETE …/kitchen-stations/:stationId` (`#deleteKitchenStation`) | Removed locally; refreshes unassigned | Toast. 409 "Cannot deactivate this station: there are active orders with items from its assigned categories". |

The backend delete is a **soft delete** (`isActive=false`). The UI has an "inactive" marker but drops the station from the list after delete. `isActive` and `sortOrder` can't be edited in the UI.

## UI states
- **Coverage warning:** count of unassigned categories, or an "all covered" state.
- **Empty:** no stations, with an add CTA.
- **Per station:** colour, name, inactive marker, category count, up to 4 category names plus an overflow count, edit and delete actions.
- **Submitting:** dialog actions are disabled.
- Forbidden and feature-off states are not distinguished from empty.

## Realtime
None. The KDS page reads stations separately.

## Validation rules
- Client: name required (trimmed).
- Server:
  - `name` string ≤ 50
  - `displayColor` ≤ 7 chars
  - `categoryIds` string[] (required on create)
  - `sortOrder` ≥ 0
  - **A category may belong to only one station:** 409 "Some categories are already assigned to station "<name>"".

## Navigation
- **Reached from:** settings section nav ("Kitchen stations").
- **Links / goes to:** none.

## Design references

Visual references (inspiration, not spec; see [design-refs/README.md](../../../../../../../design-refs/README.md)): [R13](../../../../../../../design-refs/R13-settings-section-form-completion.png)

- **Plan-gated section (R13 "Upgrade plan" badge):** without `kitchenDisplay` on the owner's plan, show the upgrade state naming the tier (owners link to billing). Without `kds` enabled, show the feature-off state, never an empty list.
- **Station cards:** name, colour identifier and assigned category **names**, with a warning listing the categories in `GET …/kitchen-stations/unassigned-categories`.
- **Actions:** add and edit in a dialog. Delete confirms and shows the active-orders 409 inline.

## Known issues and rebuild notes
- **Gate by `kds` and `kitchenDisplay`:** hide the nav item, or show feature-off and upgrade states, instead of an empty page.
- **Resolve category names** from the menu categories API. Today assigned categories show as ids.
- **Uncached refresh:** use an uncached GET for the post-mutation unassigned refresh (cache staleness).
- **Inactive stations:** decide whether to show and reactivate them (the backend soft-deletes) and expose `sortOrder`.
- **Colour:** it's a functional identifier on KDS tickets. Store it as data, but the rebuild picks the presentation.

## Must fix in the rebuild

| ID | Priority | Problem today | Required behaviour | Source |
|---|---|---|---|---|
| `SETTINGS-KITCHEN-STATIONS-MF-01` | P0 | Managers can be locked out of station setup by the plan check, which uses their own subscription. The page shows that as an empty list. | Backend: check the business owner's plan (needs backend work). UI: tell `FEATURE_DISABLED` (`kds`), the plan 403 and an empty list apart. | `subscription.guard.ts:41`; `kitchen-station.controller.ts:34` |
| `SETTINGS-KITCHEN-STATIONS-MF-02` | P1 | Assigned categories show as raw ids. | Resolve names from the menu categories API. | this page |
| `SETTINGS-KITCHEN-STATIONS-MF-03` | P1 | The unassigned refresh goes through the 30 s GET cache, so it shows stale data. | Uncached GET after mutations. | [api-client.md](../../../../../../global/api-client.md) |
| `SETTINGS-KITCHEN-STATIONS-MF-04` | P1 | The delete 409 (active orders) and the category-conflict 409 are generic toasts. | Show the conflicting station or orders inline. | `kitchen-station.service.ts` |
| `SETTINGS-KITCHEN-STATIONS-MF-05` | P2 | Soft-deleted stations vanish. `sortOrder` can't be edited. | List inactive stations with reactivate. Allow reordering. | this page |

## Should add

| ID | Priority | Capability | Backend support | Source |
|---|---|---|---|---|
| `SETTINGS-KITCHEN-STATIONS-SA-01` | P2 | Grace-period read-only state (`FEATURE_GRACE_READONLY` on writes). | Existing. | `feature-access.guard.ts:48` |
