---
name: add-backend-module
description: Add a new feature module to the NestJS backend following this repo's conventions — barrel exports, the three-guard stack, tenant scoping, role floors, feature gating, and the mandatory spec file. Use when creating a new backend feature area or adding endpoints to an existing one.
---

# Adding a backend module

## Start by reading a neighbour

Pick the closest existing module in `apps/api/src/modules/` and read it end to end —
`menu`, `reservation`, and `expense` are representative. Match its decorator ordering,
DTO style, error handling, and naming. Consistency with what is there beats anything
written from scratch.

## Structure

```
apps/api/src/modules/<feature>/
  <feature>.module.ts
  <feature>.controller.ts
  <feature>.service.ts
  <feature>.service.spec.ts
  index.ts             # barrel — the only public entry point
  dto/                 # class-validator DTOs
  interfaces/          # optional
  config/              # optional
```

Register the module in `src/app.module.ts`.

## The rules

**Barrel imports.** Consumers write `import { X } from 'src/modules/<feature>'` — never
a direct `.service.ts` path. Your `index.ts` re-exports the module, service, and public
types.

**Shared utilities live in `src/lib/`**, never in `src/modules/` or `src/` root. `src/lib`
holds no `@Module` or `@Injectable`. Existing dirs: `auth`, `branding`, `common`,
`crypto`, `events`, `queues`, `sms`, `tenant`.

**Routing.** The global prefix is `api/v1` (webhook routes excluded). `@Controller('orders')`
serves `/api/v1/orders` — do not repeat the prefix.

**Guards are global** and run `AuthGuard` → `RolesGuard` → `BusinessAccessGuard`. You
opt into them, you do not register them:
- `@BusinessRoles(...)` sets the role floor. Hierarchy:
  `SUPER_ADMIN > FRANCHISE_OWNER > BUSINESS_OWNER > MANAGER > STAFF` (ACCOUNTANT sits beside STAFF; there is no VIEWER, removed 2026-10-07).
  Reads → `STAFF` (plus `ACCOUNTANT` for finance); writes → `MANAGER`+; destructive or config → `BUSINESS_OWNER`+.
- `BusinessAccessGuard` sets `req.businessUser` after verifying membership via the
  `BusinessUser` table. **Take `restaurantId` from there** — never from the body,
  query, or route params, which the client controls.

**Tenant scoping.** Every Prisma query against business data includes `restaurantId`.
This is a security requirement, not a convention. Run the `tenant-isolation-auditor`
agent on the diff to catch queries that miss it.

**Feature gating.** For a toggleable capability, add `@RequireBusinessFeature('<slug>')`
from `src/lib/common`. The slug must exist in
`src/modules/business/config/feature-registry.ts` — enforcement is live, and an
unregistered slug is a permanent 403 (`FEATURE_DISABLED`). Current slugs:

`pos` `orders` `customers` `tables` `menu` `appointments` `services` `memberships`
`classes` `reservations` `qr-ordering` `inventory` `expenses` `loyalty` `team`
`analytics` `delivery` `scheduling` `kds` `api` `white-label`

Plan-tier gating (`@RequireFeature` + `SubscriptionGuard`) is a separate, older path.
Don't conflate the two.

**Generic permission names.** Check against business-adapter resources (`operations`,
`catalog`, `scheduling`, …), not restaurant-specific terms — the platform also serves
salons, gyms, and clinics. `business-adapter.ts` maps "order" → "appointment" per
business type.

**Errors** use NestJS built-ins (`BadRequestException`, `ForbiddenException`,
`NotFoundException`); the exception filters produce the HTTP response.

**PII.** Two identity domains with different rules — the `EndCustomer` domain stores
phone/addresses in plaintext today; the per-restaurant `Customer` model uses
field-level AES-256-GCM plus a blind index. Match the domain you are in. Never
introduce plaintext PII into the encrypted `Customer` path.

**Money path.** Anything touching order/payment/pricing/inventory must ship with unit
tests, re-validate prices server-side, and record side effects inside the
order-creation transaction.

## Verify

From the repo root:
```bash
pnpm --filter api typecheck
pnpm --filter api exec jest src/modules/<feature>
pnpm --filter api exec eslint src/modules/<feature>/<file>.ts    # per file, NO --fix
```

Do **not** run `pnpm --filter api lint:fix` — it is `eslint --fix` across the API and
strips Prisma-required `as object` assertions, breaking `tsc`. Nothing blocks it, so don't.

Schema changes follow the `prisma-migration` skill; `prisma migrate dev` is blocked
because it would reset the drifted dev DB.
