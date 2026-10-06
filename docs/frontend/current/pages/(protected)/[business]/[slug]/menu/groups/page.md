# Catalog groups (POS tabs)

- **Route:** `/[business]/[slug]/menu/groups` · **File:** `frontend/src/routes/(protected)/[business]/[slug]/menu/groups/+page.svelte` + `+page.ts`
- **Area:** Catalog (Menu / Services; see [items](../items/page.md) for vocabulary and the `/services` alias)

## Purpose
Maintain custom item collections, such as "Bestsellers" or "Morning Menu", that each appear as their own tab in the POS. An item can belong to several groups.

## Access
- **Who:** staff session with business membership. Backend: `GET …/menu/groups` is open to members; create, update and delete are `@BusinessRoles(SUPER_ADMIN, FRANCHISE_OWNER, RESTAURANT_OWNER, MANAGER)`. There's no `@RequireBusinessFeature`.
- **UI check:** none. Every role sees the write actions.
- **Feature gate:** the layout's catalog gate, as in [items](../items/page.md#access). See [global/](../../../../../../global/).

## Inputs
- **Route params:** `business`, `slug`.
- **Query params:** none.
- **Parent layout data used:** `businessId`, `business`.

## Data loaded
| When | Call | Purpose | Notes |
|---|---|---|---|
| load (`depends('app:menu')`) | `GET /business/:businessId/menu/groups` (`lib/api/menu.ts#getGroups`) | Group list | Runs in `Promise.all` with the next call. If either fails, both lists come back empty. |
| load | `GET /business/:businessId/menu` (`#getMenu`) | All items (`items`), used by the item picker and for name lookup | Unpaginated full menu. Client cache: 30 s. |

## Client state
- `groups` and `allItems` are `$state` copies of the load data, re-synced by `$effect`.
- `searchQuery`: group name only. `filteredGroups` is sorted by `sortOrder`.
- **Form:**
  - Fields: `formName`, `formDescription`, `formColor` (hex string, set by a colour picker or typed), `formItemIds[]`, `formIsActive` (default true), `itemSearchQuery`.
  - `editingGroup` (null means create).
- `filteredAvailableItems`: items with `isAvailable` whose name matches `itemSearchQuery`.
- `getItemName(id)` falls back to the raw id for unknown items. The list shows the first 5 item names plus a count of the rest.
- `invalidateMenuData()`: `clearApiCache('/menu')`, `invalidateMenuCache()`, `invalidate('app:menu')`.
- **Persistence:** none.

## User actions
| Action | Preconditions | Call | On success | On failure |
|---|---|---|---|---|
| New group | Non-blank name | `POST /business/:id/menu/groups` (`#createGroup`) `{name, description?, color?, itemIds, isActive}` | Toast, close, invalidate (the list refreshes only after reload; no local append) | Toast `userFriendlyError` |
| Edit group | Non-blank name | `PATCH /business/:id/menu/groups/:groupId` (`#updateGroup`, same body) | Same as above | Toast |
| Toggle item in group | — | none (toggles in `formItemIds`) | — | — |
| Delete group | Confirm dialog ("items are not affected") | `DELETE /business/:id/menu/groups/:groupId` (`#deleteGroup`) | Toast, invalidate | Toast |
| Search groups / items | — | none (client-side) | — | — |

## UI states
- **Empty:** no groups, or no search match → "No groups" (one state covers both).
- **Load error:** indistinguishable from empty.
- **Inactive group:** shown as inactive and hidden from the POS.
- **Item picker:** shows "no items" when nothing matches. The selected count is shown.
- **Submitting:** the save and delete buttons are disabled.

## Realtime
None. The page relies on `invalidate('app:menu')` to reload the lists. The POS menu store is cleared, so POS tabs pick up the change.

## Validation rules
- Name is required (trimmed). Description and colour are trimmed and sent as `undefined` when blank.
- Colour isn't validated client-side (free text). `itemIds` may be empty.

## Navigation
- **Reached from:** the catalog section nav, the back button.
- **Links / goes to:** sibling tabs. The result is consumed by the POS tab bar (`pos/`).

## Known issues and rebuild notes
- **The item picker lists only available items.** An unavailable item that's already in a group can't be seen or deselected in the dialog, but it stays in `itemIds`. Rebuild: show the selected items whatever their availability.
- **No local list update after save.** The list depends on the reload. If `GET /menu/groups` is served stale (30 s client cache, cleared by the `/menu` pattern), the change looks lost (FE §4 in [09-frontend-contract](../../../../../../../../api-audit/09-frontend-contract.md)).
- **CAT-01 (fixed server-side):** groups and the POS layout live in the same stored menu record. Item/category edits used to wipe them; `saveMenuData` now merges. **CAT-04:** concurrent group edits are still last-writer-wins.
- **Loads the full unpaginated `GET /menu`** just to pick items. Rebuild: use a searchable, paged picker.
- **No role gating in the UI** (backend is MANAGER+). The group sort order and `icon` (both in the DTO) can't be edited.
- **Deleted items stay in `itemIds`** (CAT-32): deleting a menu item doesn't prune groups, so the list shows the raw id.
- POS tab order/visibility (`PUT …/menu/pos-layout`, `#savePOSLayout`) is edited from the POS `ManageTabsDialog` (`pos/new-order`), not here; `#getPOSLayout` is never called.

## Must fix in the rebuild

| ID | Priority | Problem today | Required behaviour | Source |
|---|---|---|---|---|
| `MENU-GROUPS-MF-01` | P1 | The item picker lists only available items, so an unavailable item already in the group can't be seen or removed. | Always show selected items, whatever their availability, with an "unavailable" marker. | `menu/groups/+page.svelte` |
| `MENU-GROUPS-MF-02` | P1 | Deleted items remain in `itemIds` and render as raw ids (CAT-32). | Flag missing items as "deleted" and drop them on save. | CAT-32 |
| `MENU-GROUPS-MF-03` | P1 | No local update after save; a stale 30 s client GET can make the change look lost. | Apply the mutation response locally; no shared cache on just-mutated lists. | FE §4 |
| `MENU-GROUPS-MF-04` | P1 | Load failure of either call returns two empty lists, shown as "No groups". | Error state with retry; load the two calls independently. | `menu/groups/+page.ts` |
| `MENU-GROUPS-MF-05` | P1 | Writes shown to every role; backend is SUPER_ADMIN, FRANCHISE_OWNER, BUSINESS_OWNER (`RESTAURANT_OWNER`), MANAGER. | Hide writes below MANAGER. | backend/src/modules/menu/menu.controller.ts:337-381 |
| `MENU-GROUPS-MF-06` | P2 | Colour is free text with no validation. | Validate a hex colour, or use a picker only. | — |
| `MENU-GROUPS-MF-07` | P2 | Loads the full unpaginated `GET /menu` for the picker. | Searchable, paged item picker. | — |

## Should add

| ID | Priority | Capability | Backend support | Source |
|---|---|---|---|---|
| `MENU-GROUPS-SA-01` | P2 | Group sort order and icon editing. | existing endpoint (`sortOrder`, `icon` in `group.dto.ts`) | `menu/dto/group.dto.ts` |
