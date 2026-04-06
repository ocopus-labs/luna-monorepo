# POS Layout Customization

Managers can customize the POS screen by reordering tabs, creating custom item groups, defining combo bundles with special pricing, and staff can mark personal favorites for quick access.

## Tab Bar

The existing category tab bar becomes a unified tab bar mixing regular categories and custom groups in any order.

- Each tab is either `type: 'category'` (linked to a menu category) or `type: 'group'` (hand-picked items from any category).
- Managers drag-to-reorder tabs. The order is stored as `posLayout` on the business.
- "All Items" always stays first (pinned, not removable).
- A personal "Favorites" tab auto-appears for each staff member right after "All Items", only if they have at least one favorite. Other staff don't see it.

### Tab Layout Data

Stored as a `posLayout` JSON field on the `MenuItem` (Menu) Prisma model alongside the existing `categories` JSON:

```typescript
interface POSLayout {
  tabs: POSTab[];
}

interface POSTab {
  id: string;
  type: 'category' | 'group';
  referenceId: string; // category.id or group.id
  sortOrder: number;
}
```

When `posLayout` is null (no customization), the POS falls back to the current behavior: show all active categories sorted by their `sortOrder`.

## Custom Groups

A custom group is a virtual collection of hand-picked items from any category.

### Group Data

Stored in the menu JSON as a new `groups` array in `MenuData`:

```typescript
interface MenuGroup {
  id: string;
  name: string;           // e.g., "Bestsellers", "Morning Menu"
  description?: string;
  icon?: string;           // optional tab icon identifier
  color?: string;          // optional tab accent color (hex)
  itemIds: string[];       // references to MenuItem IDs
  sortOrder: number;
  isActive: boolean;
  createdAt: string;
  updatedAt: string;
}
```

Updated `MenuData`:
```typescript
interface MenuData {
  categories: MenuCategory[];
  items: MenuItem[];
  modifierGroups: ModifierGroup[];
  groups: MenuGroup[];       // NEW
}
```

### Group Management

- Any role with menu management permissions can create/edit/delete groups.
- Groups are managed via a new "Groups" tab in the Menu management section (alongside Categories, Items, Modifiers).
- Creating a group: name + pick items from the full menu (searchable multi-select).
- Groups appear as tabs in the POS tab bar. Managers add them to the layout via a "Manage Tabs" UI.

## Combos with Bundle Pricing

A combo is a special menu item with a fixed set of components and a flat bundle price.

### Combo Data

Combos are stored as regular `MenuItem` entries with additional combo-specific fields:

```typescript
// Extended MenuItem for combos
interface MenuItem {
  // ... existing fields ...
  isCombo?: boolean;             // true for combo items
  comboComponents?: ComboComponent[];
  // price field holds the bundle price (not derived from components)
}

interface ComboComponent {
  menuItemId: string;
  name: string;                  // denormalized for display
  quantity: number;              // e.g., 2x Roti in a combo
}
```

### Combo Behavior

- Combos live inside a category or a custom group (assigned via `categoryId` like any item).
- When added to cart, a combo appears as a **single line item** with the bundle price.
- Component items are listed as a description (e.g., "Biryani + Chai") but cannot be removed or customized individually.
- Kitchen processing: `requiresKitchen` resolves on the combo item itself, not on individual components. If the combo requires kitchen, the entire combo goes to KDS as one item.
- Inventory deduction: when the order completes, inventory is deducted for each component item's ingredients, not for the combo itself.

### Combo Management

- Combos are created in the Menu > Items section with a "This is a combo" toggle.
- When toggled on, a component picker appears: search and add items with quantities.
- The price field becomes the bundle price (manager enters manually).
- Combos show a special "Combo" badge on the POS item card.

## Staff Favorites

Each staff member can mark items as personal favorites for quick access.

### Favorite Storage

New Prisma model:

```prisma
model StaffFavorite {
  id           String   @id @default(uuid())
  userId       String
  restaurantId String
  menuItemId   String
  createdAt    DateTime @default(now())

  @@unique([userId, restaurantId, menuItemId])
  @@index([userId, restaurantId])
}
```

### Favorite Interaction

- **Adding**: Long-press (mobile) or right-click (desktop) on any item card in the POS grid opens a context menu with "Add to Favorites" / "Remove from Favorites".
- **Viewing**: The "Favorites" tab appears after "All Items" in the tab bar when the user has at least one favorite. It shows favorited items in the order they were added.
- **Syncing**: Favorites are fetched from the backend on POS load and cached client-side. Changes are synced immediately via API.
- **Offline**: Favorites are cached in IndexedDB alongside menu data. New favorites added offline are synced when connectivity returns.

## API Endpoints

### Groups
- `GET /business/:id/menu/groups` — list all groups
- `POST /business/:id/menu/groups` — create group
- `PATCH /business/:id/menu/groups/:groupId` — update group
- `DELETE /business/:id/menu/groups/:groupId` — delete group

### POS Layout
- `GET /business/:id/pos-layout` — get tab layout
- `PUT /business/:id/pos-layout` — save tab layout (full replace)

### Favorites
- `GET /business/:id/favorites` — get current user's favorites
- `POST /business/:id/favorites` — add favorite (body: `{ menuItemId }`)
- `DELETE /business/:id/favorites/:menuItemId` — remove favorite

### Combos
No new endpoints — combos use existing menu item CRUD with `isCombo: true` and `comboComponents` fields.

## POS Frontend Changes

### Tab Bar Component

Replace the current `MenuCategories` component with a new `POSTabBar` that renders tabs from the resolved layout:

1. Fetch `posLayout` alongside menu data in the POS load function.
2. If `posLayout` exists, render tabs in the configured order.
3. If null, fall back to current behavior (all active categories by sortOrder).
4. Prepend "All Items" (always first).
5. Inject "Favorites" tab after "All Items" if the user has favorites.

### Context Menu for Favorites

Add a long-press / right-click handler on `MenuItemCard`:
- On trigger, show a small popover with "Add to Favorites" or "Remove from Favorites".
- Optimistic UI: update the local favorites list immediately, sync to backend in background.

### Combo Item Card

When displaying a combo item, show:
- A "Combo" badge (similar to the "Instant" badge).
- Component items listed below the name in smaller text (e.g., "Biryani + Chai").
- Bundle price displayed as the main price.

### Manage Tabs UI (Manager)

A settings page or modal (accessible from the POS or Menu section) where managers can:
- See all available categories and groups.
- Drag to reorder the tab bar.
- Toggle visibility of individual tabs.

## Edge Cases

- **Deleted item in a group**: If a menu item referenced by a group is deleted, it's silently excluded from the group's display. The stale reference remains in `itemIds` until the group is next edited.
- **Deleted item in a combo**: If a component item is deleted, the combo becomes unavailable (`isAvailable: false`) and shows a warning in menu management.
- **No favorites**: The "Favorites" tab simply doesn't appear. No empty state needed.
- **Offline**: Tab layout and group data are cached alongside menu data in IndexedDB. Favorites are cached separately. Layout changes require connectivity (manager action, not time-critical).
- **Multi-business**: Layout, groups, and combos are per-business. Favorites are per-user-per-business.
