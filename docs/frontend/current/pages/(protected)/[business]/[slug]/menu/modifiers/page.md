# Modifier groups

- **Route:** `/[business]/[slug]/menu/modifiers` · **File:** `frontend/src/routes/(protected)/[business]/[slug]/menu/modifiers/+page.svelte` + `+page.ts`
- **Area:** Catalog (Menu / Services; see [items](../items/page.md) for vocabulary and the `/services` alias)

## Purpose
Manage option sets, such as Size or Toppings, that customers choose from when ordering an item. Each set has a required flag, a single- or multi-select flag, and priced options.

## Access
- **Who:** staff session with business membership. Backend: `GET …/menu/modifier-groups` is open to members (`@HttpCacheTTL(60)`). Create, update and delete are `@BusinessRoles(SUPER_ADMIN, FRANCHISE_OWNER, RESTAURANT_OWNER, MANAGER)`. There's no `@RequireBusinessFeature`.
- **UI check:** none.
- **Feature gate:** the layout's catalog gate, as in [items](../items/page.md#access). See [global/](../../../../../../global/).

## Inputs
- **Route params:** `business`, `slug`.
- **Query params:** none.
- **Parent layout data used:** all parent data is spread through. The page uses `businessId` and `business.settings.currency` (default `USD`) to format prices.

## Data loaded
| When | Call | Purpose | Notes |
|---|---|---|---|
| load (`depends('app:menu')`) | `GET /business/:businessId/menu/modifier-groups` (`lib/api/menu.ts#getModifierGroups`) | Modifier group list | On error, returns `[]`. **Server cache: 60 s** (never invalidated) plus the 30 s client cache. |

## Client state
- `modifierGroups`: `$state` copy, re-synced by `$effect` whenever `data` changes.
- `searchQuery`: name filter.
- **Add form:** `newModifier {name, required=false, multiSelect=false, options:[{name, price}]}`.
- **Edit form:** `editingModifier`, a deep clone (`JSON.parse(JSON.stringify)`). New options get a client `crypto.randomUUID()` id and a `sortOrder`.
- `saving` is shared by add and edit.
- `invalidateMenuData()`: `clearApiCache('/menu')`, `invalidateMenuCache()`, `invalidate('app:menu')`.
- **Persistence:** none.

## User actions
| Action | Preconditions | Call | On success | On failure |
|---|---|---|---|---|
| Add modifier group | Name set; ≥1 option with a name | `POST /business/:id/menu/modifier-groups` (`#createModifierGroup`) `{name, required, multiSelect, options:[{name, price}]}` | Append locally, toast, invalidate, reset and close | Toast `userFriendlyError` |
| Edit modifier group | ≥1 option with a name | `PATCH /business/:id/menu/modifier-groups/:groupId` (`#updateModifierGroup`) `{name, required, multiSelect, options:[{name, price, isDefault}]}` | Replace locally, toast, invalidate | Toast |
| Add/remove option row | At least one row must remain | none | — | — |
| Delete | Confirm dialog | `DELETE /business/:id/menu/modifier-groups/:groupId` (`#deleteModifierGroup`) | Remove locally, toast, invalidate | Toast |

## UI states
- **Empty:** no groups, or no search match → "No modifiers".
- **Load error:** indistinguishable from empty.
- **Each group shows:** a Required/Optional status, a Multi-select status when set, and its options with formatted prices.
- **Saving:** the dialog buttons are disabled.

## Realtime
None.

## Validation rules
- Option rows with a blank name are dropped before sending. If none remain, the page shows the toast "At least one option is required".
- Add requires a non-blank name. Edit doesn't check the name.
- Price input has `min=0` and `step=0.01`. It's coerced with `Number()`, and invalid input becomes 0.

## Navigation
- **Reached from:** the catalog section nav, the back button.
- **Links / goes to:** sibling tabs. **Nothing consumes these groups.** No item references a group (CAT-32), and POS/storefront customisation reads per-item `item.modifiers` only. The server's price check does index library option ids (`order.service.ts:213-221`), so they'd validate if a client sent them.

## Known issues and rebuild notes
- **Stale list after a save (FE §4 in [09-frontend-contract](../../../../../../../../api-audit/09-frontend-contract.md)):**
  1. The page patches its local list.
  2. `invalidate('app:menu')` refetches.
  3. The server's 60 s `@HttpCacheTTL` returns the old list.
  4. The `$effect` overwrites local state, so a new group appears and then disappears.

  Rebuild: don't overwrite optimistic state with a refetch that may be stale, or require server cache invalidation (FIX-LOG "Frontend contract" / P1 cache item).
- **Option ids are regenerated on every edit.** `updateModifierGroup` maps each option to a fresh `uuidv4()` (`menu.service.ts:1111-1112`) whatever the client sends. Orders validate modifier ids (`order.service.ts` "Unknown … modifier" 400), so carts or queued offline orders holding old ids fail.
- **`isDefault` has no editor.** It's sent through on edit, but nothing in the UI sets it.
- **No reordering** of options or groups.
- `#getModifierGroupById` (`GET …/modifier-groups/:groupId`) is never called.
- **No item-to-modifier assignment here.** It isn't in the item dialog either, so check the rebuild requirements.
- **No role gating in the UI** (backend is MANAGER+).
- **CAT-01 (fixed server-side):** modifier writes go through `saveMenuData`'s merge. **CAT-04:** same-section last-writer-wins remains.

## Must fix in the rebuild

| ID | Priority | Problem today | Required behaviour | Source |
|---|---|---|---|---|
| `MENU-MODIFIERS-MF-01` | P1 | The library isn't linked to any item and nothing reads it, so the page has no effect on ordering. | Either link groups to items (SA-01) or drop the page in the rebuild; don't ship a dead editor. | CAT-32, `ItemCustomizationDialog.svelte` |
| `MENU-MODIFIERS-MF-02` | P1 | Every edit regenerates option ids; in-flight orders using old ids 400. | Stable option ids across edits (send `id`; backend must preserve it). | backend/src/modules/menu/menu.service.ts:1109-1112 |
| `MENU-MODIFIERS-MF-03` | P1 | A new group appears then vanishes: the 60 s server `@HttpCacheTTL` refetch overwrites local state. | Apply the mutation response; don't refetch through a stale cache. | backend/src/modules/menu/menu.controller.ts:222, FE §4 |
| `MENU-MODIFIERS-MF-04` | P1 | Load error returns `[]` (looks empty). | Error state with retry. | `menu/modifiers/+page.ts` |
| `MENU-MODIFIERS-MF-05` | P1 | Writes shown to every role; backend is SUPER_ADMIN, FRANCHISE_OWNER, BUSINESS_OWNER (`RESTAURANT_OWNER`), MANAGER. | Hide writes below MANAGER. | backend/src/modules/menu/menu.controller.ts:244-307 |
| `MENU-MODIFIERS-MF-06` | P1 | Edit doesn't require a name. | Name 1–100 chars on create and edit; option name 1–100, price ≥ 0. | `modifier-group.dto.ts` |
| `MENU-MODIFIERS-MF-07` | P2 | `isDefault` has no editor; groups and options can't be reordered. | Editors for default option and order. | — |

## Should add

| ID | Priority | Capability | Backend support | Source |
|---|---|---|---|---|
| `MENU-MODIFIERS-SA-01` | P1 | Assign library modifier groups to items (and show them in POS/storefront). | needs backend work (no item ↔ group link) | CAT-32 |
| `MENU-MODIFIERS-SA-02` | P2 | `minSelections` / `maxSelections` editing. | existing endpoint (`modifier-group.dto.ts`) | — |
