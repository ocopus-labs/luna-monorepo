# Business setup (onboarding wizard)

- **Route:** `/business/setup` · **File:** `frontend/src/routes/(protected)/business/setup/+page.svelte` (no load file; steps in `frontend/src/lib/components/business-setup/*`)
- **Area:** `(protected)/business`: onboarding a new business or a franchise location

## Purpose
A multi-step wizard that creates a business and then optionally configures its features, menu, tables, payment methods and tax. It ends by launching the user into the new business's POS. Progress is resumable across reloads and devices.

## Access
- **Who:** any signed-in user. There's no role check, because creating a business makes the caller its owner.
- **Backend gates:**
  - **Create:** `POST /business` enforces the plan location limit and returns 403 `Location limit reached (x/y). Please upgrade…`. Under a franchise, the franchise's plan applies.
  - **Feature toggles:** `@BusinessRoles(RESTAURANT_OWNER, SUPER_ADMIN)`.
  - **Payment credentials and QR settings:** owner, franchise owner or manager.
- **Redirects and guards:** `(protected)/+layout.server.ts` returns `307` to `/login?returnTo=…` when there's no session. The page renders its own full-screen shell (outside the dashboard layout), with a user block and a **Log out** action.

## Inputs
- **Route params:** none.
- **Query params** (set when the wizard is opened from a franchise's Locations page):
  - `franchise`: the franchise id. When present, the business is created under the franchise.
  - `franchiseSlug`: where Cancel returns to.
  - `franchiseName`: used in the banner ("This location will be added to … and inherit its settings").
- **Parent layout data used:** session (`useSession()`), which provides the user's name, email and avatar. `user.email` is sent as the business contact email.

## Steps
Steps are identified **by id, never by index**. `tables` is hidden for types whose `BUSINESS_TYPE_CONFIG[type].features` lacks `tables` (only restaurant, cafe and bar have it).

| # | id | Component | Required? | Persists to |
|---|---|---|---|---|
| 1 | `essentials` | `business-essentials-step.svelte` + `first-store-step.svelte` (both rendered on step 1) | Yes. Next validates the step and creates the business. | `POST /business` or `POST /franchise/:id/businesses/create`. On resume: `PATCH /business/:id`. |
| 2 | `features` | inline in `+page.svelte` | Skippable | `POST /business/:id/features/enable` and `/disable` |
| 3 | `menu` | `menu-setup-step.svelte` | Skippable | menu endpoints (below) |
| 4 | `tables` | `tables-setup-step.svelte` | Skippable, and hidden for non-table types | `POST /business/:id/tables/bulk` |
| 5 | `payment` | `payment-tax-step.svelte` | **No Skip action.** Next saves it first. | `PATCH /business/:id/settings`, `PUT /business/:id/qr/settings`, `PUT /business/:id/tax/settings` |
| 6 | `launch` | `review-launch-step.svelte` | — | `PATCH /business/:id/onboarding {…, complete: true}` |

### Step 1: essentials (`businessEssentialsSchema`, zod)
| Field | Rule (client) | Notes |
|---|---|---|
| `businessName` | string, min 2 ("at least 2 characters"), max 100 | Server: `@MinLength(2) @MaxLength(100)` |
| `businessType` | min 1 ("Please select a business type") | Options come from `VALID_BUSINESS_TYPES` (10 types) with labels from `BUSINESS_TYPE_CONFIG` (`lib/types/business.ts`). Server: `@IsEnum(BUSINESS_TYPES)`. |
| `restaurantSubType` | optional | Only shown when the type is `restaurant`, and reset when the type changes. Options: fine-dining, casual-dining, quick-service, fast-casual, cafe, bar, bakery, pizzeria, buffet, ghost-kitchen, other. `food-truck` is deliberately absent because it's a top-level type. Server: max 100. |
| `businessDescription` | optional | Server: max 500, which isn't enforced client-side |
| `businessLogo` | optional | Image cropper. It produces a compressed **base64 data URL**. Server: `@IsUrl()` unless the value starts with `data:`, which is uploaded to Cloudinary (see notes). |
| `country` | min 1 | Options: `us`, `ca`, `uk`, `in`, `au`. Choosing one auto-fills `timezone` and `currency` from `REGION_CONFIGS[country]` if they're empty. |
| `city` | optional | — |
| `timezone` | min 1 | 8 fixed IANA zones. Server: `@IsTimeZone()`. |
| `currency` | min 1 | USD, EUR, GBP, INR, CAD, AUD |

The location details are part of the same step (`locationDetailsSchema`, zod; "all optional"):

| Field | Rule |
|---|---|
| `address` | optional; sent as `address.street` |
| `phone` | optional; sent as `contact.phone` |
| `taxRate` | optional; when present, a number from 0 to 100 ("Tax rate must be a number between 0 and 100"). Sent as `settings.taxRate` (string, default `'0'`). |

On failure, errors are mapped to `errors[field]` (the first issue per path) and shown per field, with a toast "Please fix the errors before continuing".

Create payload:
```
{ name, type, description?, logo?, subType?,
  address: { street?, city?, country },
  contact: { email: user.email?, phone? },
  settings: { timezone, currency, taxRate } }
```
- On success, the page stores `businessId`, `businessSlug` and `businessTypeResult` and toasts "Business created!" (or "Location created and added to the franchise!").
- If the error message contains "duplicate" or "already exists", the toast reads "A business with this name already exists". Otherwise it shows the server message.
- On resume, when `businessId` is already set, the page sends the same fields (without `type` and `logo`) with `PATCH /business/:id` (`business.ts#updateBusiness`) instead of creating. The type picker stays editable, so a changed type is silently dropped.

### Step 2: features
The available extras, defaults and free slot counts are **hardcoded in the page** (`featureConfig`). Compared with the backend `feature-registry.ts` `BUSINESS_TYPE_CONFIGS`:

| Type | UI offers | UI defaults / slots | Backend defaults / free slots | Drift |
|---|---|---|---|---|
| restaurant | tables, menu, inventory, expenses, loyalty, team | tables, menu / 3 | tables, menu / 3 | The UI doesn't offer kds, reservations, qr-ordering, analytics, delivery, scheduling or ai-assistant |
| cafe | tables, menu, inventory, expenses, loyalty, team | menu / 2 | menu / 2 | The UI doesn't offer reservations, analytics, delivery, scheduling or ai-assistant |
| bar | tables, menu, inventory, expenses, loyalty, team | tables, menu / 3 | same | The UI doesn't offer analytics, scheduling or ai-assistant |
| salon / spa | appointments, services, inventory, expenses, loyalty, team | appointments, services / 3 | same | The UI doesn't offer analytics, scheduling or ai-assistant |
| gym | memberships, classes, inventory, expenses, loyalty, team | memberships, classes / 3 | same | The UI doesn't offer menu, analytics, scheduling or ai-assistant |
| clinic | appointments, services, inventory, expenses, team | appointments, services / 3 | same | The UI doesn't offer analytics, scheduling or ai-assistant |
| retail | inventory, loyalty, expenses, team | **inventory** / 2 | **inventory, menu** / 2 | **The defaults differ.** The backend already uses both slots, and the UI can't show `menu`. |
| food_truck | menu, delivery, inventory, expenses | menu / 2 | menu / 2 | The UI doesn't offer analytics or ai-assistant |
| other | menu (labelled "Catalog"), inventory, expenses, loyalty, team | none / 2 | none / 2 | The UI doesn't offer analytics, scheduling or ai-assistant |

- **Seeding:** once a type is chosen and nothing is picked, `selectedExtras` is seeded from the defaults. The read is untracked, which avoids an effect loop for types with empty defaults.
- **Toggling:** an extra can't be added once `selectedExtras.length` reaches `slots`. Unpicked options are then disabled. A counter shows "`n/slots` slots used" with the copy "extras for your free plan".
- **On Next:**
  - The page enables `selected − defaults` and disables `defaults − selected`, one call at a time.
  - Any failure shows a toast ("Some features couldn't be applied: … You can set them in Settings > Features") but still advances.
  - The server can reject an enable with 400 "Not enough feature slots (x/y needed). Upgrade your plan or disable another feature." Paid plans have 999 slots.

### Step 3: menu (three modes)
| Mode | Input and client rules | Calls |
|---|---|---|
| Template | Pick one template from those relevant to the type: restaurant → indian, italian, fast-food; cafe → cafe, bakery; bar → bar; salon → salon; gym → gym; any other type → all 8. Required ("Select a template first"). | `POST /business/:id/menu/seed-template {template}` → `{itemsCreated, categoriesCreated}` |
| Manual | Name required. Price is a number above 0 ("Enter a valid price"). Category is free text, default "General". | The first time: `POST /business/:id/menu/seed-categories`, then `GET /business/:id/menu`. Each item: `GET /business/:id/menu`, then `POST /business/:id/menu/items {name, price, categoryId, isAvailable: true}`. The category is matched case-insensitively by name, otherwise the **first category** is used. |
| CSV import | Paste lines of `name, price, category, description`. Rows with a price of 0 or less are dropped. Category defaults to "General". If nothing is left: "No valid items found…". | `POST /business/:id/menu/import {items[]}` → `{itemsCreated, categoriesCreated}` |

Any success sets `completed = true` and a `summary` such as "Created N items across M categories" or "N items added manually". Template and CSV are disabled once the step is completed.

### Step 4: tables
- **Count:** a preset (4, 8, 12, 16 or 20) or a custom value from 1 to 50. Out-of-range custom values are ignored and the last valid count is kept. Default 8.
- **Seats:** "Default seats per table", from 1 to 20 (HTML min/max only). Default 4.
- A preview grid of `T1…Tn`.
- `POST /business/:id/tables/bulk {count, defaultCapacity}` sets `completed` and the summary "N tables, seats C".
- Once completed, the form is replaced by the success message.

### Step 5: payment and tax
- **Payment methods:**
  - Toggles for cash (default on), UPI and card.
  - UPI on requires a VPA ("Enter your UPI ID, or turn UPI off.").
- **Tax regime:**
  - `none`, `gst` (India), `vat` or `sales_tax` (US).
  - Choosing a regime overwrites the rate: GST is 5% for restaurant, cafe, bar, bakery and fast-food, otherwise 18%. VAT is 20%, sales tax is 8%, none is 0.
  - The rate field is a number input (step 0.1).
  - GSTIN is free text and only shown for GST.
- **`save()`** runs on the step's own Save action and, unless already completed, on Next:
  1. `PATCH /business/:id/settings {paymentMethods: ['cash'|'upi'|'card'…]}`
  2. `PUT /business/:id/qr/settings {enabled: acceptUpi, vpa}`. The UPI VPA lives in QR settings, and `qr.service` requires it.
  3. `PUT /business/:id/tax/settings`, either `{enabled: false}` or `{enabled: true, regime, defaultTaxRate, registrationNumber?}`.
- **Regime mapping:** `gst → gst_india`; `sales_tax → sales_tax_us`; `vat → vat_uk` if `country.toUpperCase() === 'GB'`, otherwise `vat_eu`.
- On failure the wizard stays on this step.

### Step 6: review and launch
- Lists Menu, Tables and Payment & Tax, each marked done (with its summary) or not set up.
- Rows that aren't done link to the matching business route:
  - Menu: `/{type}/{slug}/menu/items`
  - Tables: `/{type}/{slug}/tables/layout`
  - Payment & Tax: `/{type}/{slug}/settings/payments`
- **Launch** first awaits `PATCH /business/:id/onboarding {…state, complete: true}`, then clears local progress. It then goes to `/{type}/{slug}/pos/new-order?tour=true`.

## Data loaded
| When | Call | Purpose | Notes |
|---|---|---|---|
| when `businessId` is first set (resume or create) | `GET /business/:id/onboarding` (`onboarding.ts#getOnboardingStatus`) | Hydrate the server-side progress | Restores the completed flags, summaries and `selectedFeatures`. `currentStepId` and `furthestStepId` only move the user **forward**. Errors are ignored and the local cache is used. |

## Client state
- **Steps:** `currentStep` and `highestStepReached` (indexes into `visibleSteps`). `currentStepId` is derived. `stepAnnouncement` is announced through an aria-live region.
- **Business:** `businessId`, `businessSlug` and `businessTypeResult`, set after creation.
- **Form fields:** the step 1 fields above, `selectedExtras`, and the per-step `{menu,tables,payment}Completed` flags and summaries.
- **Persistence** (storage keys are listed in [client-storage.md](../../../../global/client-storage.md)):
  - `localStorage['onboarding-wizard']` holds all of the above. It's written debounced (500ms) on any change and read synchronously at startup.
  - Once the business exists, **the server is the source of truth**. `syncProgress()` sends `PATCH /business/:id/onboarding` (`onboarding.ts#updateOnboardingState`) with `{currentStepId, furthestStepId, completed{menu,tables,payment}, summaries, selectedFeatures}`. It's fire-and-forget on every Next, and errors are swallowed. The server merges partial state.
  - `clearProgress()` removes the localStorage key and the legacy `sessionStorage['business-setup-progress']`. It runs on Launch and on Log out.
- **Related:** the dashboard's `ResumeSetupBanner` reads `GET /onboarding/incomplete`, which returns businesses owned by the user with unfinished setup. It reopens this page. See [dashboard](../../dashboard/page.md).

## User actions
| Action | Preconditions | Call | On success | On failure |
|---|---|---|---|---|
| Create & Continue / Next (step 1) | Essentials schema passes | `POST /business` (`business.ts#createBusiness`), or `POST /franchise/:id/businesses/create` (single transaction, no orphaned business), or `PATCH /business/:id` on resume | Advance, sync progress | Toast, stay |
| Next (features) | — | enable/disable loop | Advance | Toast, still advances |
| Next (payment) | not yet completed | `save()` (3 calls) | Advance | Stay |
| Next (other steps) | — | `PATCH …/onboarding` (not awaited) | Advance, focus the step heading | — |
| Skip for now | Step isn't essentials or payment | none, **and no progress sync** | Advance | — |
| Back | Step > 0 | none | Previous step | — |
| Jump to a step (step list) | Index ≤ `highestStepReached` | none | That step | — |
| Cancel (step 1) | — | none | `/franchise/{franchiseSlug}/locations`, or `/dashboard` | — |
| Log out | — | Better Auth `signOut` | Clears progress, toast, `/login` | Toast "Failed to logout" |
| Launch | Launch step | `PATCH …/onboarding {complete: true}` | POS with `?tour=true` | The sync error is swallowed and the user is still navigated |

## UI states
- **Submitting:** Next is disabled with a spinner, labelled "Create & Continue" before creation and "Next" after.
- **Step completed:** a success message in the menu, tables and payment steps. The tables form is hidden once done.
- **Session pending:** a skeleton in the user block.
- **Franchise mode:** the title becomes "Add Location" with the franchise banner, and Cancel returns to the franchise's Locations page.
- **Offline / server unreachable:** hydration and sync fail silently and the wizard keeps working from localStorage. Creating the business still needs the network.

## Realtime
None.

## Validation rules
- **Client:** the zod schemas and per-step rules above.
- **Server rules the UI must surface:**
  - name 2–100 characters
  - type in `BUSINESS_TYPES`
  - description ≤ 500 characters
  - `logo` must be a URL or a `data:` image
  - `country` required
  - `timezone` must be a valid IANA zone
  - plan location limit (403)
  - feature slot limit (400)
  - `FEATURE_DISABLED` on gated endpoints if a feature was turned off

## Navigation
- **Reached from:**
  - Add business / Create business on the dashboard and businesses list
  - the resume-setup banner
  - the franchise Locations "add location" action (with the `franchise*` params)
- **Links / goes to:**
  - `/{type}/{slug}/pos/new-order?tour=true`
  - the per-step business routes listed under step 6
  - `/dashboard`
  - `/franchise/{slug}/locations`
  - `/login`

## Design references

Visual references (inspiration, not spec; see [design-refs/README.md](../../../../../design-refs/README.md)): [R13](../../../../../design-refs/R13-settings-section-form-completion.png) · [R14](../../../../../design-refs/R14-quick-start-locked-dashboard.png)

- **Step nav (R13 section nav):** lists the visible steps by id with each step's state from `GET /business/:businessId/onboarding` (`completed`, `skippedStepIds`, `currentStepId`, `furthestStepId`). R13's completion meter becomes "N of M steps done", derived from that state, never a stored percentage. Jumping is allowed only up to `furthestStepId` (`BUSINESS-SETUP-SA-03`).
- **Footer (R13 Back / Save and continue):** maps to Back and Next. Next awaits the step's own save (create, feature apply, the payment/tax saves, `PATCH …/onboarding`) and stays on the step if it fails. Where Skip is allowed it sits beside them and syncs `skippedStepIds`.
- **Features step (R13 option cards, "Upgrade plan" badge, "2/5" limit):** one card per extra from `GET /business/:businessId/features`. Extras above the owner's tier show "Requires <minimumTier>" with an upgrade link instead of a toggle. The counter is `extraSlotsUsed / extraSlots` and appears only on FREE (`BUSINESS-SETUP-SA-04`).
- **Radio cards:** business type uses radio cards limited to the launch types (restaurant, cafe, bar, food truck) and is locked after creation. Tax uses radio cards for "Collect GST" vs "Don't collect tax", with GST shown read-only and no example tax totals.
- **Review (R14 quick-start cards):** the optional steps and the "Recommended next" items render as checklist cards, each marked done or skipped with its summary and a Continue link to the tenant route. Every state comes from server data (`BUSINESS-SETUP-SA-05`). Don't copy R14's KYB and director steps: they don't exist here.

## Known issues and rebuild notes
- **Business-type parity is enforced by a lint guard** (see [domain-constants.md](../../../../global/domain-constants.md)).
  - The type list must equal the backend `BUSINESS_TYPES` in `business-types.config.ts`: restaurant, cafe, bar, food_truck, salon, spa, gym, retail, clinic, other (10). It matches today.
  - `frontend/scripts/check-business-types.mjs` (part of `npm run lint:guards`) diffs the two.
  - Why it matters: `[business]/[slug]/+layout.server.ts` redirects any type outside `VALID_BUSINESS_TYPES` to `/`. A type offered here but missing there creates a business its owner can't open. That has happened before with salon, spa, gym and clinic.
  - The rebuild should keep one shared list (a monorepo package), plus the backend `feature-registry.ts` and `business-adapter.ts`.
- **The feature catalogue is duplicated and drifting.** See the step 2 table. Retail's defaults differ: the UI thinks a slot is free, so enabling a second extra hits the server's slot limit, and `menu` is invisible. The UI also shows the free-plan slot count even on paid plans (where there are 999 slots), and hides most backend-available features. The rebuild should read `GET /business/:businessId/features` (which already exists) instead of hardcoding.
- **Logo upload works, but only on create.** `CreateBusinessDto.logo` skips `@IsUrl()` for `data:` values (`@ValidateIf`), and `BusinessService.create` uploads them; an upload failure fails the whole create. On resume the PATCH omits `logo`, so a logo changed after creation is silently dropped. Use `PATCH /business/:id/logo` (`business.ts#updateBusinessLogo`) for that.
- **Location details are never validated.** `first-store-step.validate()` is never called, so an invalid `taxRate` is sent unvalidated. Its `settings.taxRate` (a flat value) is also separate from the step 5 tax engine (`settings.tax`). Drop it from step 1.
- **The UK VAT mapping never fires.** `toApiRegime` checks `country === 'GB'`, but the country values are lowercase `uk`, so UK businesses get `vat_eu`.
- **Tax maths stays on the server.** The wizard only stores a regime and a default rate.
- **Manual menu add has two problems.** A typed category that doesn't exist silently falls back to the first category instead of being created. Each add also re-reads `GET /business/:id/menu`, which the 30s client cache may serve stale.
- **The CSV parser is naive.** It splits on commas with no quoting, so a name or description containing a comma breaks the row.
- **"Skip for now" doesn't sync progress.** A skipped step isn't recorded server-side until the next Next. `skippedStepIds` exists in `OnboardingState` but is never sent.
- **Launch ignores sync failures.** It always navigates even if `complete: true` failed, which leaves the business in the "incomplete" banner list.
- **The local cache isn't scoped to the user.** `localStorage['onboarding-wizard']` isn't keyed by user, so a second account on the same browser resumes the first account's business (`businessId`). Key it by user id.
- **Tables follow the type, not the selection.** The tables step is shown based on the type, even if the user unticks the `tables` feature in step 2. The review row "Tables" also shows for non-table types.
- **The menu step shows for every type,** including salon, spa and clinic, where the catalogue is `services`. The salon and gym templates exist, but the copy says "menu". Use `getResourceLabel` or the business adapter labels.
- **Franchise locations land on the POS.** After launch, a location created from a franchise goes to the POS instead of returning to the franchise.

## Must fix in the rebuild

| ID | Priority | Problem today | Required behaviour | Source |
|---|---|---|---|---|
| `BUSINESS-SETUP-MF-01` | P0 | `localStorage[onboarding-wizard]` isn't keyed by user; a second account on the device resumes the first account's business, address and phone. | Key by user id; clear on sign-out from anywhere. | `setup/+page.svelte:52` |
| `BUSINESS-SETUP-MF-02` | P0 | UK VAT never maps (`GB` vs the stored `uk`), so UK businesses get `vat_eu` rates. | Map from the shared country list. | `payment-tax-step.svelte:64` |
| `BUSINESS-SETUP-MF-03` | P1 | The feature step is hardcoded and drifts (retail defaults, hidden features, free slots shown on paid plans). | Drive it from `GET /business/:businessId/features`. | Step 2 table |
| `BUSINESS-SETUP-MF-04` | P1 | On resume the type picker is editable but `type` isn't sent; the change is silently dropped. | Lock the type, or run the type-change preview (SA-01). | `setup/+page.svelte:586` |
| `BUSINESS-SETUP-MF-05` | P1 | `first-store-step.validate()` is never called; its flat `taxRate` bypasses the tax engine. | Drop the field; tax lives in step 5 only. | Known issues |
| `BUSINESS-SETUP-MF-06` | P1 | Launch navigates even if `complete: true` failed; the business stays in the resume banner. | Await and surface the failure. | Known issues |
| `BUSINESS-SETUP-MF-07` | P1 | Create errors are matched on message text; the location-limit 403 is shown raw. | Handle by code with an upgrade path into plan change. | `setup/+page.svelte:566-574` |
| `BUSINESS-SETUP-MF-08` | P2 | A logo changed on resume is dropped (PATCH omits `logo`). | Use `PATCH /business/:id/logo`. | Known issues |
| `BUSINESS-SETUP-MF-09` | P2 | Manual menu add falls back to the first category and re-reads a cached menu; CSV parsing ignores quotes. | Create missing categories; proper CSV parsing. | Step 3 |
| `BUSINESS-SETUP-MF-10` | P2 | Skip doesn't sync; `skippedStepIds` is never sent. | Sync on skip. | Known issues |
| `BUSINESS-SETUP-MF-11` | P2 | The tables step follows the type, not the feature choice; menu copy appears for service businesses; franchise locations land on the POS. | Follow enabled features and adapter labels; return franchise locations to the franchise. | Known issues |

## Should add

| ID | Priority | Capability | Backend support | Source |
|---|---|---|---|---|
| `BUSINESS-SETUP-SA-01` | P1 | Business-type change preview on resume: `POST /business/:businessId/features/preview-type-change {newType}` (owner or super admin) shows `willBeDisabled`, `willBeAdded`, `newSlotLimit`, then `PATCH /business/:id {type}`. | existing | `business.controller.ts:296` |
| `BUSINESS-SETUP-SA-02` | P1 | Pre-check the location limit (`GET /subscription/usage` `locationsCount`/`locationLimit`) before step 1. | existing | Access |
| `BUSINESS-SETUP-SA-03` | P1 | Step nav showing each step's server state (done with summary, skipped, current, not reached) and "N of M steps done". | existing: `GET` / `PATCH /business/:businessId/onboarding` (`completed`, `skippedStepIds`, `currentStepId`, `furthestStepId`) | design-refs R13 |
| `BUSINESS-SETUP-SA-04` | P1 | Plan-gated extras on the features step: "Requires <tier>" badge with an upgrade link instead of a toggle, `dependsOn` shown on the card, and the slot counter only on FREE. | existing: `GET /business/:businessId/features` (`availableFeatures[].minimumTier`, `dependsOn`, `extraSlots`, `extraSlotsUsed`, `tier`) | design-refs R13 |
| `BUSINESS-SETUP-SA-05` | P1 | "Recommended next" checklist on review, with each item's state read from data: payment gateway ready, hours set, service charge set. | existing: `GET /business/:businessId/payment-credentials` and `settings.businessHours` from `GET /business/slug/:slug/context`; service charge needs backend work (`SETTINGS-SA-01`) | design-refs R14 |
