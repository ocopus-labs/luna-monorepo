---
name: feature-gating
description: Gate a capability behind a toggleable business feature using @RequireBusinessFeature and the feature registry, and surface it correctly in the web app (apps/web). Use when adding a feature that only some businesses should get, when a 403 FEATURE_DISABLED appears, or when working on the modular/à-la-carte pricing surface.
---

# Feature gating

This platform's pricing wedge is à-la-carte features — businesses buy what they need
and expand as they grow. That makes the gating layer a revenue surface, not just
plumbing. Get it right.

## Two separate mechanisms — do not conflate them

**Business feature gating (the current path).** Per-business toggles. Enforced live by
the global `FeatureAccessGuard`, which returns 403 `FEATURE_DISABLED` when the business
has not enabled the feature.

```ts
import { RequireBusinessFeature } from 'src/lib/common';

@RequireBusinessFeature('reservations')
@Get()
findAll() { … }
```

**Plan-tier gating (older path).** `@RequireFeature` + `SubscriptionGuard`, keyed off
the subscription plan rather than a per-business toggle. Still present; use it only
when the gate genuinely belongs to the billing tier.

## The registry is authoritative

The slug must exist in `apps/api/src/modules/business/config/feature-registry.ts`.
**A slug not in the registry is a permanent 403** — the guard cannot resolve it, so the
endpoint is dead for every business. This is the single most common mistake; check the
registry before you type the slug.

Current slugs:

| | |
|---|---|
| Core | `pos` `orders` `customers` `menu` `analytics` `team` |
| Restaurant | `tables` `reservations` `qr-ordering` `kds` `delivery` |
| Service verticals | `appointments` `services` `memberships` `classes` `scheduling` |
| Ops | `inventory` `expenses` `loyalty` |
| Platform | `api` `white-label` |

Adding a new feature means adding it to the registry first, in the same PR.

## Web side (apps/web)

A gated endpoint needs a gated UI. Do not render a nav entry, button, or page for a
feature the business has not enabled — a 403 the user cannot act on is a bug, not
graceful degradation.

- Read gating from the capability map in `packages/domain` (generated from the API's
  `@BusinessRoles` / `@RequireBusinessFeature` decorators, PRD 00 §4) together with the
  business's enabled features from the business context the staff layout
  loads, and branch on it.
- Handle `FEATURE_DISABLED` explicitly where a race is possible (feature disabled
  between page load and action) — show an upgrade/enable affordance, not a generic
  error toast.

## Naming

Use generic, vertical-neutral slugs. The platform serves salons, gyms, and clinics as
well as restaurants, and `business-adapter.ts` maps business-specific terms ("order" →
"appointment") onto generic permission resources (`operations`, `catalog`,
`scheduling`). A slug named after a restaurant concept will read wrong for every other
vertical.

## Checklist

- [ ] Slug exists in `feature-registry.ts`
- [ ] `@RequireBusinessFeature('<slug>')` on every endpoint of the capability, not just
      the entry point
- [ ] Role floor (`@BusinessRoles`) set independently — gating is not authorization
- [ ] The web app hides the surface when the feature is off
- [ ] `FEATURE_DISABLED` handled where a race is possible
- [ ] Slug reads sensibly for a salon and a gym, not only a restaurant
