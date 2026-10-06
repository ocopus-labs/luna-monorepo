# Catalog items (Menu items / Services / Products)

- **Route:** `/[business]/[slug]/menu/items` · **File:** `frontend/src/routes/(protected)/[business]/[slug]/menu/items/+page.svelte` + `+page.ts`
- **Area:** Catalog (`menu/+layout.svelte` section nav). `/menu` and `/services` both 307 here.

## Purpose
List, create, edit, duplicate, delete and toggle availability of the business's sellable catalog rows. Covers recipe (ingredient) linkage, combos and, for service verticals, booking duration. This is the catalog landing page.

## Access
- **Who:** staff session with business membership. Backend: the `GET` routes have no `@BusinessRoles`; every write is `@BusinessRoles(SUPER_ADMIN, FRANCHISE_OWNER, RESTAURANT_OWNER, MANAGER)`. The menu controller has **no** `@RequireBusinessFeature`.
- **UI check:** `canModify(userRole)` (`lib/utils/permissions.ts`) is false only for `viewer`/`accountant`. For those roles it hides the add, category and bulk buttons and makes each item card read-only. **STAFF see write controls that the backend 403s.**
- **Feature gate (frontend only):** `[slug]/+layout.server.ts` gates `/menu*` on `catalogFeatureSlug(businessType)`: `services` for `salon`/`spa`/`clinic`, `menu` for everyone else. When it's disabled, the layout 307s to `/[business]/[slug]/dashboard?feature_disabled=<slug>`. The check is skipped entirely when `enabledFeatures` is empty. See [global/](../../../../../../global/) (feature gating).
- **Services alias:**
  - `/[business]/[slug]/services` (`services/+page.ts`) 307-redirects to `/menu/items`, and so does `/menu` (`menu/+page.ts`).
  - `/services` is gated on `services` in `ROUTE_FEATURE_MAP`.
  - `catalogPath()` builds `/services` links for service verticals, so "menu" only appears in their URL after the redirect.
  - There is one implementation: services are menu rows.

## Inputs
- **Route params:** `business` (business type), `slug`.
- **Query params:** `page` (≥1, default 1), `limit` (1–100, default 20). Offset = `(page-1)*limit`.
- **Parent layout data used:** `businessId`, `businessType`, `config` (`config.label` in the description), `business.settings.currency` (default `USD`), `userRole`.

## Data loaded
| When | Call | Purpose | Notes |
|---|---|---|---|
| load (`depends('app:menu')`) | `GET /business/:businessId/menu` (`lib/api/menu.ts#getMenu`) | Categories, `menuVersion`, `lastPublished` | Only `categories` is used. |
| load | `GET /business/:businessId/menu/items?limit=&offset=` (`#getItems`) | Current page of items + `total` | Server-paginated. The client supports a `categoryId` param, but this page doesn't send it. |
| load | `GET /business/:businessId/inventory?active=true&limit=500` (`lib/api/inventory.ts#getInventoryItems`) | Ingredient picker source | Backend `@RequireBusinessFeature('inventory')`, `@HttpCacheTTL(30)`. |
| — | All three run in one `Promise.all`. **Any failure** returns empty categories, items and inventory with `total: 0` and `isLoaded: false` (the flag is unused). | | The 30 s client GET cache applies to all three (see [global/](../../../../../../global/), API client). |

## Client state
- `categories`, `menuItems`: `$state` copies of the load data. A `$effect` re-syncs them when `data` changes, and mutations patch them in place.
- `inventoryItems`: non-reactive constant from load.
- **Filters:**
  - `searchQuery`: name substring, case-insensitive.
  - `categoryFilter`: `'all'` or a category id.
  - **Both filter only the loaded page**, not the whole catalog.
- **Item form:**

  | Field | Notes |
  |---|---|
  | `formName`, `formDescription` | |
  | `formPrice` | String |
  | `formCategory` | Category id |
  | `formAvailable` | |
  | `formImage` | A URL, or a `data:` base64 string from the cropper |
  | `useImageUrl` | Upload mode vs URL mode. Edit opens in URL mode when the image isn't `data:`. |
  | `formIsVegetarian` | |
  | `formRequiresKitchen` | `null` = inherit the category default, or `true`/`false` |
  | `formDurationMinutes` | |
  | `formIsCombo`, `formComboComponents[] {menuItemId,name,quantity}`, `comboSearch` | |
  | `formIngredients[] {inventoryItemId, inventoryItemName, quantityUsed, unit, costPerUnit}`, `ingredientSearch` | |
- **Derived:**
  - `filteredInventory`: matches the search and excludes ingredients already added; the first 8 are shown.
  - `computedFoodCost = Σ quantityUsed × costPerUnit`, plus food cost as a % of price.
  - Card margin: `(price − foodCost)/price`, shown only when `foodCost > 0`.
- **Vertical flags:**
  - `isService = isServiceVertical(businessType)`.
  - `vocab = catalogVocabulary(businessType)`: Services/Service (salon/spa/clinic), Products/Product (retail, gym), otherwise Items/Item.
  - The section nav uses `vocab`, but the page title uses a separate switch (`retail` → "Product Management", otherwise "Menu Management"). Salons therefore see "Menu Management".
- **Bulk price:** `bulkPriceUpdates[] {itemId,name,currentPrice,newPrice}`, `bulkPricePercent`.
- **After every mutation**, `invalidateMenuData()` runs:
  - `clearApiCache('/menu')`
  - `invalidateMenuCache()`, which clears the POS `menuCache` store in `lib/stores/pos-cache.ts`
  - `invalidate('app:menu')`
- **Persistence:** none.

## User actions
| Action | Preconditions | Call | On success | On failure |
|---|---|---|---|---|
| Add item | `canModify`; name, price and category set | `POST /business/:id/menu/items` (`#createMenuItem`) `{name, description?, price, categoryId, isAvailable, image?, isVegetarian, requiresKitchen, durationMinutes?, isCombo?, comboComponents?, ingredients?[{inventoryItemId, quantityUsed, unit}]}` | Append to list, close, toast, invalidate | Toast `userFriendlyError` |
| Edit item | `canModify` | `PATCH /business/:id/menu/items/:itemId` (`#updateMenuItem`, same body; `ingredients` is always sent, and `[]` clears the recipe) | Replace row, close, toast, invalidate | Toast |
| Duplicate | `canModify` | None. Opens Add with copied fields and the name + " (Copy)". | — | — |
| Delete | Confirm dialog | `DELETE /business/:id/menu/items/:itemId` (`#deleteMenuItem`) | Remove row, toast, invalidate | Toast |
| Toggle availability | `canModify` (card switch) | `POST /business/:id/menu/items/:itemId/toggle-availability` (`#toggleItemAvailability`; MANAGER+, so STAFF can't 86 an item) | Replace row, toast the server `message` | Toast |
| Quick-add category | `canModify`; non-blank name | `POST /business/:id/menu/categories` (`#createCategory`) `{name}` | Append category | Toast |
| Use default categories | No categories exist | `POST /business/:id/menu/seed-categories` (`#seedDefaultCategories`) | Replace categories with the result | Toast |
| Bulk price update | `canModify`; ≥1 item in the filtered list | `PATCH /business/:id/menu/items/bulk-price` (`#bulkUpdatePrices`) `{updates:[{itemId,newPrice}]}` (changed rows only) | Patch local prices, toast | Toast. **Always fails today (FE-09).** |
| Apply % to bulk rows | Valid number | None. `newPrice = max(0, round2(current × (1+pct/100)))` | — | Toast "valid percentage" |
| Paginate | — | `goto('?page=&limit=')` → reload | — | — |
| Pick image | — | None. Crops on the client to a `data:` URL, or takes a typed URL with live preview. | — | Preview hides on load error |

## UI states
- **Loading:** universal load; no in-page skeleton.
- **Load failure:** looks the same as empty: "No categories yet" with add and seed actions, and no error message.
- **Empty:**
  - No categories: create/seed prompt.
  - Categories but no items: "No items yet" + Add.
  - Filter matches nothing: "No items found".
- **Read-only (`viewer`/`accountant`):** no write buttons, and cards are read-only.
- **Submitting:** add, edit, category and seed share `isSubmitting`; bulk uses `isBulkSubmitting`.
- **Service vertical:** a duration field (0–1440 min) replaces the vegetarian and kitchen-prep fields. The combo and ingredient pickers still render.
- **Feature-disabled, grace read-only, offline:** only the layout redirect and generic error toasts.

## Realtime
None. After a mutation the page patches its local list and calls `invalidate('app:menu')`. The POS menu store is cleared, so the POS refetches.

## Validation rules
- **Add:** `name`, `price` and `category` are required (one shared toast).
- **Edit:** **no client validation**, so a blank name or price can be sent. `parseFloat('')` → `NaN` serialises as `null`; `UpdateMenuItemDto.price` is `@IsOptional`, so null passes validation and `updateItem` spreads it over the item (`...dto`): **the item is saved with no price.** A blank name is also accepted (no `@IsNotEmpty` on update).
- **Field limits:**

  | Field | Rule |
  |---|---|
  | Price | `step=0.01`, no min |
  | Duration | `0–1440`, HTML attributes only; parsed with `parseInt` |
  | Combo quantity | Min 1; falls back to 1 |
  | Ingredient quantity | Min 0.001 |
- **Server:**
  - DTO validation: `ValidationPipe` with `transform`, and the global `whitelist` strips unknown fields.
  - `@Sanitize()`.
  - Server messages surface as toasts.

## Navigation
- **Reached from:** the catalog section nav, `/menu`, `/services`, the app sidebar.
- **Links / goes to:** the sibling tabs Categories, Modifiers and Groups (`menu/+layout.svelte`). Pagination stays on this route.

## Known issues and rebuild notes
- **FE-09: bulk price never works.**
  - `PATCH …/menu/items/bulk-price` (`menu.controller.ts:635`) is shadowed by `@Patch('items/:itemId')` at `:533`. See [09-frontend-contract](../../../../../../../../api-audit/09-frontend-contract.md).
  - `POST items/bulk-availability` isn't shadowed (POST vs PATCH), but nothing in this page calls it.
- **Inventory coupling:**
  - The inventory list loads in the same `Promise.all`.
  - When the `inventory` feature is off (likely for salons), `GET /inventory` 403s `FEATURE_DISABLED` and the **whole page loads empty**.
  - Rebuild: load inventory separately, only when the feature is on, and hide the ingredient picker otherwise.
- **CAT-01 (fixed server-side):**
  - Menu edits used to overwrite the stored menu JSON, which wiped the POS layout and groups.
  - `saveMenuData` now merges a patch under a `FOR UPDATE` lock.
  - **CAT-04 remains open:** two concurrent edits to the same section are last-writer-wins.
- **Caching (FE §4):**
  - The client caches GETs for 30 s by URL. The page clears only keys containing `/menu`, so the `/inventory` list (server `@HttpCacheTTL(30)`) isn't cleared.
  - See [global/](../../../../../../global/).
- **Search and category filter cover the current page only.** Rebuild: send `categoryId` and search to the server.
- **Role check mismatch:** the UI lets STAFF edit, but the backend requires MANAGER+. Use the permission model from global.
- **Duplicate copies only some fields:** `requiresKitchen`, `durationMinutes`, combo state and `editingItem` keep their values from the previous dialog.
- **Images:**
  - Uploads travel as base64 `data:` URLs inside the item JSON, which counts against the 5 MB body limit.
  - Edit sends `image: undefined` when the field is cleared, so an image can't be removed.
- **Vocabulary:** the page title ignores `catalogVocabulary`.
- **Unused data:** `menuVersion`, `lastPublished` and `isLoaded` are loaded but unused.
- **No publish action**, although `POST …/menu/publish` (`#publishMenu`) exists. `#getItemById`, `#getCategoryById`, `#bulkUpdateAvailability` are never called. `#bulkImportMenuItems` is used only by the setup wizard (`business-setup/menu-setup-step.svelte`).
- **CAT-03 (open): create silently drops fields.** `createItem` (`menu.service.ts:658-676`) copies only name, description, price, image, category, availability, diet flags, `requiresKitchen`, `preparationTime`, `modifiers`, ingredients. `isCombo`, `comboComponents`, `durationMinutes`, buffers, tax fields, barcode, `eligibleStaffIds`, `requiresResource`, `eligibleResourceIds` are lost. `updateItem` spreads the DTO, so the same fields **do** stick on edit.
- **Per-item modifiers have no editor.** POS (`ItemCustomizationDialog`) and server repricing (`order.service.ts:213-240`) use `item.modifiers {sizes, spiceLevels, addOns, removals}`; nothing in the app edits them. The [modifier-group library](../modifiers/page.md) isn't linked to items (CAT-32).
- **No export** on this page, so FE-02 doesn't apply.

## Must fix in the rebuild

| ID | Priority | Problem today | Required behaviour | Source |
|---|---|---|---|---|
| `MENU-ITEMS-MF-01` | P0 | Creating a combo or a service loses `isCombo`/`comboComponents`/`durationMinutes`/service staff and resource fields/tax/barcode (CAT-03). Combos sell as plain items; services book with no duration. | Created item round-trips every field the form sends; check the response and don't report success when fields are missing. Backend fix CAT-03 is queued. | backend/src/modules/menu/menu.service.ts:658-676, CAT-03 |
| `MENU-ITEMS-MF-02` | P0 | Edit with a blank price saves the item with `price: null` (NaN → null, `@IsOptional`). | Validate price as a number ≥ 0 on create and edit; never send null. Backend should reject a null price. | backend/src/modules/menu/menu.service.ts `updateItem` `...dto` |
| `MENU-ITEMS-MF-03` | P0 | Bulk price update always fails: `PATCH items/bulk-price` is shadowed by `PATCH items/:itemId` (FE-09). | Working bulk price change; needs the backend route reordered first. | backend/src/modules/menu/menu.controller.ts:533/635, FE-09 |
| `MENU-ITEMS-MF-04` | P0 | When `inventory` is off (salons), `GET /inventory` 403s `FEATURE_DISABLED` inside the shared `Promise.all`, and the whole catalog loads empty. | Load inventory only when the feature is on, independently; hide the ingredient picker otherwise. | `menu/items/+page.ts` |
| `MENU-ITEMS-MF-05` | P1 | STAFF see every write control (`canModify` only excludes viewer/accountant); backend is SUPER_ADMIN, FRANCHISE_OWNER, BUSINESS_OWNER (`RESTAURANT_OWNER`), MANAGER. | Gate writes on MANAGER+ (or the permission model); handle 403 by code. | `lib/utils/permissions.ts`, backend/src/modules/menu/menu.controller.ts:505-660 |
| `MENU-ITEMS-MF-06` | P1 | Load failure looks like an empty catalog with seed prompts. | Error state with retry. | `menu/items/+page.ts` |
| `MENU-ITEMS-MF-07` | P1 | Search and category filter cover only the loaded page. | Server-side `categoryId` and search with pagination. | — |
| `MENU-ITEMS-MF-08` | P1 | An image can't be removed (cleared field sends `undefined`); uploads are base64 inside the JSON body (5 MB limit). | Explicit remove; upload images separately and store a URL. | — |
| `MENU-ITEMS-MF-09` | P1 | `/inventory` list isn't cleared from the client cache after recipe edits; server `@HttpCacheTTL(30)`. | No shared cache on lists after mutation. | FE §4 |
| `MENU-ITEMS-MF-10` | P2 | Duplicate keeps `requiresKitchen`, duration, combo state from the previous dialog. | Duplicate copies exactly the source item. | — |
| `MENU-ITEMS-MF-11` | P2 | Page title ignores `catalogVocabulary` (salons see "Menu Management"). | Vocabulary-driven title. | — |

## Should add

| ID | Priority | Capability | Backend support | Source |
|---|---|---|---|---|
| `MENU-ITEMS-SA-01` | P1 | Per-item modifier editor (sizes, spice levels, add-ons, removals): the only modifiers POS and server repricing read. | existing endpoint (`modifiers` on the item DTO) | `menu-item.dto.ts:38-66` |
| `MENU-ITEMS-SA-02` | P1 | Service booking fields: `bufferBeforeMinutes`, `bufferAfterMinutes`, `eligibleStaffIds`, `requiresResource`, `eligibleResourceIds`. | existing endpoint (edit only until CAT-03 is fixed) | `menu-item.dto.ts:180-220` |
| `MENU-ITEMS-SA-03` | P1 | Tax fields (`taxCode`, `taxCategory`, `customTaxRate`), `isVegan`, `isGlutenFree`, `preparationTime`, `barcode`. | existing endpoint (edit only until CAT-03) | `menu-item.dto.ts` |
| `MENU-ITEMS-SA-04` | P1 | Attach modifier groups from the library to items. | needs backend work (no item ↔ group link, CAT-32) | CAT-32 |
| `MENU-ITEMS-SA-05` | P2 | Bulk availability (`#bulkUpdateAvailability`). | existing endpoint `POST items/bulk-availability` (bypasses validation, CAT-25) | CAT-25 |
| `MENU-ITEMS-SA-06` | P2 | Publish menu (`#publishMenu`). | existing endpoint (`menuVersion` overflows after ~990 publishes, CAT-26) | CAT-26, CAT-40 |
| `MENU-ITEMS-SA-07` | P2 | Bulk import from the catalog page (`#bulkImportMenuItems`). | existing endpoint `POST …/menu/import` (non-transactional, CAT-25) | CAT-25 |
