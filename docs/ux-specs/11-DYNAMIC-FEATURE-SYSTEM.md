# 11 — Dynamic Feature System

> Business-type-aware feature toggling with Free-tier slot limits.

## Problem

All business types currently see the same feature set. A salon sees Tables, a gym sees Kitchen Display — features irrelevant to their operations. The platform needs to show each business type only the features that matter to them, and let owners further customize which features they use.

## Design Decisions

| Decision | Choice | Rationale |
|----------|--------|-----------|
| Nav per business type | Completely different nav sets | Salon owner should never see "Tables" |
| Feature control | Business type sets ceiling, owner toggles within it | Takeaway-only restaurant can disable Tables |
| Disabled feature data | Soft hide — data preserved, UI hidden | Re-enabling restores everything |
| Free tier model | Core features + pick N extras from type's available set | Balances value with upgrade incentive |
| Core features | POS + Orders + Customers universal across all types | Labels adapt per type (Orders / Appointments / Memberships) |
| Free extra slots | Varies by type complexity | Food truck: 2, Restaurant: 3, etc. |
| Slot limit hit UX | Swap flow + upgrade upsell | Owner can swap one out or upgrade to Pro |

## Architecture: Feature Registry Config (Approach A)

Static config files define features and business type mappings. A single `enabledFeatures` array on the business model is the runtime source of truth. No new database tables needed.

```
FeatureRegistry (static config)
  └── feature: "tables" → labels, icon, routes, minimumTier, dependsOn

BusinessTypeConfig (static config)
  └── type: "restaurant" → coreFeatures, availableFeatures, defaultExtras, freeExtraSlots

Restaurant DB row (runtime)
  └── enabledFeatures: ["pos", "orders", "customers", "tables", "menu"]
```

### Resolution Formula

```
Visible features = enabledFeatures ∩ tierAllowedFeatures
```

A feature is visible only if:
1. It is in the business's `enabledFeatures` array, AND
2. The business's subscription tier meets the feature's `minimumTier`

## Feature Registry

### Feature Definition Schema

```typescript
interface FeatureDefinition {
  slug: string;                           // "tables", "kds", "menu"
  labels: Record<BusinessType, string>;   // { restaurant: "Tables", cafe: "Seating" }
  description: string;
  icon: string;                           // Lucide icon name
  routes: string[];                       // ["/tables", "/tables/layout"]
  sidebarGroup: string;                   // "operations", "management"
  minimumTier: "FREE" | "PRO" | "ENTERPRISE";
  dependsOn?: string[];                   // "reservations" depends on "tables"
}
```

### Features List

| Slug | Minimum Tier | Depends On |
|------|-------------|------------|
| pos | FREE | — |
| orders | FREE | — |
| customers | FREE | — |
| tables | FREE | — |
| menu | FREE | — |
| appointments | FREE | — |
| services | FREE | — |
| memberships | FREE | — |
| classes | FREE | — |
| reservations | FREE | tables |
| qr-ordering | FREE | tables |
| inventory | FREE | — |
| expenses | FREE | — |
| loyalty | FREE | — |
| team | FREE | — |
| kds | PRO | — |
| analytics | FREE (basic) / PRO (advanced) | — |
| api | ENTERPRISE | — |
| white-label | ENTERPRISE | — |

## Business Type Configs

| Type | Core Features | Available Extras | Default Extras | Free Slots |
|------|--------------|-----------------|----------------|------------|
| Restaurant | pos, orders, customers | tables, menu, kds, reservations, inventory, expenses, loyalty, qr-ordering, team | tables, menu | 3 |
| Cafe | pos, orders, customers | tables, menu, inventory, expenses, loyalty, team | menu | 2 |
| Salon | pos, orders, customers | appointments, services, inventory, loyalty, expenses, team | appointments, services | 3 |
| Gym | pos, orders, customers | memberships, classes, inventory, loyalty, expenses, team | memberships, classes | 3 |
| Clinic | pos, orders, customers | appointments, services, inventory, expenses, team | appointments, services | 3 |
| Food Truck | pos, orders, customers | menu, inventory, expenses | menu | 2 |
| Retail | pos, orders, customers | inventory, loyalty, expenses, team | inventory | 2 |
| Bar | pos, orders, customers | tables, menu, inventory, expenses, loyalty, team | tables, menu | 3 |
| Spa | pos, orders, customers | appointments, services, inventory, loyalty, expenses, team | appointments, services | 3 |

Note: "orders" label adapts per type — "Orders" (restaurant), "Appointments" (salon), "Memberships" (gym), etc. — via the feature registry labels.

## Database Model

### Schema Change

Single new field on the Restaurant model:

```prisma
model Restaurant {
  // ... existing fields ...
  type              String    @default("restaurant")
  enabledFeatures   String[]  @default([])
}
```

`enabledFeatures` is populated on business creation from `coreFeatures + defaultExtras` for the chosen type.

## Backend

### Guard Chain

```
AuthGuard → RolesGuard → BusinessAccessGuard → FeatureAccessGuard
```

New `@RequireBusinessFeature('tables')` decorator, distinct from existing `@RequireFeature` (tier check). The guard:

1. Reads `req.businessUser.restaurant.enabledFeatures`
2. Checks the requested feature slug is in the array
3. Returns 403 with `{ code: "FEATURE_DISABLED", feature: "tables" }` if not

Stacking with tier guard:

```typescript
@Get('layout')
@RequireBusinessFeature('tables')    // enabled for this business?
@RequireFeature('kitchenDisplay')    // tier allows it?
async getTableLayout() { ... }
```

Most endpoints only need `@RequireBusinessFeature`. Tier-level `@RequireFeature` is for premium add-ons only.

### Feature Management API

```
GET    /api/businesses/:id/features          → enabled + available + slots remaining
POST   /api/businesses/:id/features/enable   → { feature: "tables" }
POST   /api/businesses/:id/features/disable  → { feature: "tables" }
```

### Toggle Rules

| Action | Rule |
|--------|------|
| Disable core feature | Blocked |
| Enable available feature | Allowed if extras < freeExtraSlots OR tier is PRO+ |
| Enable feature not in type's list | Blocked |
| Disable an extra | Always allowed — data soft-hidden, slot freed |
| Feature has dependsOn | Enabling "reservations" auto-enables "tables" (consumes 2 slots). Disabling "tables" cascades to "reservations" |

### Pro/Enterprise

Pro removes the slot limit — all available features for the type can be enabled. Enterprise adds cross-type features (API, white-label).

## Frontend

### Sidebar Filtering

Extend sidebar items with a `feature` field:

```typescript
interface SidebarItem {
  label: string;              // resolved from feature registry per business type
  href: string;
  icon: string;
  feature?: string;           // "tables", "kds"
  requiredPlan?: string;      // existing tier gate
  allowedRoles?: string[];    // existing role gate
}
```

Show item if:
- `item.feature` is in `business.enabledFeatures` (or no feature required)
- AND `item.requiredPlan` is met by current tier (or no plan required)
- AND `item.allowedRoles` includes current role (or no role restriction)

Labels resolved from feature registry per business type.

### Route Protection

`+layout.server.ts` for business routes checks `enabledFeatures`. Direct URL access to a disabled feature redirects to dashboard with toast: "This feature is not enabled."

### Feature Settings Page

Path: `/[business]/[slug]/settings/features`

```
┌─────────────────────────────────────────────────┐
│  Features                    2 of 3 slots used  │
├─────────────────────────────────────────────────┤
│                                                  │
│  CORE FEATURES (always on)                       │
│  ┌──────────────────────────────────────┐       │
│  │ * Point of Sale                      │       │
│  │ * Orders                             │       │
│  │ * Customers                          │       │
│  └──────────────────────────────────────┘       │
│                                                  │
│  ENABLED EXTRAS                                  │
│  ┌──────────────────────────────────────┐       │
│  │ [x] Tables              [Disable]    │       │
│  │ [x] Menu Management     [Disable]    │       │
│  └──────────────────────────────────────┘       │
│                                                  │
│  AVAILABLE                                       │
│  ┌──────────────────────────────────────┐       │
│  │ [ ] Reservations        [Enable]     │       │
│  │     Requires: Tables                 │       │
│  │ [ ] Inventory           [Enable]     │       │
│  │ [ ] Expenses            [Enable]     │       │
│  │ [ ] Loyalty             [Enable]     │       │
│  └──────────────────────────────────────┘       │
│                                                  │
│  PRO FEATURES                                    │
│  ┌──────────────────────────────────────┐       │
│  │ [ ] Kitchen Display     [Upgrade]    │       │
│  │ [ ] Advanced Analytics  [Upgrade]    │       │
│  └──────────────────────────────────────┘       │
│                                                  │
│  ┌──────────────────────────────────────┐       │
│  │  Need more features? Upgrade to Pro  │       │
│  │  to unlock all features + remove     │       │
│  │  slot limits.           [Upgrade]    │       │
│  └──────────────────────────────────────┘       │
└─────────────────────────────────────────────────┘
```

### Swap Flow (slots full)

When owner clicks [Enable] with 0 slots remaining:

```
┌──────────────────────────────────────┐
│  All feature slots used (3/3)        │
│                                      │
│  Disable one to make room:           │
│  ( ) Tables                          │
│  ( ) Menu Management                 │
│  ( ) Reservations                    │
│                                      │
│  [Swap]    [Upgrade to Pro]          │
│                                      │
│  Pro unlocks all features with       │
│  no slot limits.                     │
└──────────────────────────────────────┘
```

### Onboarding Step

During business creation, after selecting type and basic info:

```
Step 1: Business type → Step 2: Basic info → Step 3: Choose your features → Step 4: Done
```

Step 3 shows available extras with defaults pre-checked and slot budget visible.

## Edge Cases

### Business Type Change

- New type's `coreFeatures` force-enabled
- Currently enabled features not in new type's `availableFeatures` are soft-disabled
- Slot count adjusts to new type's `freeExtraSlots`
- Confirmation dialog warns which features will be disabled
- Data for disabled features preserved

### Subscription Downgrade (Pro → Free)

1. Core features stay
2. If extras exceed `freeExtraSlots`, owner is prompted to choose which to keep
3. Until they choose, all extras remain visible but **read-only** (can view, can't create)
4. 7-day grace period, then system auto-disables extras beyond limit (oldest-enabled first)
5. Tier-locked features (KDS, advanced analytics) hidden immediately

### Migration of Existing Businesses

- All existing businesses get `enabledFeatures` populated from their type's `coreFeatures + defaultExtras`
- Features with existing data get auto-enabled even if beyond default extras
- If this exceeds `freeExtraSlots`, grandfathered — no features removed, but can't enable more until within limits or upgraded

### API Compatibility

- Existing `@RequireFeature` (tier-based) unchanged
- New `@RequireBusinessFeature` is additive — applied incrementally per module
- Endpoints without `@RequireBusinessFeature` continue working (backward compatible rollout)

### Caching

- `enabledFeatures` loaded with business context (already fetched via `BusinessAccessGuard`)
- Feature registry and type configs are static imports — zero runtime cost
- Feature toggle changes invalidate only that business's cached context
