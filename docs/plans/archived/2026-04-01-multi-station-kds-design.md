# Multi-Station KDS Design

> Date: 2026-04-01 | Status: Approved

## Goal

Route order items to specific kitchen stations based on menu category, so each prep area (grill, tandoor, salad, bar) only sees its relevant items.

## Data Model

New Prisma model `KitchenStation`:
- `id` (uuid)
- `restaurantId` (FK -> Restaurant)
- `name` (string) — e.g., "Grill", "Tandoor"
- `displayColor` (string) — hex color for station badge
- `categoryIds` (String[]) — menu category UUIDs assigned to this station
- `sortOrder` (Int) — display ordering
- `isActive` (Boolean, default true)
- `createdAt`, `updatedAt`

**Constraints:**
- Each category can only be assigned to ONE station (exclusive assignment)
- Validated on create/update — reject if any categoryId is already assigned to another station

## Backend

**New module**: `src/modules/kitchen-station/`

Endpoints:
- `GET /api/business/:id/kitchen-stations` — list all active stations
- `POST /api/business/:id/kitchen-stations` — create station (validate exclusive categories)
- `PATCH /api/business/:id/kitchen-stations/:stationId` — update
- `DELETE /api/business/:id/kitchen-stations/:stationId` — soft-delete (isActive=false), block if active orders have items for this station
- `GET /api/business/:id/kitchen-stations/unassigned-categories` — returns categories not assigned to any station (for warnings)

**Modified**: Order service `getActiveOrders` gets optional `stationId` param. When provided:
1. Look up station's `categoryIds`
2. For each order, filter items to those whose category matches
3. Exclude orders with zero matching items
4. Add `stationItemCount` and `otherStationsRemaining` metadata per order

## Frontend

**Station Settings page**: `/(protected)/[business]/[slug]/settings/kitchen-stations/`
- CRUD for stations with category checkbox assignment
- Warning banner if any categories are unassigned
- PRO plan feature gate

**KDS screen modifications**:
- Station selector dropdown at top (default: "All Stations")
- When station selected, pass `?stationId=xxx` to API
- "ALL READY" in station mode only marks that station's items as ready
- Cross-station indicator: "Waiting on: {station} ({n} items)"
- Unassigned items visible in "All Stations" mode only

**Per-station "ALL READY" behavior**:
- Without stationId: marks ALL items ready (existing behavior)
- With stationId: marks only matching items ready via `bulkUpdateItemStatuses`
- Auto-advance logic handles order-level status transition

## Edge Cases

- **Unassigned categories**: Warning in settings + visible in "All Stations" KDS view
- **Exclusive assignment**: Enforced on backend, validated on save
- **Station deleted**: Soft-delete, blocked if active orders reference it
- **New category added**: Shows in unassigned warning until assigned
- **Free plan**: Station settings gated behind PRO, KDS works as single-kitchen
- **Race condition**: Last station completing triggers auto-advance (already handled)
- **Split/merge orders**: Station routing works naturally via category matching
