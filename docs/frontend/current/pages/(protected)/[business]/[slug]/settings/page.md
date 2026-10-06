# Settings: General

- **Route:** `/[business]/[slug]/settings` · **File:** `frontend/src/routes/(protected)/[business]/[slug]/settings/+page.svelte` (no load file; uses `[slug]` layout data). Section layout: `settings/+layout.svelte`.
- **Area:** Tenant app / settings

## Purpose
Edit the outlet's identity (name, description, logo), contact details, address and two defaults (flat tax rate, timezone). It's also the landing page of the settings area.

## Access
- **Who:** staff session with membership in the business. The UI does no role check on this page. Backend:
  - `PATCH /business/:id` allows `restaurant_owner`, `franchise_owner` and `super_admin`. **Managers get 403** on save.
  - `PATCH /business/:id/logo` allows `restaurant_owner` and `franchise_owner` only.
  - These `/business/:id` routes sit outside `BusinessAccessGuard`, so the controller checks roles itself (`business.controller.ts#validateBusinessAccess`). A wrong role gets a 403 with **no code** ("You do not have permission to perform this action"). A suspended or deleted business gets 403 `BUSINESS_SUSPENDED` / `BUSINESS_DELETED`.
- **Nav visibility:** the desktop sidebar's Settings entry shows only for `owner`/`restaurant_owner` (`lib/constants/sidebar-data.ts`). Mobile bottom-nav does the same. Anyone else can still reach it by URL.
- **Redirects and guards:** only the `[slug]` layout's. `/settings` isn't in `ROUTE_FEATURE_MAP`, so there's no feature gate. See [business-context.md](../../../../../global/business-context.md) and [permissions-and-features.md](../../../../../global/permissions-and-features.md).

## Section layout (`settings/+layout.svelte`)
A nav of every settings section, in four groups. It supplies no data and no guard, and each child page renders its own header.

| Group | Sections (label → route) |
|---|---|
| Business identity | General → `settings` (exact match) · Hours → `settings/hours` · Notifications → `settings/notifications` |
| Money | Payment methods → `settings/payment-methods` · Gateways & UPI → `settings/payments` · Tax → `settings/tax` · Accounting → `settings/accounting` |
| Operations | Online ordering → `settings/online-ordering` · Kitchen stations → `settings/kitchen-stations` · Loyalty → `settings/loyalty` |
| Platform | Features → `settings/features` · API keys → `settings/api-keys` · Assistant usage → `settings/assistant-usage` |

The nav doesn't filter by role, feature or plan. Sections the user can't use (kitchen stations without `kds`, loyalty without `loyalty`, API keys without the `api` plan) are still listed.

## Inputs
- **Route params:** `business` (type), `slug`.
- **Query params:** none.
- **Parent layout data used:** `business` (name, description, logo, `contact`, `address`, `settings.{taxRate,timezone,currency}`), `businessId`, `businessType`. The session user comes from `useSession()`.

## Data loaded
| When | Call | Purpose | Notes |
|---|---|---|---|
| layout | `GET /business/slug/:slug/context` (via `[slug]` layout) | Business record that seeds the form | No page-level fetch. |

## Client state
- Form fields are seeded once from layout data (not reactive to later invalidations):
  - `businessName`, `description`
  - `street`, `city`, `stateRegion`, `postalCode`, `country`. These are discrete fields; an older single comma-joined input mangled addresses.
  - `businessPhone`, `businessEmail`
  - `taxRate`: number, parsed from the string `settings.taxRate`
  - `timezone`: defaults to the browser's zone
- `logo`: string (URL or `data:` URI). `logoSaving`, `saving`.
- Owner name/email are derived from the session and read-only.

## User actions
| Action | Preconditions | Call | On success | On failure |
|---|---|---|---|---|
| Crop/upload logo | image chosen in the cropper | `PATCH /business/:id/logo` `{logo: dataURI}` (`lib/api/business.ts#updateBusinessLogo`) | Saves immediately, independent of the form. Invalidates `app:settings` and `app:business-data`. Toast. | Restores the previous logo preview; toast with message |
| Remove logo | logo set | `PATCH /business/:id/logo` `{logo: ''}` | Logo cleared | As above |
| Unsupported file | non-image picked | none | — | Toast "Unsupported file type" |
| Save changes | — | `PATCH /business/:id` (`#updateBusiness`) with `{name, description?, address{street,city,state,postalCode,country}, contact{email?,phone?,website (passed through)}, settings{timezone, currency (unchanged, default 'INR'), taxRate: String(taxRate)}}` | Invalidates `app:settings` and `app:business-data`; toast | Toast `Failed to save settings: <message>` |

Backend merges `settings` into the stored blob, so payment credentials, loyalty and tax config survive.

## UI states
- **Saving:** save control disabled with progress label. Logo shows "Saving logo…".
- **Forbidden (manager):** only visible as a failure toast after save. Fields stay editable.
- No loading or empty state (data comes from the layout).

## Realtime
None. Mutations invalidate `app:business-data` so the layout (and the logo elsewhere) refresh.

## Validation rules
- Client: tax rate `type=number`, `min 0`, `step 0.1`. Nothing else.
- Server (`UpdateBusinessDto` = `PartialType(CreateBusinessDto)`):
  - `name` 2–100, `description` ≤ 500.
  - `type` is writable here (`@IsEnum(BUSINESS_TYPES)`, owners only). Changing it force-enables the new type's core features, drops features the type doesn't offer and trims extras to the new slot limit (`business.service.ts#update`). The page doesn't send it.
  - When `settings` is sent, the whole nested `SettingsDto` is validated: `timezone` and `currency` are **required and non-empty**, `taxRate` ≤ 10 chars. A blank `taxRate` keeps the stored value (`dto.settings.taxRate || current || '0'`).
  - `settings.serviceCharge` isn't declared in any settings DTO, so the global `whitelist: true` strips it. There's no API that can set it.
  - `status` is rejected with 400 (`@IsEmpty`).
  - `timezone` must be a valid IANA zone (`@IsTimeZone`).
  - `logo` must be a `data:` URI or a valid URL; `blob:` URLs are rejected. Empty string clears it.
  - `taxRate` is a string.

## Navigation
- **Reached from:** sidebar "Settings", the settings section nav, and back links of the other settings pages.
- **Links / goes to:** the other settings sections (via the layout nav). The "Owner" block points users to Account Settings in text only (no link).

## Design references

Visual references (inspiration, not spec; see [design-refs/README.md](../../../../../../design-refs/README.md)): [R13](../../../../../../design-refs/R13-settings-section-form-completion.png)

- **Settings shell (R13 section nav plus one form card per section):** the `settings/+layout.svelte` groups, filtered by `can()`. Sections whose feature is off are hidden or shown as feature-off. Plan-gated sections (API keys → `api`, Kitchen stations → `kitchenDisplay`) carry an upgrade badge for owners and are hidden for everyone else (`SETTINGS-MF-03`).
- **Completion meter → launch readiness (`SETTINGS-SA-04`):** the number of launch essentials done, each derived from real data, with each nav entry marked ready or needs attention.
- **General page cards:** identity (name, description, logo; the logo saves immediately via `PATCH /business/:id/logo`); contact and address (Indian state/UT and 6-digit pincode); defaults (timezone picker, and the flat tax rate with the "rate in effect" note, `SETTINGS-SA-02`).
- **Saving:** the sticky Save sends `PATCH /business/:id`. Managers get read-only cards with no footer (`SETTINGS-MF-01`).
- **Business type:** shown read-only, with "Change type" opening the preview (`SETTINGS-SA-03`); only the launch types are offered.

## Known issues and rebuild notes
- **Role-gate the form:** managers can open it but every save 403s. Make it read-only for managers, or route their edits through `PATCH /business/:id/settings` (which allows managers).
- **Default tax rate here vs the Tax page:** this is `settings.taxRate`, the flat rate. Per the 2026-10-06 decision (FIX-LOG), the tax regime's rate wins when a regime is set, and `settings.taxRate` is the fallback for POS, online and QR. The rebuild should show which one is in effect, or hide this field when a regime is enabled.
- **Free-text timezone:** offer a zone picker; the server rejects invalid zones.
- **Form doesn't re-seed** after invalidation. Seed from reactive data in the rebuild.
- **`contact.website`** is passed through but not editable.
- **Logo is a separate endpoint:** keep it immediate and separate. It's the only path that uploads to the CDN and the only way to clear a logo.

## Must fix in the rebuild

| ID | Priority | Problem today | Required behaviour | Source |
|---|---|---|---|---|
| `SETTINGS-MF-01` | P1 | Managers can edit every field, and each save fails with a codeless 403. | Owners (`restaurant_owner`, `franchise_owner`, `super_admin`) edit identity. Managers get a read-only view, or edit hours and defaults through `PATCH /business/:id/settings`. | `business.controller.ts:155`, `:181` |
| `SETTINGS-MF-02` | P1 | The flat `settings.taxRate` is editable even when a tax regime is on, where it has no effect. | Show which rate is in effect (regime vs flat) and disable the flat field while a regime is enabled. | FIX-LOG Decision 2026-10-06 "One tax-rate source" |
| `SETTINGS-MF-03` | P1 | The settings nav lists every section, whatever the role, feature or plan. | Filter the nav by role, feature (`kds`, `loyalty`, `ai-assistant`) and plan (`api`, `kitchenDisplay`), or show explicit locked states. | `settings/+layout.svelte` |
| `SETTINGS-MF-04` | P1 | Suspended or deleted businesses only show a toast on save. | Handle `BUSINESS_SUSPENDED` / `BUSINESS_DELETED` with a business-level blocked state. | `business.controller.ts#validateBusinessAccess`; README error codes |
| `SETTINGS-MF-05` | P2 | Timezone is free text, and the server rejects invalid zones. | Zone picker. Default to the stored zone, not the browser's. | `business-settings.dto.ts` `@IsTimeZone` |
| `SETTINGS-MF-06` | P2 | The form is seeded once and doesn't re-seed after invalidation. `contact.website` can't be edited. | Seed from reactive data. Expose website. | this page |

## Should add

| ID | Priority | Capability | Backend support | Source |
|---|---|---|---|---|
| `SETTINGS-SA-01` | P0 | Service charge setting (percent of the discounted subtotal). It is now **taxable for every business**, and the help text must say so. | **Needs backend work:** `settings.serviceCharge` is read by `businessPricingSettings` but isn't declared in `SettingsDto` or `UpdateBusinessSettingsDto`, so whitelisting strips it. | `tax/utils/order-pricing.ts:206`; FIX-LOG Decision 2026-10-05 GST |
| `SETTINGS-SA-02` | P1 | "Tax rate in effect" indicator: the regime default when tax is enabled, otherwise the flat rate. Link to Tax settings. | Existing: `GET /tax/settings` plus `settings.taxRate`. | FIX-LOG Decision 2026-10-06 |
| `SETTINGS-SA-03` | P1 | Business-type change with a preview of features added and removed and the new slot limit, behind a confirm. | Existing: `POST /business/:businessId/features/preview-type-change` `{newType}` → `{currentType, newType, willBeDisabled[], willBeAdded[], newSlotLimit}`, then `PATCH /business/:id {type}` (owners or super-admin). | `business.controller.ts:296`; `business.service.ts#previewTypeChange` |
| `SETTINGS-SA-04` | P2 | Setup readiness in the settings nav: each section marked ready or needs attention, and a "N of M launch essentials" count. The essentials are a payment gateway ready (with webhook secret), tax configured, hours set, service charge decided and online ordering on. Each is derived from data, never from a stored flag. | existing reads: `GET /business/:businessId/payment-credentials`, `GET /business/:businessId/tax/settings`, `GET /business/:businessId/online-ordering/settings`, `settings.businessHours` from the context; service charge needs backend work (`SETTINGS-SA-01`) | design-refs R13 |
