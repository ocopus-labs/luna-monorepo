# Multi-Station KDS Implementation Plan

> **For Claude:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task.

**Goal:** Route order items to specific kitchen stations based on menu category, with per-station KDS views and cross-station coordination.

**Architecture:** New `KitchenStation` Prisma model with exclusive category assignment. Order items get a `categoryId` field stamped at creation time. KDS page filters items by station's categoryIds. Per-station "ALL READY" uses existing `bulkUpdateItemStatuses`.

**Tech Stack:** NestJS 11, Prisma, PostgreSQL, SvelteKit 2, Svelte 5

**Design doc:** `docs/plans/2026-04-01-multi-station-kds-design.md`

---

## Task 1: Add categoryId to OrderItem + stamp on creation

**Files:**
- Modify: `apps/api/src/modules/order/interfaces/order.interface.ts`
- Modify: `apps/api/src/modules/order/order.service.ts` (createOrder, ~line 284)
- Modify: `frontend/src/lib/api/order.ts` (OrderItem interface)

**Step 1: Add `categoryId` to OrderItem interface**

In `apps/api/src/modules/order/interfaces/order.interface.ts`, add to `OrderItem`:
```typescript
  categoryId?: string;
```

In `frontend/src/lib/api/order.ts`, add the same to the `OrderItem` interface.

**Step 2: Stamp categoryId during order creation**

In `apps/api/src/modules/order/order.service.ts`, the `validateItemPrices` method (around line 83-183) already loads the menu and builds a `menuItemMap`. The `createOrder` method calls it at line 278.

Change the approach: make `validateItemPrices` return the menu item map so `createOrder` can use it. OR simpler: load the menu once before building orderItems and look up categoryId.

In `createOrder`, after `validateItemPrices` (line 278), the menu is already validated. Add a menu lookup before the orderItems map:

```typescript
// Load menu to get categoryIds for station routing
const menuData = await this.menuService.getMenu(businessId);
const menuItemCategoryMap = new Map<string, string>();
for (const category of menuData.categories) {
  for (const item of category.items) {
    menuItemCategoryMap.set(item.id, category.id);
  }
}
```

Then in the `orderItems` map (line 284-293), add:
```typescript
categoryId: menuItemCategoryMap.get(item.menuItemId),
```

Do the same in the customer-order service (`src/modules/customer-order/customer-order.service.ts`) where QR orders are created.

**Step 3: Commit**
```bash
git add apps/api/src/modules/order/ apps/api/src/modules/customer-order/ frontend/src/lib/api/order.ts
git commit -m "feat: stamp categoryId on order items for station routing"
```

---

## Task 2: KitchenStation Prisma model + migration

**Files:**
- Modify: `apps/api/prisma/schema.prisma`

**Step 1: Add KitchenStation model**

```prisma
model KitchenStation {
  id           String     @id @default(uuid())
  restaurantId String     @map("restaurant_id")
  name         String
  displayColor String     @default("#6366f1") @map("display_color")
  categoryIds  String[]   @default([]) @map("category_ids")
  sortOrder    Int        @default(0) @map("sort_order")
  isActive     Boolean    @default(true) @map("is_active")
  createdAt    DateTime   @default(now()) @map("created_at")
  updatedAt    DateTime   @updatedAt @map("updated_at")

  restaurant Restaurant @relation(fields: [restaurantId], references: [id], onDelete: Cascade)

  @@unique([restaurantId, name])
  @@index([restaurantId, isActive])
  @@map("kitchen_stations")
}
```

Add `kitchenStations KitchenStation[]` to the Restaurant model.

**Step 2: Generate Prisma client**
```bash
cd apps/api && npx prisma generate
```

**Step 3: Commit**
```bash
git add apps/api/prisma/
git commit -m "feat: add KitchenStation schema"
```

---

## Task 3: Kitchen Station backend module — CRUD

**Files:**
- Create: `apps/api/src/modules/kitchen-station/interfaces/kitchen-station.interface.ts`
- Create: `apps/api/src/modules/kitchen-station/dto/create-station.dto.ts`
- Create: `apps/api/src/modules/kitchen-station/dto/update-station.dto.ts`
- Create: `apps/api/src/modules/kitchen-station/dto/index.ts`
- Create: `apps/api/src/modules/kitchen-station/kitchen-station.service.ts`
- Create: `apps/api/src/modules/kitchen-station/kitchen-station.controller.ts`
- Create: `apps/api/src/modules/kitchen-station/kitchen-station.module.ts`
- Create: `apps/api/src/modules/kitchen-station/index.ts`
- Modify: `apps/api/src/app.module.ts`

**Step 1: Create interfaces**

```typescript
// interfaces/kitchen-station.interface.ts
export interface KitchenStation {
  id: string;
  restaurantId: string;
  name: string;
  displayColor: string;
  categoryIds: string[];
  sortOrder: number;
  isActive: boolean;
  createdAt: Date;
  updatedAt: Date;
}
```

**Step 2: Create DTOs**

```typescript
// dto/create-station.dto.ts
import { IsString, IsOptional, IsArray, IsNumber, MaxLength, Min } from 'class-validator';

export class CreateStationDto {
  @IsString()
  @MaxLength(50)
  name: string;

  @IsOptional()
  @IsString()
  @MaxLength(7)
  displayColor?: string;

  @IsArray()
  @IsString({ each: true })
  categoryIds: string[];

  @IsOptional()
  @IsNumber()
  @Min(0)
  sortOrder?: number;
}
```

```typescript
// dto/update-station.dto.ts
import { IsString, IsOptional, IsArray, IsNumber, IsBoolean, MaxLength, Min } from 'class-validator';

export class UpdateStationDto {
  @IsOptional()
  @IsString()
  @MaxLength(50)
  name?: string;

  @IsOptional()
  @IsString()
  @MaxLength(7)
  displayColor?: string;

  @IsOptional()
  @IsArray()
  @IsString({ each: true })
  categoryIds?: string[];

  @IsOptional()
  @IsNumber()
  @Min(0)
  sortOrder?: number;

  @IsOptional()
  @IsBoolean()
  isActive?: boolean;
}
```

**Step 3: Create service**

Key method: `create` and `update` must validate exclusive category assignment:

```typescript
private async validateExclusiveCategories(
  restaurantId: string,
  categoryIds: string[],
  excludeStationId?: string,
) {
  if (categoryIds.length === 0) return;

  const existingStations = await this.prisma.kitchenStation.findMany({
    where: {
      restaurantId,
      isActive: true,
      ...(excludeStationId ? { id: { not: excludeStationId } } : {}),
    },
    select: { id: true, name: true, categoryIds: true },
  });

  for (const station of existingStations) {
    const overlap = categoryIds.filter((id) => station.categoryIds.includes(id));
    if (overlap.length > 0) {
      throw new ConflictException(
        `Categories already assigned to station "${station.name}": ${overlap.join(', ')}`,
      );
    }
  }
}
```

Full service methods: `create`, `findAll`, `findById`, `update`, `delete` (soft-delete via isActive=false), `getUnassignedCategories` (compares menu categories against all station categoryIds).

**Step 4: Create controller**

Endpoints under `business/:businessId/kitchen-stations`:
- `GET /` — list active stations
- `POST /` — create (Manager+)
- `PATCH /:stationId` — update (Manager+)
- `DELETE /:stationId` — soft-delete (Manager+)
- `GET /unassigned-categories` — list unassigned categories

Feature gate: `@RequireFeature('kitchenDisplay')` on the controller (PRO plan).

Check if `@RequireFeature` decorator exists — search for it. If it does, use it. If not, skip the gate for now.

**Step 5: Create module, barrel, register in AppModule**

**Step 6: Commit**
```bash
git add apps/api/src/modules/kitchen-station/ apps/api/src/app.module.ts
git commit -m "feat: add kitchen station module with CRUD and exclusive category validation"
```

---

## Task 4: Modify getActiveOrders for station filtering

**Files:**
- Modify: `apps/api/src/modules/order/order.service.ts` (getActiveOrders)
- Modify: `apps/api/src/modules/order/order.controller.ts` (add stationId query param)
- Modify: `apps/api/src/modules/order/order.module.ts` (import KitchenStationModule if needed)

**Step 1: Add stationId parameter to getActiveOrders**

```typescript
async getActiveOrders(businessId: string, stationId?: string) {
  const orders = await this.prisma.order.findMany({
    where: {
      restaurantId: businessId,
      status: { in: ['active', 'preparing', 'ready', 'serving', 'pending_approval'] },
      deletedAt: null,
    },
    orderBy: { createdAt: 'desc' },
    include: {
      table: true,
      staff: { select: { id: true, name: true, email: true } },
    },
  });

  if (!stationId) {
    return { orders };
  }

  // Look up station's categoryIds
  const station = await this.prisma.kitchenStation.findFirst({
    where: { id: stationId, restaurantId: businessId, isActive: true },
  });

  if (!station) {
    return { orders: [] };
  }

  // Filter orders to only include items matching station categories
  const filteredOrders = orders
    .map((order) => {
      const items = order.items as unknown as any[];
      const stationItems = items.filter(
        (item: any) => item.categoryId && station.categoryIds.includes(item.categoryId),
      );
      if (stationItems.length === 0) return null;

      // Calculate other stations' remaining items
      const otherItems = items.filter(
        (item: any) =>
          item.status !== 'cancelled' &&
          item.status !== 'served' &&
          (!item.categoryId || !station.categoryIds.includes(item.categoryId)),
      );

      return {
        ...order,
        items: stationItems,
        _stationMeta: {
          stationItems: stationItems.length,
          otherPendingItems: otherItems.length,
        },
      };
    })
    .filter(Boolean);

  return { orders: filteredOrders };
}
```

**Step 2: Add query param to controller**

In the `getActiveOrders` controller method, add `@Query('stationId') stationId?: string` and pass it through.

**Step 3: Commit**
```bash
git add apps/api/src/modules/order/
git commit -m "feat: add station filtering to getActiveOrders"
```

---

## Task 5: Frontend API + station settings page

**Files:**
- Create: `frontend/src/lib/api/kitchen-station.ts`
- Modify: `frontend/src/lib/api/index.ts`
- Create: `frontend/src/routes/(protected)/[business]/[slug]/settings/kitchen-stations/+page.ts`
- Create: `frontend/src/routes/(protected)/[business]/[slug]/settings/kitchen-stations/+page.svelte`
- Modify: `frontend/src/lib/constants/sidebar-data.ts`

**Step 1: Create API client**

```typescript
// frontend/src/lib/api/kitchen-station.ts
import { createApiClient, getApiClient } from './client';

export interface KitchenStation {
  id: string;
  restaurantId: string;
  name: string;
  displayColor: string;
  categoryIds: string[];
  sortOrder: number;
  isActive: boolean;
}

type FetchOption = { fetch?: typeof fetch };

export async function getKitchenStations(businessId: string, options?: FetchOption) {
  const api = options?.fetch ? createApiClient({ fetch: options.fetch }) : getApiClient();
  return api.get<{ stations: KitchenStation[] }>(`/business/${businessId}/kitchen-stations`);
}

export async function createKitchenStation(businessId: string, data: { name: string; displayColor?: string; categoryIds: string[]; sortOrder?: number }, options?: FetchOption) {
  const api = options?.fetch ? createApiClient({ fetch: options.fetch }) : getApiClient();
  return api.post(`/business/${businessId}/kitchen-stations`, data);
}

export async function updateKitchenStation(businessId: string, stationId: string, data: Partial<{ name: string; displayColor: string; categoryIds: string[]; sortOrder: number; isActive: boolean }>, options?: FetchOption) {
  const api = options?.fetch ? createApiClient({ fetch: options.fetch }) : getApiClient();
  return api.patch(`/business/${businessId}/kitchen-stations/${stationId}`, data);
}

export async function deleteKitchenStation(businessId: string, stationId: string, options?: FetchOption) {
  const api = options?.fetch ? createApiClient({ fetch: options.fetch }) : getApiClient();
  return api.delete(`/business/${businessId}/kitchen-stations/${stationId}`);
}

export async function getUnassignedCategories(businessId: string, options?: FetchOption) {
  const api = options?.fetch ? createApiClient({ fetch: options.fetch }) : getApiClient();
  return api.get<{ categories: { id: string; name: string }[] }>(`/business/${businessId}/kitchen-stations/unassigned-categories`);
}
```

**Step 2: Create settings page**

Page with:
- List of stations with color dot, name, assigned category count
- "Add Station" button opening a dialog
- Edit/delete actions per station
- Category assignment via checkboxes (only shows categories not assigned to other stations + this station's current categories)
- Warning banner if unassigned categories exist

**Step 3: Add sidebar sub-item**

In `sidebar-data.ts`, under the "Settings" nav item, add:
```typescript
{ title: 'Kitchen Stations', url: '/[business]/[slug]/settings/kitchen-stations' }
```

**Step 4: Commit**
```bash
git add frontend/src/lib/api/kitchen-station.ts frontend/src/lib/api/index.ts frontend/src/routes/.../kitchen-stations/ frontend/src/lib/constants/sidebar-data.ts
git commit -m "feat: add kitchen station settings page with category assignment"
```

---

## Task 6: Modify KDS page for multi-station support

**Files:**
- Modify: `frontend/src/routes/(protected)/[business]/[slug]/kitchen-display/orders/+page.ts`
- Modify: `frontend/src/routes/(protected)/[business]/[slug]/kitchen-display/orders/+page.svelte`
- Modify: `frontend/src/lib/api/order.ts` (update getActiveOrders to accept stationId)

**Step 1: Update API function**

In `frontend/src/lib/api/order.ts`, update `getActiveOrders`:
```typescript
export async function getActiveOrders(
  businessId: string,
  options?: FetchOption & { stationId?: string }
): Promise<{ orders: Order[] }> {
  const api = options?.fetch ? createApiClient({ fetch: options.fetch }) : getApiClient();
  const query = options?.stationId ? `?stationId=${options.stationId}` : '';
  return api.get(`/business/${businessId}/orders/active${query}`);
}
```

**Step 2: Update page loader**

Add `stationId` from URL search params:
```typescript
export const load: PageLoad = async ({ parent, fetch, depends, url }) => {
  depends('app:orders');
  const parentData = await parent();
  const businessId = parentData.businessId;
  const stationId = url.searchParams.get('stationId') || undefined;

  // Load stations and orders in parallel
  const [ordersResult, stationsResult] = await Promise.all([
    getActiveOrders(businessId, { fetch, stationId }).catch(() => ({ orders: [] })),
    getKitchenStations(businessId, { fetch }).catch(() => ({ stations: [] })),
  ]);

  return {
    ...parentData,
    orders: ordersResult.orders,
    stations: stationsResult.stations,
    currentStationId: stationId || null,
    ordersError: null,
  };
};
```

**Step 3: Add station selector to KDS page**

At the top of the KDS page (in the header area), add a station selector:
```svelte
<select bind:value={selectedStationId} onchange={handleStationChange}>
  <option value="">All Stations</option>
  {#each data.stations as station}
    <option value={station.id}>{station.name}</option>
  {/each}
</select>
```

When changed, navigate with `goto(`?stationId=${id}`)` or use URL search params.

**Step 4: Modify "ALL READY" / "Complete Order" behavior**

When a station is selected:
- "ALL READY" should call `bulkUpdateItemStatuses` with only the visible (station-filtered) item IDs, setting them to 'ready'
- Do NOT call `completeOrder` — other stations may still have pending items
- Show cross-station indicator: "Waiting on other stations ({n} items)"

When no station is selected (All Stations mode):
- Keep existing behavior — "Complete Order" marks everything done

```svelte
{#if currentStationId}
  <Button onclick={() => markStationItemsReady(order)}>
    Station Items Ready
  </Button>
  {#if order._stationMeta?.otherPendingItems > 0}
    <p class="text-xs text-muted-foreground">
      Waiting on other stations ({order._stationMeta.otherPendingItems} items)
    </p>
  {/if}
{:else}
  <!-- existing Complete Order button -->
{/if}
```

**Step 5: Commit**
```bash
git add frontend/src/routes/.../kitchen-display/ frontend/src/lib/api/order.ts
git commit -m "feat: add multi-station KDS with station selector and per-station ready"
```

---

## Task Summary

| Task | Description | Scope |
|------|-------------|-------|
| 1 | Stamp categoryId on order items | Backend + Frontend types |
| 2 | KitchenStation Prisma model | Schema |
| 3 | Kitchen Station CRUD module | Backend module |
| 4 | Station filtering in getActiveOrders | Backend |
| 5 | Station settings page + API | Frontend |
| 6 | KDS multi-station UI | Frontend |
