# Skip-Kitchen Items

Items like Chai, water, or packaged snacks that don't require kitchen preparation should bypass the kitchen display and be auto-marked as ready when an order is placed.

## Behavior

- Non-kitchen items are set to `ready` at order creation. Kitchen items follow the normal `pending` -> `preparing` -> `ready` flow.
- Mixed orders stay unified. The order status is derived from kitchen items only; non-kitchen items don't block completion.
- KDS never shows non-kitchen items. Kitchen staff only see items they need to prepare.
- POS shows a subtle "Instant" badge on non-kitchen item cards so staff knows.

## Data Model

### Category: `requiresKitchen` (boolean, default `true`)

Sets the default for all items in the category. A "Beverages" category set to `false` means all drinks skip kitchen unless an individual item overrides.

### MenuItem: `requiresKitchen` (boolean, nullable, default `null`)

When `null`, inherits from category. When explicitly `true` or `false`, overrides the category default.

### Resolution Logic

```
resolved = item.requiresKitchen ?? category.requiresKitchen ?? true
```

### Schema Changes (Prisma)

The menu is stored as JSON in the `Menu` model. The new fields are added to the JSON interfaces, not as Prisma columns.

**MenuCategory interface** — add:
```typescript
requiresKitchen?: boolean; // default true
```

**MenuItem interface** — add:
```typescript
requiresKitchen?: boolean | null; // null = inherit from category
```


## Backend Changes

### Order Creation (`order.service.ts`)

During item initialization (~line 291), after building each order item:

1. The order service already fetches menu items for price validation. Use the same data to resolve `requiresKitchen` (item field ?? category field ?? `true`).
2. If resolved to `false`, set item `status` to `'ready'` instead of `'pending'`.
3. If all items in the order are non-kitchen, the order auto-derives to `ready` immediately via existing `deriveOrderStatus`.

### Order Status Derivation (`deriveOrderStatus`)

No changes needed. The existing logic derives order status from item statuses. An order with some `ready` and some `pending` items correctly stays `active`.

### Active Orders Query

Already mostly handled by category-to-station mapping — items whose category isn't assigned to a station don't appear. For items that override their category default (e.g., `requiresKitchen: false` on an item in a kitchen category), the query should additionally exclude items with status `'ready'` that were created at the same time as the order (i.e., auto-ready at creation).

### Menu Service

The menu CRUD endpoints accept and persist the new `requiresKitchen` fields on both categories and items. No special validation beyond type checking.

## Frontend Changes

### POS — Menu Item Card

Add a small visual indicator (lightning bolt icon or "Instant" label) on `MenuItemCard.svelte` when the item's resolved `requiresKitchen` is `false`. The resolved value is computed in the `+page.ts` load function where menu data is transformed, using the same resolution logic.

### POS — Load Function (`+page.ts`)

When transforming menu items for POS display, compute and attach `requiresKitchen` to each `POSMenuItem`:

```typescript
requiresKitchen: item.requiresKitchen ?? category.requiresKitchen ?? true
```

This resolved value is used by both the badge display and the order creation payload.

### Menu Management — Category Form

Add a "Requires kitchen preparation" toggle (default on) to the category create/edit form.

### Menu Management — Item Form

Add a "Kitchen preparation" select with three options:
- "Use category default" (value: `null`)
- "Yes" (value: `true`)
- "No" (value: `false`)

### Kitchen Display

No changes. Non-kitchen items are excluded by station category filtering — items whose category isn't assigned to a station don't appear. Items that override their category (non-kitchen item in a kitchen category) arrive with status `ready` and are naturally filtered out of the pending/preparing views.

## Edge Cases

- **All items non-kitchen**: Order goes straight to `ready`. Staff can immediately process payment.
- **Category changed after order placed**: No effect. The item's initial status was set at order creation time.
- **Item overrides category**: An espresso machine drink in a "Beverages (no kitchen)" category can be set to `requiresKitchen: true` to route it to the barista station.
- **Offline order queuing**: The `skipKitchen` resolution happens server-side during order creation, not on the client. Offline-queued orders will get the correct status when synced.
