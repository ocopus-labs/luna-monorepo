# Skip-Kitchen Items Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Allow menu items/categories to be flagged as not requiring kitchen preparation, so they auto-mark as `ready` at order creation and never appear on the Kitchen Display.

**Architecture:** Add `requiresKitchen` to `MenuCategory` (boolean, default `true`) and `MenuItem` (boolean | null, default `null` = inherit from category). Resolution: `item.requiresKitchen ?? category.requiresKitchen ?? true`. During order creation, items resolving to `false` start at status `ready` instead of `pending`.

**Tech Stack:** NestJS (backend), Prisma JSON fields, SvelteKit + Svelte 5 (frontend), shadcn-svelte UI

---

### Task 1: Backend — Add `requiresKitchen` to menu interfaces and DTOs

**Files:**
- Modify: `apps/api/src/modules/menu/interfaces/menu.interface.ts:48-57` (MenuCategory)
- Modify: `apps/api/src/modules/menu/interfaces/menu.interface.ts:25-46` (MenuItem)
- Modify: `apps/api/src/modules/menu/dto/category.dto.ts:12-35` (CreateCategoryDto)
- Modify: `apps/api/src/modules/menu/dto/category.dto.ts:37-60` (UpdateCategoryDto)
- Modify: `apps/api/src/modules/menu/dto/menu-item.dto.ts:81-155` (CreateMenuItemDto)
- Modify: `apps/api/src/modules/menu/dto/menu-item.dto.ts:174-249` (UpdateMenuItemDto)

- [ ] **Step 1: Add `requiresKitchen` to `MenuCategory` interface**

In `apps/api/src/modules/menu/interfaces/menu.interface.ts`, add after the `isActive` field:

```typescript
export interface MenuCategory {
  id: string;
  name: string;
  description?: string;
  image?: string;
  sortOrder: number;
  isActive: boolean;
  requiresKitchen?: boolean; // default true; false = items in this category skip kitchen
  createdAt: string;
  updatedAt: string;
}
```

- [ ] **Step 2: Add `requiresKitchen` to `MenuItem` interface**

In the same file, add after the `isGlutenFree` field:

```typescript
export interface MenuItem {
  id: string;
  name: string;
  description?: string;
  price: number;
  image?: string;
  categoryId: string;
  isAvailable: boolean;
  isVegetarian?: boolean;
  isVegan?: boolean;
  isGlutenFree?: boolean;
  requiresKitchen?: boolean | null; // null = inherit from category
  preparationTime?: number;
  sortOrder: number;
  modifiers?: MenuItemModifiers;
  ingredients?: MenuItemIngredient[];
  foodCost?: number;
  taxCode?: string;
  taxCategory?: string;
  customTaxRate?: number;
  createdAt: string;
  updatedAt: string;
}
```

- [ ] **Step 3: Add `requiresKitchen` to category DTOs**

In `apps/api/src/modules/menu/dto/category.dto.ts`, add to both `CreateCategoryDto` and `UpdateCategoryDto`:

```typescript
  @IsBoolean()
  @IsOptional()
  requiresKitchen?: boolean;
```

Add after the existing `isActive` field in each class.

- [ ] **Step 4: Add `requiresKitchen` to menu item DTOs**

In `apps/api/src/modules/menu/dto/menu-item.dto.ts`, add to both `CreateMenuItemDto` and `UpdateMenuItemDto`:

```typescript
  @IsBoolean()
  @IsOptional()
  requiresKitchen?: boolean | null;
```

Add after the existing `isGlutenFree` field in each class.

- [ ] **Step 5: Commit**

```bash
git add apps/api/src/modules/menu/interfaces/menu.interface.ts apps/api/src/modules/menu/dto/category.dto.ts apps/api/src/modules/menu/dto/menu-item.dto.ts
git commit -m "feat: add requiresKitchen to menu interfaces and DTOs"
```

---

### Task 2: Backend — Persist `requiresKitchen` in menu service

**Files:**
- Modify: `apps/api/src/modules/menu/menu.service.ts:324-333` (createCategory)
- Modify: `apps/api/src/modules/menu/menu.service.ts:361-410` (updateCategory)
- Modify: `apps/api/src/modules/menu/menu.service.ts:593-611` (createItem)
- Modify: `apps/api/src/modules/menu/menu.service.ts:651+` (updateItem)

- [ ] **Step 1: Persist `requiresKitchen` in `createCategory`**

In `apps/api/src/modules/menu/menu.service.ts`, in the `createCategory` method, add `requiresKitchen` to the `newCategory` object (around line 324-333):

Change:
```typescript
    const newCategory: MenuCategory = {
      id: uuidv4(),
      name: dto.name,
      description: dto.description,
      image: imageUrl,
      sortOrder: dto.sortOrder ?? categories.length + 1,
      isActive: dto.isActive ?? true,
      createdAt: now,
      updatedAt: now,
    };
```

To:
```typescript
    const newCategory: MenuCategory = {
      id: uuidv4(),
      name: dto.name,
      description: dto.description,
      image: imageUrl,
      sortOrder: dto.sortOrder ?? categories.length + 1,
      isActive: dto.isActive ?? true,
      requiresKitchen: dto.requiresKitchen ?? true,
      createdAt: now,
      updatedAt: now,
    };
```

- [ ] **Step 2: Persist `requiresKitchen` in `updateCategory`**

In the `updateCategory` method, the existing code merges `dto` fields into the category. Verify that the spread/merge pattern already handles new fields. If it uses explicit field assignment, add:

```typescript
if (dto.requiresKitchen !== undefined) {
  updatedCategory.requiresKitchen = dto.requiresKitchen;
}
```

- [ ] **Step 3: Persist `requiresKitchen` in `createItem`**

In the `createItem` method, add `requiresKitchen` to the `newItem` object (around line 593-611):

Change:
```typescript
    const newItem: MenuItem = {
      id: uuidv4(),
      name: dto.name,
      description: dto.description,
      price: dto.price,
      image: imageUrl,
      categoryId: dto.categoryId,
      isAvailable: dto.isAvailable ?? true,
      isVegetarian: dto.isVegetarian,
      isVegan: dto.isVegan,
      isGlutenFree: dto.isGlutenFree,
      preparationTime: dto.preparationTime,
```

To:
```typescript
    const newItem: MenuItem = {
      id: uuidv4(),
      name: dto.name,
      description: dto.description,
      price: dto.price,
      image: imageUrl,
      categoryId: dto.categoryId,
      isAvailable: dto.isAvailable ?? true,
      isVegetarian: dto.isVegetarian,
      isVegan: dto.isVegan,
      isGlutenFree: dto.isGlutenFree,
      requiresKitchen: dto.requiresKitchen,
      preparationTime: dto.preparationTime,
```

- [ ] **Step 4: Persist `requiresKitchen` in `updateItem`**

Same pattern as `updateCategory` — verify the merge handles it or add explicit field assignment.

- [ ] **Step 5: Commit**

```bash
git add apps/api/src/modules/menu/menu.service.ts
git commit -m "feat: persist requiresKitchen in menu CRUD operations"
```

---

### Task 3: Backend — Auto-mark non-kitchen items as `ready` at order creation

**Files:**
- Modify: `apps/api/src/modules/order/order.service.ts:280-301` (createOrder item initialization)

- [ ] **Step 1: Build a category `requiresKitchen` lookup**

In `apps/api/src/modules/order/order.service.ts`, inside `createOrder`, the menu is already fetched at line 281 for category routing. After the `itemCategoryMap` loop (line 283-285), add a lookup for `requiresKitchen`:

```typescript
    // Build category lookup for station routing (getMenu is cached, no extra DB hit)
    const menuForCategories = await this.menuService.getMenu(businessId);
    const itemCategoryMap = new Map<string, string>();
    const categoryRequiresKitchenMap = new Map<string, boolean>();
    for (const cat of menuForCategories.categories) {
      categoryRequiresKitchenMap.set(cat.id, cat.requiresKitchen ?? true);
    }
    const menuItemRequiresKitchenMap = new Map<string, boolean | null | undefined>();
    for (const mi of menuForCategories.items) {
      itemCategoryMap.set(mi.id, mi.categoryId);
      menuItemRequiresKitchenMap.set(mi.id, mi.requiresKitchen);
    }
```

- [ ] **Step 2: Resolve `requiresKitchen` per order item and set initial status**

Change the `orderItems` mapping (lines 291-301):

From:
```typescript
    const orderItems: OrderItem[] = dto.items.map((item) => ({
      id: uuidv4(),
      menuItemId: item.menuItemId,
      name: item.name,
      quantity: item.quantity,
      basePrice: item.basePrice,
      totalPrice: this.calculateItemTotal(item),
      modifiers: item.modifiers,
      status: 'pending' as const,
      categoryId: itemCategoryMap.get(item.menuItemId),
    }));
```

To:
```typescript
    const orderItems: OrderItem[] = dto.items.map((item) => {
      const categoryId = itemCategoryMap.get(item.menuItemId);
      const itemRequiresKitchen = menuItemRequiresKitchenMap.get(item.menuItemId);
      const categoryRequiresKitchen = categoryId
        ? categoryRequiresKitchenMap.get(categoryId)
        : true;
      const requiresKitchen = itemRequiresKitchen ?? categoryRequiresKitchen ?? true;

      return {
        id: uuidv4(),
        menuItemId: item.menuItemId,
        name: item.name,
        quantity: item.quantity,
        basePrice: item.basePrice,
        totalPrice: this.calculateItemTotal(item),
        modifiers: item.modifiers,
        status: (requiresKitchen ? 'pending' : 'ready') as OrderItem['status'],
        categoryId,
      };
    });
```

- [ ] **Step 3: Verify `deriveOrderStatus` handles the mixed case**

Read `deriveOrderStatus` (lines 234-258). It checks:
- `allReadyOrServed` → returns `'ready'`
- `anyPreparing` → returns `'preparing'`

When all items are non-kitchen (all `ready`), `allReadyOrServed` is true → order status would try to derive `'ready'`. But `currentOrderStatus` is `'active'` at creation, and the check is `currentOrderStatus !== 'ready'`, so it returns `'ready'`. However, `deriveOrderStatus` is only called during status updates, NOT at creation time. The order is created with `status: 'active'`.

This means for an all-non-kitchen order, the order will be `active` with all items `ready`. This is acceptable — the order naturally transitions to `ready` on the next status derivation (e.g., when fetched by KDS or any status update). No change needed.

- [ ] **Step 4: Commit**

```bash
git add apps/api/src/modules/order/order.service.ts
git commit -m "feat: auto-mark non-kitchen items as ready at order creation"
```

---

### Task 4: Frontend — Add `requiresKitchen` to type definitions

**Files:**
- Modify: `frontend/src/lib/types/menu.ts:2-11` (MenuCategory)
- Modify: `frontend/src/lib/types/menu.ts:29-56` (MenuItem)
- Modify: `frontend/src/lib/types/pos.ts:20-40` (POSMenuItem)

- [ ] **Step 1: Add to `MenuCategory` type**

In `frontend/src/lib/types/menu.ts`, add after `isActive`:

```typescript
export interface MenuCategory {
	id: string;
	name: string;
	description?: string;
	image?: string;
	sortOrder: number;
	isActive: boolean;
	requiresKitchen?: boolean;
	createdAt: string;
	updatedAt: string;
}
```

- [ ] **Step 2: Add to `MenuItem` type**

In the same file, add after `isGlutenFree`:

```typescript
	requiresKitchen?: boolean | null;
```

- [ ] **Step 3: Add to `POSMenuItem` type**

In `frontend/src/lib/types/pos.ts`, add to the `POSMenuItem` interface after `preparationTime`:

```typescript
	requiresKitchen: boolean;
```

Note: this is a resolved boolean (not nullable) because the POS load function resolves it.

- [ ] **Step 4: Commit**

```bash
git add frontend/src/lib/types/menu.ts frontend/src/lib/types/pos.ts
git commit -m "feat: add requiresKitchen to frontend menu and POS types"
```

---

### Task 5: Frontend — Resolve `requiresKitchen` in POS load function

**Files:**
- Modify: `frontend/src/routes/(protected)/[business]/[slug]/pos/new-order/+page.ts:25-78`

- [ ] **Step 1: Build category lookup and resolve per item**

In `frontend/src/routes/(protected)/[business]/[slug]/pos/new-order/+page.ts`, the load function transforms menu items at lines 43-78. Add a category lookup before the item mapping, and attach the resolved value.

Change the item mapping (lines 43-78) — add a `categoryMap` before it and include `requiresKitchen` in the mapped object:

```typescript
    // Build category requiresKitchen lookup
    const categoryMap = new Map<string, boolean>();
    for (const cat of menuData.categories) {
      categoryMap.set(cat.id, cat.requiresKitchen ?? true);
    }

    // Transform menu items
    const menuItems = menuData.items
      .filter(item => item.isAvailable)
      .sort((a, b) => a.sortOrder - b.sortOrder)
      .map(item => ({
        id: item.id,
        menuItemId: item.id,
        categoryId: item.categoryId,
        name: item.name,
        description: item.description,
        price: item.price,
        image: item.image || '',
        available: item.isAvailable,
        isVegetarian: item.isVegetarian,
        isVegan: item.isVegan,
        isGlutenFree: item.isGlutenFree,
        preparationTime: item.preparationTime,
        requiresKitchen: item.requiresKitchen ?? categoryMap.get(item.categoryId) ?? true,
        modifiers: item.modifiers ? {
          sizes: item.modifiers.sizes?.map(s => ({
            id: s.id,
            name: s.name,
            price: s.price
          })),
          spiceLevels: item.modifiers.spiceLevels?.map(s => ({
            id: s.id,
            name: s.name,
            price: s.price
          })),
          preparation: item.modifiers.preparation,
          addOns: item.modifiers.addOns?.map(a => ({
            id: a.id,
            name: a.name,
            price: a.price
          })),
          removals: item.modifiers.removals
        } : undefined
      }));
```

- [ ] **Step 2: Commit**

```bash
git add frontend/src/routes/\(protected\)/\[business\]/\[slug\]/pos/new-order/+page.ts
git commit -m "feat: resolve requiresKitchen in POS load function"
```

---

### Task 6: Frontend — Show "Instant" badge on POS MenuItemCard

**Files:**
- Modify: `frontend/src/lib/components/pos/MenuItemCard.svelte`

- [ ] **Step 1: Add `requiresKitchen` to the component's `MenuItem` interface**

In `frontend/src/lib/components/pos/MenuItemCard.svelte`, update the `MenuItem` interface (lines 8-22):

```typescript
	export interface MenuItem {
		id: string | number;
		name: string;
		price: number;
		image: string;
		available: boolean;
		requiresKitchen?: boolean;
		modifiers?: {
			sizes?: { name: string; price: number }[];
			spiceLevels?: { name: string; price: number }[];
			milkTypes?: { name: string; price: number }[];
			preparation?: string[];
			addOns?: { name: string; price: number }[];
			removals?: string[];
		};
	}
```

- [ ] **Step 2: Add import for the lightning bolt icon**

Update the icon import (line 5):

```typescript
	import { IconPlus, IconMinus, IconBolt } from '@tabler/icons-svelte';
```

- [ ] **Step 3: Add "Instant" badge to the mobile layout**

In the mobile card (lines 37-77), add the badge inside the image container, after the N/A badge block (around line 58):

```svelte
		{#if item.available && item.requiresKitchen === false}
			<Badge
				class="absolute bottom-0.5 left-0.5 text-[9px] px-1 py-0 bg-amber-500 text-white"
			>
				<IconBolt class="h-2.5 w-2.5 mr-0.5" />Instant
			</Badge>
		{/if}
```

- [ ] **Step 4: Add "Instant" badge to the desktop layout**

In the desktop card (lines 80-131), add the badge inside the image container, after the cart quantity badge (around line 100):

```svelte
			{#if item.available && item.requiresKitchen === false}
				<Badge
					class="absolute top-2 left-2 text-xs bg-amber-500 text-white"
				>
					<IconBolt class="h-3 w-3 mr-0.5" />Instant
				</Badge>
			{/if}
```

- [ ] **Step 5: Commit**

```bash
git add frontend/src/lib/components/pos/MenuItemCard.svelte
git commit -m "feat: show Instant badge on non-kitchen items in POS"
```

---

### Task 7: Frontend — Add `requiresKitchen` toggle to category form

**Files:**
- Modify: `frontend/src/routes/(protected)/[business]/[slug]/menu/categories/+page.svelte`

- [ ] **Step 1: Import Switch component**

Add to imports at the top of the script:

```typescript
import { Switch } from '$lib/components/ui/switch';
```

- [ ] **Step 2: Add `requiresKitchen` to form state**

The `newCategory` state (around line 81) uses an inline object. Update the initial state and reset:

Find `newCategory = { name: '', description: '' }` and change both occurrences (initialization and reset) to:

```typescript
newCategory = { name: '', description: '', requiresKitchen: true }
```

- [ ] **Step 3: Send `requiresKitchen` in the `addCategory` API call**

In the `addCategory` function (line 73-76), add the field:

```typescript
			const result = await createCategory(businessId, {
				name: newCategory.name.trim(),
				description: newCategory.description.trim() || undefined,
				requiresKitchen: newCategory.requiresKitchen
			});
```

- [ ] **Step 4: Add toggle to Add Category dialog**

In the Add Category dialog (lines 268-280), add after the description input:

```svelte
			<div class="grid gap-2">
				<label class="text-sm font-medium">Kitchen preparation</label>
				<div class="flex items-center gap-2">
					<Switch bind:checked={newCategory.requiresKitchen} />
					<span class="text-sm text-muted-foreground">
						{newCategory.requiresKitchen ? 'Items require kitchen preparation' : 'Items served instantly (skip kitchen)'}
					</span>
				</div>
			</div>
```

- [ ] **Step 5: Initialize `requiresKitchen` in edit dialog and send on save**

In `openEditDialog` (line 89-91), the `editingCategory` is spread from the category. The `requiresKitchen` field is already included via the spread. Verify that `saveCategory` sends all fields including `requiresKitchen`.

In the `saveCategory` function, ensure the API call includes `requiresKitchen`:

```typescript
			const result = await updateCategoryApi(businessId, editingCategory.id, {
				name: editingCategory.name,
				description: editingCategory.description,
				requiresKitchen: editingCategory.requiresKitchen
			});
```

- [ ] **Step 6: Add toggle to Edit Category dialog**

In the Edit Category dialog (lines 302-319), add after the description input:

```svelte
				<div class="grid gap-2">
					<label class="text-sm font-medium">Kitchen preparation</label>
					<div class="flex items-center gap-2">
						<Switch bind:checked={editingCategory.requiresKitchen} />
						<span class="text-sm text-muted-foreground">
							{editingCategory.requiresKitchen ? 'Items require kitchen preparation' : 'Items served instantly (skip kitchen)'}
						</span>
					</div>
				</div>
```

- [ ] **Step 7: Commit**

```bash
git add frontend/src/routes/\(protected\)/\[business\]/\[slug\]/menu/categories/+page.svelte
git commit -m "feat: add requiresKitchen toggle to category form"
```

---

### Task 8: Frontend — Add `requiresKitchen` select to menu item form

**Files:**
- Modify: `frontend/src/routes/(protected)/[business]/[slug]/menu/items/+page.svelte`

- [ ] **Step 1: Import Select component (if not already imported)**

Check existing imports. The file already imports `Select` from `$lib/components/ui/select` (used for category selector). No new import needed.

- [ ] **Step 2: Add form state variable**

Add near the other form state variables (around line 145-157):

```typescript
let formRequiresKitchen: boolean | null = $state(null);
```

- [ ] **Step 3: Initialize in `openAddDialog`**

In `openAddDialog` (lines 145-157), add:

```typescript
		formRequiresKitchen = null; // inherit from category
```

- [ ] **Step 4: Initialize in `openEditDialog`**

In `openEditDialog` (lines 159-180), add:

```typescript
		formRequiresKitchen = item.requiresKitchen ?? null;
```

- [ ] **Step 5: Send in `addMenuItem` API call**

In `addMenuItem` (lines 190-201), add `requiresKitchen` to the payload:

```typescript
			const result = await createMenuItem(businessId, {
				name: formName,
				description: formDescription || undefined,
				price: parseFloat(formPrice),
				categoryId: formCategory,
				isAvailable: formAvailable,
				image: formImage || undefined,
				isVegetarian: formIsVegetarian,
				requiresKitchen: formRequiresKitchen,
				ingredients: formIngredients.length > 0
					? formIngredients.map((i) => ({ inventoryItemId: i.inventoryItemId, quantityUsed: i.quantityUsed, unit: i.unit }))
					: undefined
			});
```

- [ ] **Step 6: Send in `updateItem` API call**

In `updateItem` (lines 219-228), add `requiresKitchen` to the payload:

```typescript
			const result = await updateMenuItem(businessId, editingItem.id, {
				name: formName,
				description: formDescription || undefined,
				price: parseFloat(formPrice),
				categoryId: formCategory,
				isAvailable: formAvailable,
				image: formImage || undefined,
				isVegetarian: formIsVegetarian,
				requiresKitchen: formRequiresKitchen,
				ingredients: formIngredients.map((i) => ({ inventoryItemId: i.inventoryItemId, quantityUsed: i.quantityUsed, unit: i.unit }))
			});
```

- [ ] **Step 7: Add select to Add Item dialog**

In the Add Item dialog (lines 693-802), add after the Vegetarian checkbox block (after line 787):

```svelte
			<div class="grid grid-cols-4 items-center gap-4">
				<!-- svelte-ignore a11y_label_has_associated_control -->
				<label class="text-right">Kitchen prep</label>
				<div class="col-span-3">
					<Select.Root type="single" value={formRequiresKitchen === null ? 'inherit' : formRequiresKitchen ? 'yes' : 'no'} onValueChange={(v) => { formRequiresKitchen = v === 'inherit' ? null : v === 'yes'; }}>
						<Select.Trigger class="w-full">
							{formRequiresKitchen === null ? 'Use category default' : formRequiresKitchen ? 'Yes' : 'No (instant)'}
						</Select.Trigger>
						<Select.Content>
							<Select.Item value="inherit">Use category default</Select.Item>
							<Select.Item value="yes">Yes</Select.Item>
							<Select.Item value="no">No (instant)</Select.Item>
						</Select.Content>
					</Select.Root>
				</div>
			</div>
```

- [ ] **Step 8: Add select to Edit Item dialog**

Add the identical select block to the Edit Item dialog (after the Vegetarian checkbox, same markup as Step 7).

- [ ] **Step 9: Commit**

```bash
git add frontend/src/routes/\(protected\)/\[business\]/\[slug\]/menu/items/+page.svelte
git commit -m "feat: add requiresKitchen select to menu item form"
```

---

### Task 9: Smoke test the full flow

- [ ] **Step 1: Start backend and frontend**

```bash
cd apps/api && npm run start:dev &
cd frontend && npm run dev &
```

- [ ] **Step 2: Test category creation**

1. Go to Menu > Categories
2. Create a category "Beverages" with "Kitchen preparation" toggled OFF
3. Verify the API call includes `requiresKitchen: false`
4. Create a category "Main Course" with toggle ON (default)

- [ ] **Step 3: Test item creation with category inheritance**

1. Go to Menu > Items
2. Add "Chai" to "Beverages" with Kitchen prep = "Use category default"
3. Add "Espresso" to "Beverages" with Kitchen prep = "Yes" (override)
4. Add "Biryani" to "Main Course" with Kitchen prep = "Use category default"

- [ ] **Step 4: Test POS display**

1. Go to POS > New Order
2. Verify "Chai" shows an "Instant" badge
3. Verify "Espresso" does NOT show the badge (overrides category)
4. Verify "Biryani" does NOT show the badge

- [ ] **Step 5: Test order creation**

1. Add Chai + Biryani to cart and submit
2. Check the created order in the database/API response
3. Verify Chai item has `status: 'ready'`
4. Verify Biryani item has `status: 'pending'`

- [ ] **Step 6: Test kitchen display**

1. Go to Kitchen Display
2. Verify the order shows only Biryani, not Chai
3. Verify the order for an all-non-kitchen order (only Chai) either doesn't appear or shows as ready

- [ ] **Step 7: Commit any fixes from smoke testing**

```bash
git add -A
git commit -m "fix: address issues found during skip-kitchen smoke test"
```
