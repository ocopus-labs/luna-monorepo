# Catalog categories

- **Route:** `/[business]/[slug]/menu/categories` · **File:** `frontend/src/routes/(protected)/[business]/[slug]/menu/categories/+page.svelte` + `+page.ts`
- **Area:** Catalog (Menu / Services / Products; see [items](../items/page.md) for vocabulary and the `/services` alias)

## Purpose
Create, edit, enable/disable and delete the categories every catalog item belongs to, and set whether a category's items need kitchen preparation.

## Access
- **Who:** staff session with business membership. Backend: `GET …/menu/categories` has no role restriction. Create, update, delete, reorder and seed are `@BusinessRoles(SUPER_ADMIN, FRANCHISE_OWNER, RESTAURANT_OWNER, MANAGER)`. There's no `@RequireBusinessFeature` on the menu controller.
- **UI check:** **none.** Every role sees every write action, and non-managers get a 403 toast.
- **Feature gate:** the layout's catalog gate (`menu`, or `services` for salon/spa/clinic), same as [items](../items/page.md#access). See [global/](../../../../../../global/).

## Inputs
- **Route params:** `business`, `slug`.
- **Query params:** none.
- **Parent layout data used:** `businessId`, `businessType`, `config`, `business`.

## Data loaded
| When | Call | Purpose | Notes |
|---|---|---|---|
| load (`depends('app:menu')`) | `GET /business/:businessId/menu/categories` (`lib/api/menu.ts#getCategories`) | Category list | On error, logs a warning and returns `[]` (looks like empty). Client GET cache: 30 s. |

## Client state
- `categories`: `$state` copy of the load data, re-synced by `$effect`.
- `searchQuery`: matches name or description, case-insensitive.
- `filteredCategories`: filtered and sorted by `sortOrder`.
- Dialog state:
  - Add: `showAddDialog` with `newCategory {name, description, requiresKitchen=true}`.
  - Edit: `editingCategory` (a copy).
  - Delete: `deleteCategoryDialogOpen` and `deleteCategoryTarget`.
- `isSubmitting` is shared by add, save and seed.
- `invalidateMenuData()`: `clearApiCache('/menu')`, `invalidateMenuCache()` (POS store), `invalidate('app:menu')`.
- **Persistence:** none.

## User actions
| Action | Preconditions | Call | On success | On failure |
|---|---|---|---|---|
| Add category | Non-blank name | `POST /business/:id/menu/categories` (`#createCategory`) `{name, description?, requiresKitchen}` | Append, toast, invalidate, reset and close | Toast `userFriendlyError` |
| Edit category | — | `PATCH /business/:id/menu/categories/:categoryId` (`#updateCategory`) `{name, description?, requiresKitchen}` | Replace row, toast, invalidate | Toast |
| Enable/disable | — | `PATCH …/categories/:categoryId` `{isActive: !isActive}` | Replace row, toast | Toast |
| Delete | Confirm dialog (destructive) | `DELETE /business/:id/menu/categories/:categoryId` (`#deleteCategory`) | Remove row, toast | Toast. 400 `Cannot delete category with N items. Move or delete items first.` when any item (available or not) is in it. |
| Use default categories | Only when there are 0 categories | `POST /business/:id/menu/seed-categories` (`#seedDefaultCategories`; server 400s if categories already exist) | Replace list with the result | Toast |
| Search | — | none (client-side) | — | — |

## UI states
- **Empty:** no categories → "No categories yet" with the seed action.
- **No results:** search matches nothing → "No categories found". The search box is hidden when there are 0 categories.
- **Load error:** indistinguishable from empty.
- **Inactive category:** shown with an Inactive status. Disabling hides its items without deleting them.
- **Submitting:** add, save and seed buttons are disabled.

## Realtime
None. The page refreshes via local patch and `invalidate('app:menu')`. The POS menu store is cleared.

## Validation rules
- **Add:** name is required (trimmed); description is trimmed and sent as `undefined` when blank.
- **Edit:** no client validation. `UpdateCategoryDto.name` is `@IsOptional @MaxLength(50)` with no `@IsNotEmpty`, so **a blank name is saved**.
- **Server:** name ≤ 50, description ≤ 200, `image` must be a URL or `data:`. Delete is refused (400) while the category has items (`menu.service.ts:478-482`).

## Navigation
- **Reached from:** the catalog section nav (`menu/+layout.svelte`), the page back button.
- **Links / goes to:** sibling tabs Items, Modifiers, Groups.

## Known issues and rebuild notes
- **Reorder is missing.** A drag handle is drawn, but nothing calls `POST /business/:id/menu/categories/reorder` (`reorderCategories` exists in `lib/api/menu.ts`). Rebuild: implement reorder with `{categoryIds}`.
- **No role gating in the UI.** Hide writes for roles below MANAGER (see [global/](../../../../../../global/) permissions).
- **Hardcoded wording:** copy says "menu" regardless of vertical. Use `catalogVocabulary`.
- **CAT-01 (fixed server-side):** category writes used to wipe the POS layout and groups; they now merge through `saveMenuData`. **CAT-04 remains:** concurrent same-section edits are last-writer-wins.
- **Caching:** `GET …/categories/:categoryId` has a server `@HttpCacheTTL(60)` (not used here). The list relies on the 30 s client cache being cleared by `clearApiCache('/menu')`. See FE §4 in [09-frontend-contract](../../../../../../../../api-audit/09-frontend-contract.md).

## Must fix in the rebuild

| ID | Priority | Problem today | Required behaviour | Source |
|---|---|---|---|---|
| `MENU-CATEGORIES-MF-01` | P1 | Load error returns `[]`, so a failed load shows the empty state and offers "Use default categories". | Distinct error state with retry; never offer seeding on a failed load. | `menu/categories/+page.ts` |
| `MENU-CATEGORIES-MF-02` | P1 | Every role sees add/edit/toggle/delete/seed; the backend allows only SUPER_ADMIN, FRANCHISE_OWNER, BUSINESS_OWNER (`RESTAURANT_OWNER`), MANAGER, so STAFF/VIEWER get 403 toasts. | Hide writes below MANAGER; handle 403 by code. | backend/src/modules/menu/menu.controller.ts:109-200 |
| `MENU-CATEGORIES-MF-03` | P1 | Edit can save a blank name (no client check; DTO has no `@IsNotEmpty`). | Require a trimmed name of 1–50 chars on create and edit; description ≤ 200. | `menu/dto/category.dto.ts` |
| `MENU-CATEGORIES-MF-04` | P1 | Delete of a non-empty category fails with a 400 the user only sees after confirming. | Show the item count; disable delete or offer "move items to…" when the category has items. | backend/src/modules/menu/menu.service.ts:478-482 |
| `MENU-CATEGORIES-MF-05` | P2 | A drag handle is drawn but reorder isn't wired. | Either implement reorder (SA-01) or don't draw a handle. | `menu/categories/+page.svelte` |
| `MENU-CATEGORIES-MF-06` | P2 | Copy says "menu" for every vertical. | Use `catalogVocabulary(businessType)`. | — |

## Should add

| ID | Priority | Capability | Backend support | Source |
|---|---|---|---|---|
| `MENU-CATEGORIES-SA-01` | P1 | Reorder categories (`#reorderCategories`, `{categoryIds}`), which also drives POS tab order. | existing endpoint `POST …/menu/categories/reorder` | backend/src/modules/menu/menu.controller.ts:195 |
| `MENU-CATEGORIES-SA-02` | P2 | Category image (DTO accepts a URL or `data:`). | existing endpoint | `category.dto.ts` |
| `MENU-CATEGORIES-SA-03` | P2 | Conflict detection for concurrent edits (CAT-04 last-writer-wins). | needs backend work (no version token on the menu blob) | CAT-04 |
