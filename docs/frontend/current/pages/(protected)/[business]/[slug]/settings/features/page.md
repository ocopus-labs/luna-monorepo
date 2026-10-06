# Settings: Features

- **Route:** `/[business]/[slug]/settings/features` · **File:** `frontend/src/routes/(protected)/[business]/[slug]/settings/features/+page.svelte` + `+page.ts`
- **Area:** Tenant app / settings / platform (feature toggles)

## Purpose
Turn optional ("extra") features on and off for this business, within the plan's tier and extra-slot limits. Lists the core features, which are always on.

## Access
- **Who:** staff session.
  - `GET /business/:businessId/features` is open to any member and is `@AllowInactiveBusiness`.
  - `POST …/features/enable` and `…/disable` are `@BusinessRoles(restaurant_owner, super_admin)` only. **Franchise owners and managers get 403** (codeless). Role matching is exact, with no hierarchy (`business-access.guard.ts#checkRolesAndPermissions`).
  - The toggle endpoints are not feature-gated themselves, so `FEATURE_GRACE_READONLY` doesn't apply to them. Plan and slot limits are enforced in `business.service.ts`.
- **UI gating:** none by role. Tier-locked features show an upgrade control instead of a toggle.
- **Redirects and guards:** `[slug]` layout only. Global feature-gating rules are in [permissions-and-features.md](../../../../../../global/permissions-and-features.md).

## Inputs
- **Route params:** `business`, `slug`.
- **Query params:** none.
- **Parent layout data used:** `businessId`.

## Data loaded
| When | Call | Purpose | Notes |
|---|---|---|---|
| load (`depends('app:business-features')`) | `GET /business/:businessId/features` (`lib/api/features.ts#getBusinessFeatures`) | `BusinessFeatures` | On error: `features: null` plus the error text shown in place of the page. |

`BusinessFeatures`:
- `enabledFeatures[]`, `coreFeatures[]`
- `availableFeatures[FeatureInfo]`
- `extraSlots`, `extraSlotsUsed`, `extraSlotsRemaining`
- `graceExpiresAt`, `graceActive`
- `tier` (`FREE`/`PRO`/`ENTERPRISE`), `businessType`

`FeatureInfo`: `slug, key, label, description, icon, minimumTier, dependsOn[], isCore, isEnabled`.

## Client state
- `togglingKeys: Set<string>`: per-feature in-flight flag.
- Swap dialog: `swapDialogOpen`, `swapTarget`, `swapSelection`, `isSwapping`.
- Derived:
  - `coreFeatures` / `optionalFeatures`: split on `isCore`.
  - `enabledExtras`.
  - `slotsFullAndFree` = `extraSlots > 0 && extraSlotsRemaining === 0`.
  - `isTierLocked(min, tier)` uses the order FREE < PRO < ENTERPRISE.

## User actions
| Action | Preconditions | Call | On success | On failure |
|---|---|---|---|---|
| Enable feature | not core, not tier-locked, slots available | `POST /business/:businessId/features/enable` `{featureKey: slug}` (`#enableFeature`) | Toast. Invalidates **both** `app:business-features` and `app:business-data`, so the `[slug]` route guard sees the new `enabledFeatures` immediately. | Toast `userFriendlyError` |
| Enable when slots are full | `slotsFullAndFree` | none | Opens the swap dialog listing enabled extras | — |
| Swap | an extra selected | `POST …/features/disable` (selected) **then** `POST …/features/enable` (target) | Toast; same invalidation | Toast. If enable fails after disable, the business is left with one fewer feature (not atomic). |
| Disable feature | not core | `POST …/features/disable` `{featureKey}` | Same as enable | Toast |
| Upgrade | tier-locked, or from the swap dialog | link to `/dashboard/billing` | — | — |

Server-side effects the UI doesn't preview:
- Enabling also enables missing `dependsOn` features. They consume slots too.
- Disabling cascades to the features that depend on it.

## UI states
- **Load failure:** error text only.
- **Grace period** (`graceActive`): banner saying extras are read-only until `graceExpiresAt` and will be auto-disabled unless the plan is upgraded. While the grace period lasts, every non-GET call to a feature-gated endpoint returns 403 `FEATURE_GRACE_READONLY`, on all pages.
- **Slots full:** warning banner; enabling opens the swap flow.
- **Header badges:** tier, and `used/total` extra slots (when `extraSlots > 0`).
- **Per row:** lock marker and "Requires X plan" when tier-locked; "Requires: <slugs>" for dependencies; in-flight state; core rows show a disabled always-on toggle.

## Realtime
None.

## Validation rules
Server errors to surface:
- 400:
  - `Unknown feature`
  - "not available for <type> businesses"
  - "already enabled"
  - "Cannot disable core feature"
  - "is not enabled"
- 403:
  - "requires <TIER> plan"
  - "Not enough feature slots (n/m needed)…": dependencies can push past the limit even when one slot looks free.

## Navigation
- **Reached from:** settings section nav. The dashboard's `?feature_disabled=` banner points users to "Settings > Features".
- **Links / goes to:** `/dashboard/billing` (upgrade). The back link goes to `settings`.

## Design references

Visual references (inspiration, not spec; see [design-refs/README.md](../../../../../../../design-refs/README.md)): [R13](../../../../../../../design-refs/R13-settings-section-form-completion.png)

- **Option cards (R13 radio-card group with an "Upgrade plan" badge):** one card per entry in `availableFeatures` from `GET /business/:businessId/features`, with the label for the type and the description. Each card is in one state: Core (always on), an on/off toggle, or "Requires <minimumTier>" with a link to billing.
- **Limit with count (R13 "2/5"):** `extraSlotsUsed / extraSlots`, shown only when `tier` is FREE.
- **Dependencies:** `dependsOn` appears on the card ("Needs Tables"). Toggling opens the cascade confirm before `POST …/features/enable` or `…/disable` (`SETTINGS-FEATURES-MF-03`).
- **Read-only and grace:** read-only cards for anyone other than `restaurant_owner` and `super_admin`. `graceActive` / `graceExpiresAt` drive a grace notice with a billing link.

## Known issues and rebuild notes
- **Role-gate the toggles:** only `restaurant_owner` and `super_admin` may toggle; everyone else gets 403 today. Show a read-only view to others.
- **Grace period:** handle `FEATURE_GRACE_READONLY` globally (README "Error codes"; [errors.md](../../../../../../global/errors.md)), and link the grace banner to billing.
- **Preview cascades:** before confirming, show which dependencies will be enabled or which dependents will be disabled.
- **Make swap atomic,** or recover when the enable step fails.
- **`POST /business/:businessId/features/preview-type-change` has no UI** (owner or super-admin only). Body `{newType}` → `{currentType, newType, willBeDisabled[{slug,label}], willBeAdded[{slug,label}], newSlotLimit}`. The type change itself already exists: `PATCH /business/:id {type}` (owners) re-validates features. The rebuild should offer it with this preview (see `SETTINGS-FEATURES-SA-01`).
- **"Upgrade to Pro" label** in the swap dialog is hardcoded whatever the current tier.

## Must fix in the rebuild

| ID | Priority | Problem today | Required behaviour | Source |
|---|---|---|---|---|
| `SETTINGS-FEATURES-MF-01` | P0 | Swap is disable-then-enable with no rollback. If enable fails, the business loses a feature (and its cascaded dependents). | Atomic swap (needs a backend endpoint), or re-enable the original on failure and report it. | this page |
| `SETTINGS-FEATURES-MF-02` | P1 | Managers and franchise owners see working toggles that 403. | Read-only view for anyone but `restaurant_owner` and `super_admin`. | `business.controller.ts:262` |
| `SETTINGS-FEATURES-MF-03` | P1 | Enable and disable cascade (dependencies enabled, dependents disabled) without a preview. Slot errors surface as raw text. | Confirm dialog listing the cascade. Map the "Not enough feature slots" and "requires <TIER> plan" 403s to an upgrade prompt. | `business.service.ts#enableFeature` |
| `SETTINGS-FEATURES-MF-04` | P1 | During the grace period the banner doesn't link to billing, and other pages don't handle `FEATURE_GRACE_READONLY`. | Global handler for `FEATURE_GRACE_READONLY` and `FEATURE_DISABLED` (link here). Grace banner with a billing CTA. | `feature-access.guard.ts:36–53` |
| `SETTINGS-FEATURES-MF-05` | P2 | "Upgrade to Pro" is hardcoded. | Name the tier the feature needs (`minimumTier`). | this page |

## Should add

| ID | Priority | Capability | Backend support | Source |
|---|---|---|---|---|
| `SETTINGS-FEATURES-SA-01` | P1 | Business-type change with a preview (features added and removed, new slot limit) and an explicit confirm. | Existing: `POST …/features/preview-type-change` + `PATCH /business/:id {type}`. | `business.controller.ts:296`; `business.service.ts:974` |
