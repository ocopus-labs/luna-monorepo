# Dynamic Feature System Design

> Date: 2026-04-02 | Status: Implemented (enforcement activated 2026-07-14)

> **Implementation note (2026-07-14):** The registry, feature CRUD (`/business/:id/features`),
> creation-time seeding, settings/features page, sidebar filtering, and server-side route
> redirects were all built. The one missing link was **backend API enforcement**:
> `BusinessAccessGuard` never attached `restaurant.enabledFeatures` to the request, so the
> globally-registered `FeatureAccessGuard` short-circuited to "allow" — a disabled feature was
> merely *hidden* in the UI while its `/api/**` endpoints stayed fully usable. That is now
> closed (branch `feat/activate-feature-enforcement`): the guard attaches feature state via a
> per-business `biz-features:<id>` cache (busted on toggle), `delivery`/`scheduling` slug drift
> was reconciled into the registry, and existing businesses were grandfathered via migration
> `20260714000000_grandfather_enabled_features` so enforcement never removes an in-use module.
> Remaining (optional): the onboarding feature-selection step — defaults already seed on create.

## Goal

Per-business feature toggling. Businesses get core features based on type + extra slots based on subscription tier.

## Data Model

Add to Restaurant: `enabledFeatures String[] @default([])`

No new tables. Feature registry is a static config.

## Feature Registry

| Feature Key | Label | Min Tier | Core For |
|---|---|---|---|
| `pos` | POS | FREE | all |
| `orders` | Orders | FREE | all |
| `customers` | Customers | FREE | all |
| `tables` | Tables | FREE | restaurant, cafe, bar |
| `menu` | Menu | FREE | restaurant, cafe, bar |
| `kitchenDisplay` | Kitchen Display | PRO | restaurant, cafe |
| `inventory` | Inventory | PRO | restaurant, retail |
| `expenses` | Expenses | PRO | all |
| `reservations` | Reservations | PRO | restaurant, cafe, bar |
| `analytics` | Analytics | PRO | all |
| `loyalty` | Loyalty | PRO | all |
| `api` | API Access | ENTERPRISE | all |
| `whiteLabel` | White Label | ENTERPRISE | all |

## Extra Slots by Tier

- Free: 0 extras (core only)
- Pro: 3 extras
- Enterprise: unlimited

## Backend

1. Schema: `enabledFeatures String[]` on Restaurant
2. Feature registry: static config at `src/modules/business/config/feature-registry.ts`
3. Modify `SubscriptionGuard`: check tier AND `enabledFeatures`
4. Feature endpoints: `GET /business/:id/features` (list), `POST /business/:id/features/enable`, `POST /business/:id/features/disable`
5. Auto-populate core features on business creation
6. Migration: populate enabledFeatures for existing businesses

## Frontend

1. Settings/Features page: toggle features, show slot usage
2. Sidebar filtering: hide nav items for disabled features
3. Onboarding: feature selection step

## Edge Cases

- Downgrade Pro→Free: 7-day grace, then read-only, then auto-disable extras
- Type change: re-evaluate core features
- Skip dependency tracking (YAGNI)
