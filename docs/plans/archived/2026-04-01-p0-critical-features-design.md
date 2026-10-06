# P0 Critical Features Design

> Date: 2026-04-01 | Status: Approved

Four critical operational features missing from the UX spec implementation.

---

## 1. Order State Machine

**Problem**: Backend defines `active -> preparing -> ready -> serving -> completed/cancelled` transitions but the item-level guard only allows modifications on `active` orders. Timestamps for intermediate states aren't populated.

**Design**:
- Allow item modifications on `preparing` and `ready` orders (not just `active`)
- Auto-advance order status based on item statuses:
  - Any item `preparing`+ -> order becomes `preparing`
  - All items `ready`+ -> order becomes `ready`
  - All items `served` -> order becomes `serving`
- Populate `OrderTimestamps` fields (`preparingAt`, `readyAt`, `servingAt`, `completedAt`, `cancelledAt`) on each transition
- Emit WebSocket events on each order-level transition

**No schema changes needed** — Order model already stores status as string, timestamps as JSON.

**Files to modify**:
- `apps/api/src/modules/order/order.service.ts` — `updateItemStatus()`, `updateOrderStatus()`

---

## 2. Cancel Item with Reason

**Problem**: `removeItemFromOrder` deletes items from JSON array with no reason tracking.

**Design**:
- Keep `removeItemFromOrder` for draft orders only (before KOT sent)
- New endpoint `PATCH /api/orders/:id/items/:itemId/cancel` for active orders
- Set item status to `cancelled` instead of removing it
- Extend `OrderItem` interface with:
  - `cancellationReason`: `'customer_changed_mind' | 'out_of_stock' | 'wrong_item' | 'kitchen_error' | 'other'`
  - `cancellationNote`: optional string (max 200 chars)
  - `cancelledBy`: staff ID
  - `cancelledAt`: timestamp
- Recalculate pricing excluding cancelled items
- Audit trail entry with reason and staff ID
- WebSocket event to KDS

**No schema changes needed** — items stored as JSON.

**Files to modify**:
- `apps/api/src/modules/order/interfaces/order.interface.ts` — extend `OrderItem`
- `apps/api/src/modules/order/order.service.ts` — new `cancelItem()` method
- `apps/api/src/modules/order/order.controller.ts` — new endpoint
- `apps/api/src/modules/order/dto/` — new `CancelItemDto`

---

## 3. Table Transfer, Merge & Split

**Problem**: No endpoints exist for moving orders between tables.

### Transfer (Table A -> Table B)
- Validate Table B is available/reserved (not occupied/maintenance/out-of-service)
- Update `order.tableId` and `order.tableNumber`
- End session on Table A, start session on Table B
- Audit trail entry

### Merge (Order A into Order B)
- Both tables occupied with active orders
- Move all items from Order A into Order B
- Recalculate Order B pricing
- Set Order A status to `cancelled` with `mergedIntoOrderId` in audit trail
- End session on source table
- WebSocket events for both tables

### Split (items from Order A -> new Order B on Table B)
- Staff selects item IDs to move
- Table B must be available
- Create new order on Table B with selected items
- Remove items from Order A, recalculate both orders
- Start session on Table B
- If all items moved, treat as transfer instead

**Endpoints**:
- `POST /api/orders/:id/transfer` — `{ targetTableId }`
- `POST /api/orders/:id/merge` — `{ sourceOrderId }`
- `POST /api/orders/:id/split` — `{ itemIds[], targetTableId }`

**No schema changes needed** — merge metadata stored in audit trail JSON.

**Files to modify**:
- `apps/api/src/modules/order/order.service.ts` — `transferOrder()`, `mergeOrders()`, `splitOrder()`
- `apps/api/src/modules/order/order.controller.ts` — 3 new endpoints
- `apps/api/src/modules/order/dto/` — `TransferOrderDto`, `MergeOrderDto`, `SplitOrderDto`

---

## 4. Cash Drawer Management

**Problem**: No cash drawer module exists. Critical for daily operations and shift reconciliation.

**New Prisma model**:
```
CashDrawerSession
  id            String     @id @default(uuid())
  restaurantId  String     (FK -> Restaurant)
  openedBy      String     (FK -> User)
  closedBy      String?    (FK -> User)
  status        String     @default("open") // open | closed
  openingAmount Decimal    @db.Decimal(10, 2)
  expectedAmount Decimal?  @db.Decimal(10, 2)
  actualAmount  Decimal?   @db.Decimal(10, 2)
  difference    Decimal?   @db.Decimal(10, 2)
  denominations Json?      // { "2000": 2, "500": 5, "200": 3, ... }
  cashIn        Json[]     @default([]) // cash payments received
  cashOut       Json[]     @default([]) // payouts/refunds
  notes         String?
  openedAt      DateTime   @default(now())
  closedAt      DateTime?
```

**New module**: `src/modules/cash-drawer/`
- `cash-drawer.module.ts`
- `cash-drawer.controller.ts`
- `cash-drawer.service.ts`
- `dto/` — `OpenDrawerDto`, `CloseDrawerDto`
- `interfaces/` — `CashDrawerSession`, `CashTransaction`
- `index.ts` barrel export

**Endpoints**:
- `POST /api/cash-drawer/open` — open with opening amount
- `GET /api/cash-drawer/current` — active session or null
- `POST /api/cash-drawer/close` — close with denomination count + actual amount
- `GET /api/cash-drawer/history` — past sessions, paginated
- `GET /api/cash-drawer/:id` — session detail

**Integration**: Cash payments auto-append to active drawer's `cashIn`. Cash refunds to `cashOut`. `expectedAmount = openingAmount + sum(cashIn) - sum(cashOut)`.

**Guard**: One open session per restaurant at a time.

**Frontend**: New page at `/(protected)/[business]/[slug]/cash-drawer/`.
