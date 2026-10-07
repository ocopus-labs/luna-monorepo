# UX Specifications — Overview

Complete user experience specifications for the RestaurantPro POS platform. Restaurant-first design, generic enough for cafe/bar/retail.

## Documents

| # | Document | Role | Primary Device |
|---|----------|------|----------------|
| 01 | [Staff & Captain](./01-STAFF-CAPTAIN.md) | Staff / Captain | Tablet + Phone |
| 02 | [Kitchen Display System](./02-KITCHEN-DISPLAY.md) | Kitchen Staff | Wall Screen + Tablet |
| 03 | [Manager](./03-MANAGER.md) | Manager | Tablet + Desktop |
| 04 | [Business Owner](./04-BUSINESS-OWNER.md) | Business Owner | Desktop + Tablet |
| 05 | [Franchise Owner](./05-FRANCHISE-OWNER.md) | Franchise Owner | Desktop |
| 06 | [Super Admin](./06-SUPER-ADMIN.md) | Super Admin | Desktop |
| 07 | [Viewer](./07-VIEWER.md) (VIEWER removed 2026-10-07) | Viewer / Accountant | Desktop |
| 08 | [Cross-Cutting Patterns](./08-CROSS-CUTTING.md) | All Roles | All Devices |
| 09 | [General Flows](./09-GENERAL-FLOWS.md) | Cross-role | All Devices |
| 10 | [Backend Optimization](./10-BACKEND-OPTIMIZATION.md) | Engineering | — |

## Design Principles

1. **Speed over beauty** — POS screen must be usable in under 2 seconds per action. Staff uses it 100+ times per shift.
2. **Role-appropriate landing** — Each role lands on the screen most relevant to their job. Staff lands on POS, manager on operations, owner on business health.
3. **Progressive disclosure** — Simple by default, power features accessible but not in the way.
4. **Offline-resilient** — Order taking should work offline. Payment requires connectivity.
5. **Sound matters** — New orders, KOT alerts, payment confirmations all use distinct sounds.

## Role Hierarchy

```
SUPER_ADMIN
  └── FRANCHISE_OWNER
        └── BUSINESS_OWNER (Restaurant Owner)
              └── MANAGER
                    └── STAFF / CAPTAIN
                          └── (VIEWER removed 2026-10-07)
```

## Ordering Models Supported

| Model | Description | Flow |
|-------|-------------|------|
| **Captain/Waiter** | Staff takes order at table on tablet | Table → Menu → KOT → Kitchen → Serve → Settle |
| **Counter** | Customer orders at counter, gets token | Counter → Menu → KOT → Kitchen → Token called → Pickup |
| **Delivery** | Phone/online order dispatched | Order received → KOT → Kitchen → Pack → Dispatch |
| **QR Self-Order** | Customer scans QR at table, orders from phone | Scan → Browse → Place → Manager accepts → KOT → Serve |

## Terminology Mapping

The platform uses generic terms internally. Each business type maps to display-appropriate terminology.

| Generic | Restaurant | Cafe | Bar | Retail |
|---------|-----------|------|-----|--------|
| Order | Order / KOT | Order | Tab | Sale |
| Catalog | Menu | Menu | Drink List | Products |
| Category | Cuisine / Course | Drink Type | Spirit Type | Department |
| Station | Kitchen Station | Prep Station | Bar Station | Checkout |
| Service Area | Floor / Section | Seating Area | Bar / Lounge | Store Floor |
