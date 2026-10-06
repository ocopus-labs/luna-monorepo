# Franchise locations

- **Route:** `/franchise/[franchiseSlug]/locations` · **File:** `frontend/src/routes/(protected)/franchise/[franchiseSlug]/locations/+page.svelte`
- **Area:** Franchise management

## Purpose
Lists the franchise's locations (with a map). Owners can also add a new location, transfer in a business they own, remove a location, and push the menu template to every location.

## Access
- **Who:**
  - Viewing: any active franchise member.
  - Mutations: `franchise_owner` only (UI flag `isOwner = userRole === 'franchise_owner'`; the backend enforces the same). **Managers are read-only.**
- **Redirects and guards:** the same as the `[franchiseSlug]` layout (see [overview](../page.md#access)). Every call returns 403 `FRANCHISE_INACTIVE` if the franchise isn't active.

## Inputs
- **Route params:** `franchiseSlug`.
- **Query params:** none.
- **Parent layout data used:** `franchise` and `userRole`.

## Data loaded
| When | Call | Purpose | Notes |
|---|---|---|---|
| `$effect` on `franchise.id` | `GET /franchise/:id/businesses` (`getFranchiseBusinesses`) | Locations with status other than `deleted` (`name`, `slug`, `type`, `logo`, `address{city,country,lat,lng}`, `configSource`, `franchiseId`) | Not paginated. 30s client cache, never cleared after a mutation. |
| opening the transfer dialog | `GET /business` (`lib/api/business.ts#getUserBusinesses`) | The user's businesses, filtered client-side to those without a `franchiseId` | 30s client cache |

## Client state
- Data: `businesses`, `loading`, `loadError`.
- Filters: `search` (name, slug, type, city, country) and `typeFilter` (options built from the types present).
- Derived: `visibleBusinesses`, and `mapLocations` (only locations with coordinates; each links to `/{type}/{slug}/dashboard`).
- Transfer: `transferDialogOpen`, `transferableBusinesses`, `loadingTransferable`, `businessToTransfer`, `transferConfirmOpen`, `transferringId`.
- Remove: `businessToRemove`, `removeDialogOpen`, `isRemoving`.
- Menu sync: `syncDialogOpen`, `syncingMenu`.
- `addLocationHref = /business/setup?franchise=<id>&franchiseSlug=<slug>&franchiseName=<name>`.

## User actions
| Action | Preconditions | Call | On success | On failure |
|---|---|---|---|---|
| Add location | owner | — | Go to `addLocationHref`. The [business setup wizard](../../../business/setup/page.md) then calls `POST /franchise/:id/businesses/create` and returns to `…/locations`. | — |
| Transfer a business in | owner; the business has no franchise | Opens the dialog (loads `GET /business`). Pick a business, then confirm with `POST /franchise/:id/businesses` and `{businessId}` (`addBusinessToFranchise`). The backend defaults `configSource` to `hybrid`. | Append to the list, remove from the transferable list, toast; the dialog closes when none are left | Toast with the message. 409 means the business is already in a franchise; 403 means "You can only add businesses you own". |
| Remove from franchise | owner; confirm | `DELETE /franchise/:id/businesses/:businessId` (`removeBusinessFromFranchise`) | Remove from the list; toast. The business becomes standalone (`configSource: local`); it isn't deleted. | Toast |
| Push menu to all locations | owner; confirm | `POST /franchise/:id/sync-menu` with `{locationIds: undefined}` (`pushMenuToLocations`) | Toast with the server message | Toast. 400 means "No menu template configured". |
| Open a location | — | — | Go to `/{type}/{slug}/dashboard` | — |

## UI states
- **Loading:** map and list placeholders.
- **Error:** "Couldn't load locations" (this includes `FRANCHISE_INACTIVE`).
- **Empty:** "No locations yet". The "Add Location" action is shown to owners only.
- **No matches:** "No locations match your filters".
- **List:** each row shows logo or type icon, name, type, `configSource` and city/country. The owner row menu has "Open" and "Remove".
- **Transfer dialog:** loading, then either "none available" or a list.
- **Non-owners:** see the list and map only.

## Realtime
None. Mutations update local state optimistically, after the server confirms.

## Validation rules
None client-side. The server rules are in the action table above.

## Navigation
- **Reached from:** the franchise section nav, the overview "View all", and the analytics KPI.
- **Links / goes to:** `/business/setup?franchise=…`, and the location dashboards.

## Known issues and rebuild notes
- **Don't rebuild "Push menu" as it stands.** The backend writes the franchise `menuTemplate` JSON (from the wizard it's just `{template: "<key>"}`) into `MenuItem.categories` on **every** existing item at every location, and creates nothing (a known limitation in `franchise.service.ts#pushMenuToLocations`). Running it corrupts menus.
- The transfer list includes businesses where the user is only staff, which then fail with 403. Filter to businesses the user owns (`ownerId === user.id`).
- The 30s GET cache isn't cleared after add, transfer or remove. Coming back within 30s shows the stale list, and the layout header's `_count.businesses` doesn't update. Invalidate `/franchise/:id/businesses` and the layout data (see [api-client.md](../../../../../global/api-client.md) for API caching).
- There is no UI for choosing or changing `configSource` (`franchise` / `hybrid` / `local`). New and transferred locations default to `hybrid`, which means [settings sync](../settings/page.md) (it only targets `configSource = franchise`) usually affects 0 locations.
- Error codes (`FRANCHISE_INACTIVE`, plan or location-limit 403s) are shown only as raw messages.

## Must fix in the rebuild

| ID | Priority | Problem today | Required behaviour | Source |
|---|---|---|---|---|
| `FRANCHISE-FRANCHISESLUG-LOCATIONS-MF-01` | P0 | Push menu writes the franchise template JSON into `MenuItem.categories` on every item at every location, corrupting menus. | Don't ship the action until the backend fix lands. | `franchise.service.ts#pushMenuToLocations`, FIX-LOG (queued) |
| `FRANCHISE-FRANCHISESLUG-LOCATIONS-MF-02` | P1 | The transfer list includes businesses the user doesn't own; they fail with 403. | Filter to `ownerId === user.id` (in the `GET /business` rows). | Known issues |
| `FRANCHISE-FRANCHISESLUG-LOCATIONS-MF-03` | P1 | Lists and header counts are stale after add, transfer and remove (30 s cache, no invalidation). | Invalidate the list and layout data. | Known issues |
| `FRANCHISE-FRANCHISESLUG-LOCATIONS-MF-04` | P1 | `FRANCHISE_INACTIVE` and limit 403s are shown as raw messages. | Handle by code. | README |
| `FRANCHISE-FRANCHISESLUG-LOCATIONS-MF-05` | P2 | The remove confirm doesn't say the location becomes standalone (`configSource: local`) and franchise members lose access. | State the consequences. | `franchise.service.ts#removeBusiness` |

## Should add

| ID | Priority | Capability | Backend support | Source |
|---|---|---|---|---|
| `FRANCHISE-FRANCHISESLUG-LOCATIONS-SA-01` | P2 | Pick `configSource` (`franchise`, `hybrid`, `local`) when transferring a business in (`POST /franchise/:id/businesses {businessId, configSource}`). Changing it later needs backend work. | existing on transfer | `add-business-to-franchise.dto.ts` |
