# P0 Critical Features Implementation Plan

> **For Claude:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task.

**Goal:** Implement four critical operational features: Order State Machine, Cancel Item with Reason, Table Transfer/Merge/Split, and Cash Drawer Management.

**Architecture:** Extend the existing Order module for features 1-3 (no new modules needed). Create a new CashDrawer module for feature 4 with Prisma schema changes. All changes are backend-only in this plan — frontend will be a follow-up.

**Tech Stack:** NestJS 11, Prisma, PostgreSQL, Socket.IO (WebSocket), class-validator DTOs

**Design doc:** `docs/plans/2026-04-01-p0-critical-features-design.md`

---

## Task 1: Order State Machine — Fix Item-Level Guard

**Files:**
- Modify: `apps/api/src/modules/order/order.service.ts:887-889` (updateItemStatus)
- Modify: `apps/api/src/modules/order/order.service.ts:950-952` (bulkUpdateItemStatuses)

**Step 1: Fix the item-level guard in `updateItemStatus`**

In `apps/api/src/modules/order/order.service.ts`, replace line 887-889:

```typescript
// OLD:
if (existing.status !== 'active') {
  throw new BadRequestException('Cannot modify a non-active order');
}

// NEW:
const modifiableStatuses = ['active', 'preparing', 'ready'];
if (!modifiableStatuses.includes(existing.status)) {
  throw new BadRequestException(
    `Cannot modify items on an order with status '${existing.status}'`,
  );
}
```

**Step 2: Apply same fix to `bulkUpdateItemStatuses`**

Same change at line 950-952.

**Step 3: Run existing tests**

Run: `cd apps/api && npx jest --testPathPattern=order --passWithNoTests`
Expected: All existing tests pass.

**Step 4: Commit**

```bash
git add apps/api/src/modules/order/order.service.ts
git commit -m "fix: allow item status changes on preparing/ready orders"
```

---

## Task 2: Order State Machine — Auto-Advance Order Status

**Files:**
- Modify: `apps/api/src/modules/order/order.service.ts` — add `deriveOrderStatus()` private method
- Modify: `apps/api/src/modules/order/order.service.ts` — call it from `updateItemStatus` and `bulkUpdateItemStatuses`

**Step 1: Add the `deriveOrderStatus` helper method**

Add this private method to `OrderService` (after `calculatePricing`):

```typescript
/**
 * Derive the order-level status from item statuses.
 * Returns null if no transition should happen.
 */
private deriveOrderStatus(
  items: OrderItem[],
  currentOrderStatus: string,
): string | null {
  const nonCancelled = items.filter((i) => i.status !== 'cancelled');
  if (nonCancelled.length === 0) return null;

  const allServed = nonCancelled.every((i) => i.status === 'served');
  const allReadyOrServed = nonCancelled.every(
    (i) => i.status === 'ready' || i.status === 'served',
  );
  const anyPreparing = nonCancelled.some(
    (i) =>
      i.status === 'preparing' ||
      i.status === 'ready' ||
      i.status === 'served',
  );

  if (allServed && currentOrderStatus !== 'serving') return 'serving';
  if (allReadyOrServed && !allServed && currentOrderStatus !== 'ready')
    return 'ready';
  if (anyPreparing && currentOrderStatus === 'active') return 'preparing';

  return null;
}
```

**Step 2: Wire auto-advance into `updateItemStatus`**

After the existing `this.prisma.order.update` call (around line 913), add order-level status derivation:

```typescript
// After item status update, check if order status should auto-advance
const derivedStatus = this.deriveOrderStatus(items, existing.status);
if (derivedStatus) {
  const timestamps = existing.timestamps as unknown as OrderTimestamps;
  const statusNow = new Date().toISOString();

  if (derivedStatus === 'preparing') timestamps.preparingAt = statusNow;
  else if (derivedStatus === 'ready') timestamps.readyAt = statusNow;
  else if (derivedStatus === 'serving') timestamps.servingAt = statusNow;

  auditTrail.push({
    action: `order.auto_status_${derivedStatus}`,
    performedBy: 'system',
    performedAt: statusNow,
    details: { trigger: 'item_status_change', previousStatus: existing.status },
  });

  await this.prisma.order.update({
    where: { id: orderId },
    data: {
      status: derivedStatus,
      timestamps: timestamps as unknown as object,
      auditTrail: auditTrail as unknown as object[],
    },
  });

  // Emit order status change event
  this.eventEmitter.emit(
    'order.status_changed',
    new OrderStatusChangedEvent(
      businessId,
      orderId,
      existing.status,
      derivedStatus,
    ),
  );

  this.orderGateway.emitOrderUpdated(businessId, {
    ...order,
    status: derivedStatus,
  });
}
```

**Step 3: Wire same logic into `bulkUpdateItemStatuses`**

Apply the same auto-advance block after the bulk item update (after line 979).

**Step 4: Update `getActiveOrders` to include preparing/ready/serving orders**

In `getActiveOrders` (line 503), change the filter:

```typescript
// OLD:
status: 'active',

// NEW:
status: { in: ['active', 'preparing', 'ready', 'serving'] },
```

**Step 5: Run tests**

Run: `cd apps/api && npx jest --testPathPattern=order --passWithNoTests`
Expected: PASS

**Step 6: Commit**

```bash
git add apps/api/src/modules/order/order.service.ts
git commit -m "feat: auto-advance order status based on item statuses"
```

---

## Task 3: Cancel Item with Reason — Interface + DTO

**Files:**
- Modify: `apps/api/src/modules/order/interfaces/order.interface.ts` — extend OrderItem
- Create: `apps/api/src/modules/order/dto/cancel-item.dto.ts`
- Modify: `apps/api/src/modules/order/dto/index.ts` — re-export new DTO

**Step 1: Extend `OrderItem` interface**

In `apps/api/src/modules/order/interfaces/order.interface.ts`, add cancellation fields to `OrderItem`:

```typescript
export type CancellationReason =
  | 'customer_changed_mind'
  | 'out_of_stock'
  | 'wrong_item'
  | 'kitchen_error'
  | 'other';

export interface OrderItem {
  id: string;
  menuItemId: string;
  name: string;
  quantity: number;
  basePrice: number;
  totalPrice: number;
  modifiers?: {
    size?: OrderItemModifier;
    spiceLevel?: OrderItemModifier;
    preparation?: string[];
    addOns?: OrderItemModifier[];
    removals?: string[];
    specialInstructions?: string;
  };
  taxCode?: string;
  taxCategory?: string;
  taxRate?: number;
  status: 'pending' | 'preparing' | 'ready' | 'served' | 'cancelled';
  cancellationReason?: CancellationReason;
  cancellationNote?: string;
  cancelledBy?: string;
  cancelledAt?: string;
}
```

**Step 2: Create `CancelItemDto`**

Create `apps/api/src/modules/order/dto/cancel-item.dto.ts`:

```typescript
import { IsEnum, IsOptional, IsString, MaxLength } from 'class-validator';
import type { CancellationReason } from '../interfaces';

export class CancelItemDto {
  @IsEnum([
    'customer_changed_mind',
    'out_of_stock',
    'wrong_item',
    'kitchen_error',
    'other',
  ])
  reason: CancellationReason;

  @IsOptional()
  @IsString()
  @MaxLength(200)
  note?: string;
}
```

**Step 3: Export from DTO barrel**

Check existing DTO barrel at `apps/api/src/modules/order/dto/index.ts`. If it exists, add:

```typescript
export { CancelItemDto } from './cancel-item.dto';
```

If DTOs are all in `order.dto.ts`, add the `CancelItemDto` class to that file instead (skip creating a separate file).

**Step 4: Commit**

```bash
git add apps/api/src/modules/order/interfaces/order.interface.ts apps/api/src/modules/order/dto/
git commit -m "feat: add CancelItemDto and extend OrderItem with cancellation fields"
```

---

## Task 4: Cancel Item with Reason — Service + Controller

**Files:**
- Modify: `apps/api/src/modules/order/order.service.ts` — add `cancelItem()` method
- Modify: `apps/api/src/modules/order/order.controller.ts` — add endpoint

**Step 1: Add `cancelItem` method to `OrderService`**

Add after `removeItemFromOrder`:

```typescript
async cancelItem(
  businessId: string,
  orderId: string,
  staffId: string,
  itemId: string,
  dto: CancelItemDto,
) {
  const existing = await this.prisma.order.findFirst({
    where: { id: orderId, restaurantId: businessId, deletedAt: null },
  });

  if (!existing) {
    throw new NotFoundException('Order not found');
  }

  const modifiableStatuses = ['active', 'preparing', 'ready'];
  if (!modifiableStatuses.includes(existing.status)) {
    throw new BadRequestException(
      `Cannot cancel items on an order with status '${existing.status}'`,
    );
  }

  const items = existing.items as unknown as OrderItem[];
  const itemIndex = items.findIndex((i) => i.id === itemId);

  if (itemIndex === -1) {
    throw new NotFoundException('Item not found in order');
  }

  if (items[itemIndex].status === 'cancelled') {
    throw new BadRequestException('Item is already cancelled');
  }

  if (items[itemIndex].status === 'served') {
    throw new BadRequestException('Cannot cancel a served item');
  }

  const now = new Date().toISOString();
  const auditTrail = existing.auditTrail as unknown as OrderAuditEntry[];

  // Mark item as cancelled with reason
  items[itemIndex].status = 'cancelled';
  items[itemIndex].cancellationReason = dto.reason;
  items[itemIndex].cancellationNote = dto.note;
  items[itemIndex].cancelledBy = staffId;
  items[itemIndex].cancelledAt = now;

  // Recalculate pricing excluding cancelled items
  const activeItems = items.filter((i) => i.status !== 'cancelled');

  let newPricing: OrderPricing;
  if (activeItems.length === 0) {
    newPricing = {
      subtotal: 0,
      taxRate: 0,
      taxAmount: 0,
      discountAmount: 0,
      total: 0,
    };
  } else {
    // Preserve existing discount
    const existingPricing = existing.pricing as unknown as OrderPricing;
    const discount =
      existingPricing.discountType && existingPricing.discountValue
        ? {
            type: existingPricing.discountType,
            value: existingPricing.discountValue,
          }
        : undefined;

    newPricing = this.calculatePricing(
      activeItems,
      existingPricing.taxRate,
      discount,
      existingPricing.serviceCharge,
    );
  }

  // Audit entry
  auditTrail.push({
    action: 'order.item_cancelled',
    performedBy: staffId,
    performedAt: now,
    details: {
      itemId,
      itemName: items[itemIndex].name,
      reason: dto.reason,
      note: dto.note,
    },
  });

  const order = await this.prisma.order.update({
    where: { id: orderId },
    data: {
      items: items as unknown as object[],
      pricing: newPricing as unknown as object,
      balanceDue: newPricing.total,
      auditTrail: auditTrail as unknown as object[],
    },
    include: { table: true },
  });

  // WebSocket event for KDS
  this.orderGateway.emitItemStatusChanged(businessId, {
    orderId,
    itemId,
    status: 'cancelled',
    order,
  });

  // Auto-advance order status after cancellation
  const derivedStatus = this.deriveOrderStatus(items, existing.status);
  if (derivedStatus) {
    const timestamps = existing.timestamps as unknown as OrderTimestamps;
    const statusNow = new Date().toISOString();
    if (derivedStatus === 'preparing') timestamps.preparingAt = statusNow;
    else if (derivedStatus === 'ready') timestamps.readyAt = statusNow;
    else if (derivedStatus === 'serving') timestamps.servingAt = statusNow;

    await this.prisma.order.update({
      where: { id: orderId },
      data: {
        status: derivedStatus,
        timestamps: timestamps as unknown as object,
      },
    });
  }

  return { message: 'Item cancelled', order };
}
```

**Step 2: Add the import for `CancelItemDto`**

At the top of `order.service.ts`, add `CancelItemDto` to the DTO imports:

```typescript
import {
  CreateOrderDto,
  UpdateOrderStatusDto,
  AddItemsToOrderDto,
  UpdateItemQuantityDto,
  ApplyDiscountDto,
  CancelItemDto,       // <-- add this
} from './dto';
```

**Step 3: Add endpoint in `order.controller.ts`**

Add after the `removeItemFromOrder` endpoint (line 376):

```typescript
@Patch(':orderId/items/:itemId/cancel')
@BusinessRoles(
  USER_ROLES.SUPER_ADMIN,
  USER_ROLES.FRANCHISE_OWNER,
  USER_ROLES.RESTAURANT_OWNER,
  USER_ROLES.MANAGER,
  USER_ROLES.STAFF,
)
async cancelItem(
  @Param('businessId') businessId: string,
  @Param('orderId') orderId: string,
  @Param('itemId') itemId: string,
  @Body() dto: CancelItemDto,
  @Session() session: UserSession,
) {
  return this.orderService.cancelItem(
    businessId,
    orderId,
    session.user.id,
    itemId,
    dto,
  );
}
```

Add `CancelItemDto` to the controller's DTO imports.

**Step 4: Run tests**

Run: `cd apps/api && npx jest --testPathPattern=order --passWithNoTests`
Expected: PASS

**Step 5: Commit**

```bash
git add apps/api/src/modules/order/
git commit -m "feat: add cancel item with reason endpoint"
```

---

## Task 5: Table Transfer

**Files:**
- Create: `apps/api/src/modules/order/dto/transfer-order.dto.ts`
- Modify: `apps/api/src/modules/order/order.service.ts` — add `transferOrder()`
- Modify: `apps/api/src/modules/order/order.controller.ts` — add endpoint

**Step 1: Create `TransferOrderDto`**

Create `apps/api/src/modules/order/dto/transfer-order.dto.ts`:

```typescript
import { IsString } from 'class-validator';

export class TransferOrderDto {
  @IsString()
  targetTableId: string;
}
```

Export from the DTO barrel.

**Step 2: Add `transferOrder` method to `OrderService`**

```typescript
async transferOrder(
  businessId: string,
  orderId: string,
  staffId: string,
  dto: TransferOrderDto,
) {
  const order = await this.prisma.order.findFirst({
    where: { id: orderId, restaurantId: businessId, deletedAt: null },
    include: { table: true },
  });

  if (!order) {
    throw new NotFoundException('Order not found');
  }

  if (order.status === 'completed' || order.status === 'cancelled') {
    throw new BadRequestException(
      `Cannot transfer a ${order.status} order`,
    );
  }

  if (!order.tableId) {
    throw new BadRequestException('Order is not assigned to a table');
  }

  if (order.tableId === dto.targetTableId) {
    throw new BadRequestException('Order is already on this table');
  }

  const targetTable = await this.tableService.findByIdOrFail(
    businessId,
    dto.targetTableId,
  );

  if (
    targetTable.status !== 'available' &&
    targetTable.status !== 'reserved'
  ) {
    throw new BadRequestException(
      `Target table is ${targetTable.status}, must be available or reserved`,
    );
  }

  const sourceTableId = order.tableId;
  const now = new Date().toISOString();
  const auditTrail = order.auditTrail as unknown as OrderAuditEntry[];

  auditTrail.push({
    action: 'order.transferred',
    performedBy: staffId,
    performedAt: now,
    details: {
      fromTableId: sourceTableId,
      fromTableNumber: order.tableNumber,
      toTableId: dto.targetTableId,
      toTableNumber: targetTable.tableNumber,
    },
  });

  const updated = await this.prisma.$transaction(async (tx) => {
    const result = await tx.order.update({
      where: { id: orderId },
      data: {
        tableId: dto.targetTableId,
        tableNumber: targetTable.tableNumber,
        auditTrail: auditTrail as unknown as object[],
      },
      include: { table: true },
    });

    return result;
  });

  // End source table session, start target table session
  await this.tableService.endSession(businessId, sourceTableId, staffId);
  await this.tableService.startSession(
    businessId,
    dto.targetTableId,
    {
      orderId: order.id,
      orderNumber: order.orderNumber,
      customerCount:
        (order.customerInfo as any)?.guestCount || 1,
    },
    staffId,
    order.staffName || 'Staff',
  );

  this.orderGateway.emitOrderUpdated(businessId, updated);

  return { message: 'Order transferred', order: updated };
}
```

**Step 3: Add controller endpoint**

```typescript
@Post(':orderId/transfer')
@BusinessRoles(
  USER_ROLES.SUPER_ADMIN,
  USER_ROLES.FRANCHISE_OWNER,
  USER_ROLES.RESTAURANT_OWNER,
  USER_ROLES.MANAGER,
  USER_ROLES.STAFF,
)
async transferOrder(
  @Param('businessId') businessId: string,
  @Param('orderId') orderId: string,
  @Body() dto: TransferOrderDto,
  @Session() session: UserSession,
) {
  return this.orderService.transferOrder(
    businessId,
    orderId,
    session.user.id,
    dto,
  );
}
```

**Step 4: Run tests and commit**

```bash
cd apps/api && npx jest --testPathPattern=order --passWithNoTests
git add apps/api/src/modules/order/
git commit -m "feat: add table transfer endpoint"
```

---

## Task 6: Table Merge

**Files:**
- Create: `apps/api/src/modules/order/dto/merge-order.dto.ts`
- Modify: `apps/api/src/modules/order/order.service.ts` — add `mergeOrders()`
- Modify: `apps/api/src/modules/order/order.controller.ts` — add endpoint

**Step 1: Create `MergeOrderDto`**

Create `apps/api/src/modules/order/dto/merge-order.dto.ts`:

```typescript
import { IsString } from 'class-validator';

export class MergeOrderDto {
  @IsString()
  sourceOrderId: string;
}
```

Export from DTO barrel.

**Step 2: Add `mergeOrders` method to `OrderService`**

```typescript
async mergeOrders(
  businessId: string,
  targetOrderId: string,
  staffId: string,
  dto: MergeOrderDto,
) {
  const targetOrder = await this.prisma.order.findFirst({
    where: {
      id: targetOrderId,
      restaurantId: businessId,
      deletedAt: null,
    },
    include: { table: true },
  });

  if (!targetOrder) {
    throw new NotFoundException('Target order not found');
  }

  const sourceOrder = await this.prisma.order.findFirst({
    where: {
      id: dto.sourceOrderId,
      restaurantId: businessId,
      deletedAt: null,
    },
    include: { table: true },
  });

  if (!sourceOrder) {
    throw new NotFoundException('Source order not found');
  }

  if (targetOrderId === dto.sourceOrderId) {
    throw new BadRequestException('Cannot merge an order with itself');
  }

  for (const o of [targetOrder, sourceOrder]) {
    if (o.status === 'completed' || o.status === 'cancelled') {
      throw new BadRequestException(
        `Order ${o.orderNumber} is ${o.status} and cannot be merged`,
      );
    }
  }

  const now = new Date().toISOString();
  const sourceItems = sourceOrder.items as unknown as OrderItem[];
  const targetItems = targetOrder.items as unknown as OrderItem[];
  const mergedItems = [...targetItems, ...sourceItems];

  // Recalculate pricing for merged order
  const activeItems = mergedItems.filter((i) => i.status !== 'cancelled');
  const existingPricing = targetOrder.pricing as unknown as OrderPricing;
  const discount =
    existingPricing.discountType && existingPricing.discountValue
      ? {
          type: existingPricing.discountType,
          value: existingPricing.discountValue,
        }
      : undefined;

  const newPricing = this.calculatePricing(
    activeItems,
    existingPricing.taxRate,
    discount,
    existingPricing.serviceCharge,
  );

  const targetAudit =
    targetOrder.auditTrail as unknown as OrderAuditEntry[];
  const sourceAudit =
    sourceOrder.auditTrail as unknown as OrderAuditEntry[];

  targetAudit.push({
    action: 'order.merged_in',
    performedBy: staffId,
    performedAt: now,
    details: {
      sourceOrderId: sourceOrder.id,
      sourceOrderNumber: sourceOrder.orderNumber,
      itemsMerged: sourceItems.length,
    },
  });

  sourceAudit.push({
    action: 'order.merged_out',
    performedBy: staffId,
    performedAt: now,
    details: {
      targetOrderId: targetOrder.id,
      targetOrderNumber: targetOrder.orderNumber,
    },
  });

  const result = await this.prisma.$transaction(async (tx) => {
    // Update target order with merged items
    const updated = await tx.order.update({
      where: { id: targetOrderId },
      data: {
        items: mergedItems as unknown as object[],
        pricing: newPricing as unknown as object,
        balanceDue: newPricing.total,
        auditTrail: targetAudit as unknown as object[],
      },
      include: { table: true },
    });

    // Cancel source order
    const sourceTimestamps =
      sourceOrder.timestamps as unknown as OrderTimestamps;
    sourceTimestamps.cancelledAt = now;

    await tx.order.update({
      where: { id: dto.sourceOrderId },
      data: {
        status: 'cancelled',
        timestamps: sourceTimestamps as unknown as object,
        auditTrail: sourceAudit as unknown as object[],
      },
    });

    await tx.auditLog.create({
      data: {
        restaurantId: businessId,
        userId: staffId,
        action: 'order.merge',
        resource: 'order',
        resourceId: targetOrderId,
        details: {
          sourceOrderId: sourceOrder.id,
          sourceOrderNumber: sourceOrder.orderNumber,
          targetOrderNumber: targetOrder.orderNumber,
        } as object,
      },
    });

    return updated;
  });

  // End source table session
  if (sourceOrder.tableId) {
    try {
      await this.tableService.endSession(
        businessId,
        sourceOrder.tableId,
        staffId,
      );
    } catch (err) {
      this.logger.warn(`Failed to end source table session: ${err}`);
    }
  }

  this.orderGateway.emitOrderUpdated(businessId, result);

  return { message: 'Orders merged', order: result };
}
```

**Step 3: Add controller endpoint**

```typescript
@Post(':orderId/merge')
@BusinessRoles(
  USER_ROLES.SUPER_ADMIN,
  USER_ROLES.FRANCHISE_OWNER,
  USER_ROLES.RESTAURANT_OWNER,
  USER_ROLES.MANAGER,
)
async mergeOrders(
  @Param('businessId') businessId: string,
  @Param('orderId') orderId: string,
  @Body() dto: MergeOrderDto,
  @Session() session: UserSession,
) {
  return this.orderService.mergeOrders(
    businessId,
    orderId,
    session.user.id,
    dto,
  );
}
```

Note: Merge restricted to Manager+ (not Staff) — merging is a higher-impact operation.

**Step 4: Run tests and commit**

```bash
cd apps/api && npx jest --testPathPattern=order --passWithNoTests
git add apps/api/src/modules/order/
git commit -m "feat: add table merge endpoint"
```

---

## Task 7: Table Split

**Files:**
- Create: `apps/api/src/modules/order/dto/split-order.dto.ts`
- Modify: `apps/api/src/modules/order/order.service.ts` — add `splitOrder()`
- Modify: `apps/api/src/modules/order/order.controller.ts` — add endpoint

**Step 1: Create `SplitOrderDto`**

Create `apps/api/src/modules/order/dto/split-order.dto.ts`:

```typescript
import { IsString, IsArray, ArrayMinSize } from 'class-validator';

export class SplitOrderDto {
  @IsArray()
  @IsString({ each: true })
  @ArrayMinSize(1)
  itemIds: string[];

  @IsString()
  targetTableId: string;
}
```

Export from DTO barrel.

**Step 2: Add `splitOrder` method to `OrderService`**

```typescript
async splitOrder(
  businessId: string,
  orderId: string,
  staffId: string,
  staffName: string,
  dto: SplitOrderDto,
) {
  const sourceOrder = await this.prisma.order.findFirst({
    where: { id: orderId, restaurantId: businessId, deletedAt: null },
    include: { table: true },
  });

  if (!sourceOrder) {
    throw new NotFoundException('Order not found');
  }

  const modifiableStatuses = ['active', 'preparing', 'ready'];
  if (!modifiableStatuses.includes(sourceOrder.status)) {
    throw new BadRequestException(
      `Cannot split a ${sourceOrder.status} order`,
    );
  }

  const targetTable = await this.tableService.findByIdOrFail(
    businessId,
    dto.targetTableId,
  );

  if (
    targetTable.status !== 'available' &&
    targetTable.status !== 'reserved'
  ) {
    throw new BadRequestException(
      `Target table is ${targetTable.status}, must be available or reserved`,
    );
  }

  const allItems = sourceOrder.items as unknown as OrderItem[];
  const itemsToMove = allItems.filter((i) => dto.itemIds.includes(i.id));
  const itemsToKeep = allItems.filter((i) => !dto.itemIds.includes(i.id));

  if (itemsToMove.length === 0) {
    throw new BadRequestException('No matching items found to split');
  }

  // If all items are being moved, treat as transfer instead
  if (itemsToKeep.length === 0) {
    return this.transferOrder(businessId, orderId, staffId, {
      targetTableId: dto.targetTableId,
    });
  }

  const now = new Date().toISOString();
  const existingPricing = sourceOrder.pricing as unknown as OrderPricing;
  const discountConfig =
    existingPricing.discountType && existingPricing.discountValue
      ? {
          type: existingPricing.discountType,
          value: existingPricing.discountValue,
        }
      : undefined;

  // Recalculate pricing for both orders
  const keepActive = itemsToKeep.filter((i) => i.status !== 'cancelled');
  const moveActive = itemsToMove.filter((i) => i.status !== 'cancelled');

  const sourcePricing = this.calculatePricing(
    keepActive,
    existingPricing.taxRate,
    discountConfig,
    existingPricing.serviceCharge,
  );

  const newPricing = this.calculatePricing(
    moveActive,
    existingPricing.taxRate,
    undefined, // No discount on split order
    0,
  );

  const sourceAudit =
    sourceOrder.auditTrail as unknown as OrderAuditEntry[];

  const result = await this.prisma.$transaction(async (tx) => {
    // Update source order: remove split items
    sourceAudit.push({
      action: 'order.split_out',
      performedBy: staffId,
      performedAt: now,
      details: {
        itemIds: dto.itemIds,
        targetTableId: dto.targetTableId,
        targetTableNumber: targetTable.tableNumber,
      },
    });

    const updatedSource = await tx.order.update({
      where: { id: orderId },
      data: {
        items: itemsToKeep as unknown as object[],
        pricing: sourcePricing as unknown as object,
        balanceDue: sourcePricing.total,
        auditTrail: sourceAudit as unknown as object[],
      },
      include: { table: true },
    });

    // Create new order on target table
    const newOrderNumber = generateOrderNumber();
    const newOrder = await tx.order.create({
      data: {
        orderNumber: newOrderNumber,
        restaurantId: businessId,
        customerId: sourceOrder.customerId,
        tableId: dto.targetTableId,
        tableNumber: targetTable.tableNumber,
        staffId,
        staffName,
        orderType: sourceOrder.orderType,
        customerInfo: sourceOrder.customerInfo as object,
        items: itemsToMove as unknown as object[],
        pricing: newPricing as unknown as object,
        discountsApplied: [],
        paymentStatus: 'pending',
        balanceDue: newPricing.total,
        status: sourceOrder.status, // Inherit source order status
        priority: sourceOrder.priority,
        timestamps: { placedAt: now } as object,
        auditTrail: [
          {
            action: 'order.split_in',
            performedBy: staffId,
            performedAt: now,
            details: {
              sourceOrderId: sourceOrder.id,
              sourceOrderNumber: sourceOrder.orderNumber,
            },
          },
        ] as object[],
      },
      include: { table: true },
    });

    await tx.auditLog.create({
      data: {
        restaurantId: businessId,
        userId: staffId,
        action: 'order.split',
        resource: 'order',
        resourceId: orderId,
        details: {
          sourceOrderNumber: sourceOrder.orderNumber,
          newOrderNumber,
          itemCount: itemsToMove.length,
          targetTableNumber: targetTable.tableNumber,
        } as object,
      },
    });

    return { updatedSource, newOrder };
  });

  // Start session on target table
  await this.tableService.startSession(
    businessId,
    dto.targetTableId,
    {
      orderId: result.newOrder.id,
      orderNumber: result.newOrder.orderNumber,
      customerCount: 1,
    },
    staffId,
    staffName,
  );

  this.orderGateway.emitOrderUpdated(businessId, result.updatedSource);
  this.orderGateway.emitOrderCreated(businessId, result.newOrder);

  return {
    message: 'Order split',
    sourceOrder: result.updatedSource,
    newOrder: result.newOrder,
  };
}
```

**Step 3: Add controller endpoint**

```typescript
@Post(':orderId/split')
@BusinessRoles(
  USER_ROLES.SUPER_ADMIN,
  USER_ROLES.FRANCHISE_OWNER,
  USER_ROLES.RESTAURANT_OWNER,
  USER_ROLES.MANAGER,
  USER_ROLES.STAFF,
)
async splitOrder(
  @Param('businessId') businessId: string,
  @Param('orderId') orderId: string,
  @Body() dto: SplitOrderDto,
  @Session() session: UserSession,
) {
  return this.orderService.splitOrder(
    businessId,
    orderId,
    session.user.id,
    session.user.name || 'Staff',
    dto,
  );
}
```

**Step 4: Export all new DTOs from barrel**

Ensure `apps/api/src/modules/order/dto/index.ts` (or wherever DTOs are exported) includes:

```typescript
export { CancelItemDto } from './cancel-item.dto';
export { TransferOrderDto } from './transfer-order.dto';
export { MergeOrderDto } from './merge-order.dto';
export { SplitOrderDto } from './split-order.dto';
```

**Step 5: Run tests and commit**

```bash
cd apps/api && npx jest --testPathPattern=order --passWithNoTests
git add apps/api/src/modules/order/
git commit -m "feat: add table split endpoint"
```

---

## Task 8: Cash Drawer — Prisma Schema + Migration

**Files:**
- Modify: `apps/api/prisma/schema.prisma` — add CashDrawerSession model
- Run migration

**Step 1: Add model to schema**

Add to `apps/api/prisma/schema.prisma` (after the Table model):

```prisma
model CashDrawerSession {
  id             String     @id @default(uuid())
  restaurantId   String     @map("restaurant_id")
  openedById     String     @map("opened_by_id")
  closedById     String?    @map("closed_by_id")
  status         String     @default("open") // open | closed
  openingAmount  Decimal    @map("opening_amount") @db.Decimal(10, 2)
  expectedAmount Decimal?   @map("expected_amount") @db.Decimal(10, 2)
  actualAmount   Decimal?   @map("actual_amount") @db.Decimal(10, 2)
  difference     Decimal?   @db.Decimal(10, 2)
  denominations  Json?
  cashIn         Json[]     @default([]) @map("cash_in")
  cashOut        Json[]     @default([]) @map("cash_out")
  notes          String?    @db.Text
  openedAt       DateTime   @default(now()) @map("opened_at")
  closedAt       DateTime?  @map("closed_at")
  createdAt      DateTime   @default(now()) @map("created_at")
  updatedAt      DateTime   @updatedAt @map("updated_at")

  restaurant Restaurant @relation(fields: [restaurantId], references: [id], onDelete: Cascade)
  openedBy   User       @relation("DrawerOpenedBy", fields: [openedById], references: [id])
  closedBy   User?      @relation("DrawerClosedBy", fields: [closedById], references: [id])

  @@index([restaurantId, status])
  @@index([restaurantId, openedAt(sort: Desc)])
  @@map("cash_drawer_sessions")
}
```

Add the relation fields to existing models:

In `Restaurant` model, add:
```prisma
cashDrawerSessions CashDrawerSession[]
```

In `User` model, add:
```prisma
cashDrawersOpened  CashDrawerSession[] @relation("DrawerOpenedBy")
cashDrawersClosed  CashDrawerSession[] @relation("DrawerClosedBy")
```

**Step 2: Generate migration**

Run: `cd apps/api && npx prisma migrate dev --name add_cash_drawer_session`

**Step 3: Generate Prisma client**

Run: `cd apps/api && npx prisma generate`

**Step 4: Commit**

```bash
git add apps/api/prisma/
git commit -m "feat: add CashDrawerSession schema and migration"
```

---

## Task 9: Cash Drawer — Module Scaffolding

**Files:**
- Create: `apps/api/src/modules/cash-drawer/interfaces/cash-drawer.interface.ts`
- Create: `apps/api/src/modules/cash-drawer/dto/open-drawer.dto.ts`
- Create: `apps/api/src/modules/cash-drawer/dto/close-drawer.dto.ts`
- Create: `apps/api/src/modules/cash-drawer/dto/index.ts`
- Create: `apps/api/src/modules/cash-drawer/cash-drawer.service.ts`
- Create: `apps/api/src/modules/cash-drawer/cash-drawer.controller.ts`
- Create: `apps/api/src/modules/cash-drawer/cash-drawer.module.ts`
- Create: `apps/api/src/modules/cash-drawer/index.ts`

**Step 1: Create interfaces**

Create `apps/api/src/modules/cash-drawer/interfaces/cash-drawer.interface.ts`:

```typescript
export interface CashTransaction {
  id: string;
  type: 'payment' | 'refund' | 'payout' | 'adjustment';
  amount: number;
  orderId?: string;
  orderNumber?: string;
  paymentId?: string;
  description?: string;
  performedBy: string;
  performedAt: string;
}

export interface Denominations {
  [denomination: string]: number; // e.g. { "2000": 2, "500": 5, "200": 3 }
}
```

**Step 2: Create DTOs**

Create `apps/api/src/modules/cash-drawer/dto/open-drawer.dto.ts`:

```typescript
import { IsNumber, Min } from 'class-validator';

export class OpenDrawerDto {
  @IsNumber()
  @Min(0)
  openingAmount: number;
}
```

Create `apps/api/src/modules/cash-drawer/dto/close-drawer.dto.ts`:

```typescript
import { IsNumber, IsOptional, IsObject, IsString, Min, MaxLength } from 'class-validator';

export class CloseDrawerDto {
  @IsNumber()
  @Min(0)
  actualAmount: number;

  @IsOptional()
  @IsObject()
  denominations?: Record<string, number>;

  @IsOptional()
  @IsString()
  @MaxLength(500)
  notes?: string;
}
```

Create `apps/api/src/modules/cash-drawer/dto/index.ts`:

```typescript
export { OpenDrawerDto } from './open-drawer.dto';
export { CloseDrawerDto } from './close-drawer.dto';
```

**Step 3: Create service**

Create `apps/api/src/modules/cash-drawer/cash-drawer.service.ts`:

```typescript
import {
  Injectable,
  Logger,
  NotFoundException,
  BadRequestException,
  ConflictException,
} from '@nestjs/common';
import { PrismaService } from 'src/modules/prisma/prisma.service';
import { OpenDrawerDto, CloseDrawerDto } from './dto';
import type { CashTransaction } from './interfaces/cash-drawer.interface';
import { AuditLogService } from 'src/lib/common';

@Injectable()
export class CashDrawerService {
  private readonly logger = new Logger(CashDrawerService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly auditLogService: AuditLogService,
  ) {}

  async openDrawer(
    restaurantId: string,
    userId: string,
    dto: OpenDrawerDto,
  ) {
    // Check for existing open session
    const existing = await this.prisma.cashDrawerSession.findFirst({
      where: { restaurantId, status: 'open' },
    });

    if (existing) {
      throw new ConflictException(
        'A cash drawer session is already open. Close it before opening a new one.',
      );
    }

    const session = await this.prisma.cashDrawerSession.create({
      data: {
        restaurantId,
        openedById: userId,
        openingAmount: dto.openingAmount,
        status: 'open',
      },
      include: {
        openedBy: { select: { id: true, name: true, email: true } },
      },
    });

    await this.auditLogService.create(
      restaurantId,
      userId,
      'OPEN',
      'cash_drawer',
      session.id,
      { openingAmount: dto.openingAmount },
    );

    this.logger.log(
      `Cash drawer opened for restaurant ${restaurantId} by user ${userId}`,
    );

    return { message: 'Cash drawer opened', session };
  }

  async getCurrentSession(restaurantId: string) {
    const session = await this.prisma.cashDrawerSession.findFirst({
      where: { restaurantId, status: 'open' },
      include: {
        openedBy: { select: { id: true, name: true, email: true } },
      },
    });

    return { session };
  }

  async closeDrawer(
    restaurantId: string,
    userId: string,
    dto: CloseDrawerDto,
  ) {
    const session = await this.prisma.cashDrawerSession.findFirst({
      where: { restaurantId, status: 'open' },
    });

    if (!session) {
      throw new NotFoundException('No open cash drawer session found');
    }

    const cashIn = session.cashIn as unknown as CashTransaction[];
    const cashOut = session.cashOut as unknown as CashTransaction[];

    const totalIn = cashIn.reduce((sum, t) => sum + t.amount, 0);
    const totalOut = cashOut.reduce((sum, t) => sum + t.amount, 0);
    const expectedAmount =
      Number(session.openingAmount) + totalIn - totalOut;
    const difference = dto.actualAmount - expectedAmount;

    const closed = await this.prisma.cashDrawerSession.update({
      where: { id: session.id },
      data: {
        status: 'closed',
        closedById: userId,
        expectedAmount,
        actualAmount: dto.actualAmount,
        difference,
        denominations: dto.denominations
          ? (dto.denominations as object)
          : undefined,
        notes: dto.notes,
        closedAt: new Date(),
      },
      include: {
        openedBy: { select: { id: true, name: true, email: true } },
        closedBy: { select: { id: true, name: true, email: true } },
      },
    });

    await this.auditLogService.create(
      restaurantId,
      userId,
      'CLOSE',
      'cash_drawer',
      session.id,
      {
        expectedAmount,
        actualAmount: dto.actualAmount,
        difference,
      },
    );

    this.logger.log(
      `Cash drawer closed for restaurant ${restaurantId}. Difference: ${difference}`,
    );

    return { message: 'Cash drawer closed', session: closed };
  }

  async getHistory(
    restaurantId: string,
    options?: { limit?: number; offset?: number },
  ) {
    const limit = options?.limit || 20;
    const offset = options?.offset || 0;

    const [sessions, total] = await Promise.all([
      this.prisma.cashDrawerSession.findMany({
        where: { restaurantId },
        orderBy: { openedAt: 'desc' },
        take: limit,
        skip: offset,
        include: {
          openedBy: { select: { id: true, name: true, email: true } },
          closedBy: { select: { id: true, name: true, email: true } },
        },
      }),
      this.prisma.cashDrawerSession.count({ where: { restaurantId } }),
    ]);

    return { sessions, total };
  }

  async getSessionById(restaurantId: string, sessionId: string) {
    const session = await this.prisma.cashDrawerSession.findFirst({
      where: { id: sessionId, restaurantId },
      include: {
        openedBy: { select: { id: true, name: true, email: true } },
        closedBy: { select: { id: true, name: true, email: true } },
      },
    });

    if (!session) {
      throw new NotFoundException('Cash drawer session not found');
    }

    return { session };
  }

  /**
   * Record a cash transaction in the active drawer session.
   * Called by PaymentService when processing cash payments/refunds.
   */
  async recordTransaction(
    restaurantId: string,
    transaction: CashTransaction,
  ) {
    const session = await this.prisma.cashDrawerSession.findFirst({
      where: { restaurantId, status: 'open' },
    });

    if (!session) {
      this.logger.warn(
        `No open cash drawer session for restaurant ${restaurantId}, skipping transaction record`,
      );
      return;
    }

    const field =
      transaction.type === 'refund' || transaction.type === 'payout'
        ? 'cashOut'
        : 'cashIn';

    const existing = session[field] as unknown as CashTransaction[];
    existing.push(transaction);

    await this.prisma.cashDrawerSession.update({
      where: { id: session.id },
      data: {
        [field]: existing as unknown as object[],
      },
    });
  }
}
```

**Step 4: Create controller**

Create `apps/api/src/modules/cash-drawer/cash-drawer.controller.ts`:

```typescript
import {
  Controller,
  Get,
  Post,
  Body,
  Param,
  Query,
  UsePipes,
  ValidationPipe,
} from '@nestjs/common';
import { Session } from '@thallesp/nestjs-better-auth';
import { CashDrawerService } from './cash-drawer.service';
import { OpenDrawerDto, CloseDrawerDto } from './dto';
import {
  BusinessRoles,
  Sanitize,
  clampPagination,
  UserSession,
} from 'src/lib/common';
import { USER_ROLES } from 'src/lib/auth/roles.constants';

@Controller('business/:businessId/cash-drawer')
@UsePipes(new ValidationPipe({ transform: true }))
@Sanitize()
export class CashDrawerController {
  constructor(private readonly cashDrawerService: CashDrawerService) {}

  @Post('open')
  @BusinessRoles(
    USER_ROLES.SUPER_ADMIN,
    USER_ROLES.FRANCHISE_OWNER,
    USER_ROLES.RESTAURANT_OWNER,
    USER_ROLES.MANAGER,
    USER_ROLES.STAFF,
  )
  async openDrawer(
    @Param('businessId') businessId: string,
    @Body() dto: OpenDrawerDto,
    @Session() session: UserSession,
  ) {
    return this.cashDrawerService.openDrawer(
      businessId,
      session.user.id,
      dto,
    );
  }

  @Get('current')
  async getCurrentSession(
    @Param('businessId') businessId: string,
    @Session() session: UserSession,
  ) {
    return this.cashDrawerService.getCurrentSession(businessId);
  }

  @Post('close')
  @BusinessRoles(
    USER_ROLES.SUPER_ADMIN,
    USER_ROLES.FRANCHISE_OWNER,
    USER_ROLES.RESTAURANT_OWNER,
    USER_ROLES.MANAGER,
    USER_ROLES.STAFF,
  )
  async closeDrawer(
    @Param('businessId') businessId: string,
    @Body() dto: CloseDrawerDto,
    @Session() session: UserSession,
  ) {
    return this.cashDrawerService.closeDrawer(
      businessId,
      session.user.id,
      dto,
    );
  }

  @Get('history')
  @BusinessRoles(
    USER_ROLES.SUPER_ADMIN,
    USER_ROLES.FRANCHISE_OWNER,
    USER_ROLES.RESTAURANT_OWNER,
    USER_ROLES.MANAGER,
  )
  async getHistory(
    @Param('businessId') businessId: string,
    @Query('limit') limit?: string,
    @Query('offset') offset?: string,
  ) {
    const pagination = clampPagination(limit, offset);
    return this.cashDrawerService.getHistory(businessId, pagination);
  }

  @Get(':sessionId')
  @BusinessRoles(
    USER_ROLES.SUPER_ADMIN,
    USER_ROLES.FRANCHISE_OWNER,
    USER_ROLES.RESTAURANT_OWNER,
    USER_ROLES.MANAGER,
  )
  async getSessionById(
    @Param('businessId') businessId: string,
    @Param('sessionId') sessionId: string,
    @Session() session: UserSession,
  ) {
    return this.cashDrawerService.getSessionById(businessId, sessionId);
  }
}
```

**Step 5: Create module**

Create `apps/api/src/modules/cash-drawer/cash-drawer.module.ts`:

```typescript
import { Module } from '@nestjs/common';
import { CashDrawerController } from './cash-drawer.controller';
import { CashDrawerService } from './cash-drawer.service';
import { PrismaModule } from 'src/modules/prisma/prisma.module';
import { BusinessModule } from 'src/modules/business/business.module';

@Module({
  imports: [PrismaModule, BusinessModule],
  controllers: [CashDrawerController],
  providers: [CashDrawerService],
  exports: [CashDrawerService],
})
export class CashDrawerModule {}
```

**Step 6: Create barrel export**

Create `apps/api/src/modules/cash-drawer/index.ts`:

```typescript
export { CashDrawerModule } from './cash-drawer.module';
export { CashDrawerService } from './cash-drawer.service';
export * from './dto';
export * from './interfaces/cash-drawer.interface';
```

**Step 7: Commit**

```bash
git add apps/api/src/modules/cash-drawer/
git commit -m "feat: add cash drawer module with open/close/history endpoints"
```

---

## Task 10: Cash Drawer — Register Module + Payment Integration

**Files:**
- Modify: `apps/api/src/app.module.ts` — import CashDrawerModule
- Modify: `apps/api/src/modules/payment/payment.module.ts` — import CashDrawerModule
- Modify: `apps/api/src/modules/payment/payment.service.ts` — record cash transactions

**Step 1: Register in AppModule**

In `apps/api/src/app.module.ts`, add import and register:

```typescript
import { CashDrawerModule } from './modules/cash-drawer';
```

Add `CashDrawerModule` to the `imports` array.

**Step 2: Import CashDrawerModule into PaymentModule**

In `apps/api/src/modules/payment/payment.module.ts`, add `CashDrawerModule` to imports.

**Step 3: Inject and use in PaymentService**

In `apps/api/src/modules/payment/payment.service.ts`:

1. Import the service:
```typescript
import { CashDrawerService } from 'src/modules/cash-drawer';
```

2. Inject in constructor:
```typescript
constructor(
  private readonly prisma: PrismaService,
  private readonly taxService: TaxService,
  private readonly cashDrawerService: CashDrawerService,
) {}
```

3. After a successful cash payment is created (after the transaction block in `createPayment`), add:

```typescript
// Record cash payment in active drawer session
if (dto.method === 'cash') {
  await this.cashDrawerService.recordTransaction(businessId, {
    id: payment.id,
    type: 'payment',
    amount: dto.amount,
    orderId: dto.orderId,
    orderNumber: order.orderNumber,
    paymentId: payment.id,
    description: `Cash payment for order ${order.orderNumber}`,
    performedBy: staffId,
    performedAt: new Date().toISOString(),
  });
}
```

4. Similarly in the refund method (if it handles cash refunds), add a `cashOut` transaction.

**Step 4: Build and test**

Run: `cd apps/api && npm run build`
Expected: Compilation succeeds with no errors.

Run: `cd apps/api && npx jest --passWithNoTests`
Expected: All tests pass.

**Step 5: Commit**

```bash
git add apps/api/src/app.module.ts apps/api/src/modules/payment/ apps/api/src/modules/cash-drawer/
git commit -m "feat: register cash drawer module and integrate with payments"
```

---

## Task Summary

| Task | Feature | Description |
|------|---------|-------------|
| 1 | Order State Machine | Fix item-level guard to allow preparing/ready |
| 2 | Order State Machine | Auto-advance order status + populate timestamps |
| 3 | Cancel Item | Interface + DTO for cancellation with reason |
| 4 | Cancel Item | Service method + controller endpoint |
| 5 | Table Operations | Transfer order between tables |
| 6 | Table Operations | Merge two orders into one |
| 7 | Table Operations | Split items to a new order on different table |
| 8 | Cash Drawer | Prisma schema + migration |
| 9 | Cash Drawer | Module scaffolding (service, controller, DTOs) |
| 10 | Cash Drawer | Register module + payment integration |
