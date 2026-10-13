# PRD 02 — Onboarding and business setup

- **Status:** Draft · **Owner:** product · **Last updated:** 2026-10-06
- **Scope:** parity with the current app plus every audit fix and launch decision. Planned features that don't exist yet are out of scope (see GAPS.md "Out of scope", including its 2026-10-06 update).
- **Builds on:** [00-foundations.md](00-foundations.md) for personas, roles, tenancy, errors, data-fetching, design system and shared packages. Don't restate those here; reference them by section.

## 1. Problem and goals

The setup wizard creates a business and walks the owner through features, catalog, tables, payments and tax. Today its feature catalogue is hardcoded and drifts from the backend, UK VAT never maps, the local draft isn't scoped to the user (a second account resumes the first account's business), the type picker silently drops changes on resume, and launch ignores a failed "complete" (`BUSINESS-SETUP-MF-01..11`).

| # | Goal | Measured by |
|---|---|---|
| G1 | Every **launch** business type (`restaurant`, `cafe`, `bar`, `food_truck`; decision 2026-10-06, restaurant-only launch) can be created, opened and configured, with exactly the features the backend offers for that type; no other type can be chosen | E2E per launch type (4): create → features step lists the backend's `availableFeatures` → launch opens the tenant app; the type picker offers exactly those 4 |
| G2 | No user ever resumes another user's draft or business | E2E: user A's draft is invisible to user B on the same device |
| G3 | Tax regime always matches the chosen country and only backend regime ids are sent; at launch every business is Indian and gets GST (`gst_india`) | Unit test of the generic country → regime map; E2E for India (the only launch country, decision 2026-10-06 India-only launch) |
| G4 | Progress survives reloads and devices; "complete" is never assumed | E2E: resume on a second browser from the dashboard banner; launch failure keeps the user on the launch step |
| G5 | The wizard never shows a control the user's role or plan can't use | Franchise-owner and FREE-plan fixtures show read-only/upgrade states, not 403 toasts |

## 2. Personas and roles

Personas: **owner** (creating a standalone business; becomes `restaurant_owner`) and **franchise owner** (adding a location; the backend also writes a direct `restaurant_owner` row, but the resolved role is `franchise_owner`, which outranks it — 00 §2.3 R4).

| Capability | Endpoint | Roles allowed (exact) | Feature / plan gate | Source |
|---|---|---|---|---|
| Create business | `POST /business` | any signed-in user | plan location limit (403) | `business/setup` §Access |
| Create franchise location | `POST /franchise/:id/businesses/create` | `franchise_owner` of that franchise | franchise plan's location limit | `franchise.service.ts#createBusiness` |
| Update essentials (resume) | `PATCH /business/:id` | `restaurant_owner`, `franchise_owner`, `super_admin` | — | `business.controller.ts` |
| Logo | `PATCH /business/:id/logo` | `restaurant_owner`, `franchise_owner` | — | same |
| Read features | `GET /business/:businessId/features` | any member | `@AllowInactiveBusiness` | same |
| Toggle features | `POST …/features/enable`, `/disable` | `restaurant_owner`, `super_admin` today; **`franchise_owner` added** on the three feature routes (Q63, BE dependency in §11) | tier + slots in service | same |
| Seed / import / add catalog | `POST …/menu/seed-template`, `/seed-categories`, `/import`, `/items`, `/categories` | `super_admin`, `franchise_owner`, `restaurant_owner`, `manager` | `menu` or `services` (`@RequireBusinessFeature`, decided) | `menu.controller.ts` |
| Tables bulk | `POST …/tables/bulk` | `restaurant_owner`, `franchise_owner`, `manager` | `tables` | `table.controller.ts` |
| Payment methods | `PATCH /business/:id/settings` | `restaurant_owner`, `franchise_owner`, `manager` | — | `business.controller.ts` |
| UPI (QR settings) | `PUT …/qr/settings` | `super_admin`, `franchise_owner`, `restaurant_owner`, `manager` | — | `settings/payments` doc |
| Tax | `GET …/tax/regimes`, `PUT …/tax/settings`, `POST …/tax/validate` | `super_admin`, `franchise_owner`, `restaurant_owner`, `manager` | — | `settings/tax` doc |
| Progress | `GET/PATCH …/onboarding`, `GET /onboarding/incomplete` | the owner | — | `business/setup` §Data loaded |

Every control in the wizard evaluates these through the capability map (00 §4). Once the backend adds `FRANCHISE_OWNER` to the feature routes (Q63), a franchise owner toggles features like an owner; until then the capability map denies it and the step is read-only (ONB-FR-12, §9 edge case 1).

## 3. Scope

- **In:** `/business/setup` ([current doc](../current/pages/(protected)/business/setup/page.md)) in standalone and franchise mode; resume from the dashboard banner (`GET /onboarding/incomplete`; the banner's placement belongs to the account-dashboard PRD, its resume behaviour is here); hand-off to the plan intent from PRD 01 (`AUTH-FR-10`).
- **Out / non-goals:** changing business type after creation (PRD 16 `SET` type-change with preview); gateway credentials, service charge, hours, loyalty (PRD 16; linked from the launch checklist); franchise creation itself (PRD 17); POS tour content (PRD 03); full catalog management (PRD 08).
- **Out at launch (decision 2026-10-06: restaurant-only launch):** the business types `salon`, `spa`, `gym`, `retail`, `clinic` and `other` are **hidden** from the type picker (the backend keeps them, and the domain list stays complete); the launch config in 00 `FND-FR-113` (`launchBusinessTypes`) limits the picker to `restaurant`, `cafe`, `bar` and `food_truck`. With them go the services/products catalog vocabulary (ONB-FR-13, deferred), the service-type templates and the "Hours required for bookings" review item.
- **Out at launch (decision 2026-10-06 India-only launch, Q71):** countries other than India, currencies other than INR, and the VAT, US sales-tax and custom regimes are **hidden at launch** (the generic code, domain lists and regime blocks stay; the launch config in 00 `FND-FR-113` limits what is offered). US nexus states are not shown.

## 4. User stories

- `ONB-US-01`: As a new owner, I want to create my business with the right type, currency and timezone, so that prices and times are correct from day one.
- `ONB-US-02`: As an owner, I want to choose from the features my business type and plan actually support, so that I don't pick something the server rejects.
- `ONB-US-03`: As an owner, I want to seed my catalog from a template, by hand or from a spreadsheet, so that I can take orders quickly.
- `ONB-US-04`: As a restaurant owner, I want to create my tables in one step, so that table service works immediately.
- `ONB-US-05`: As an owner, I want my tax regime and payment methods set correctly for my country, so that customers are charged the right tax.
- `ONB-US-06`: As an owner, I want to stop and continue later on any device, so that setup fits my day.
- `ONB-US-07`: As a franchise owner, I want to add a location and return to my franchise when done, so that I can add several in a row.

## 5. Functional requirements

### 5.1 Entry, access and shell
| ID | Requirement | Acceptance criteria (testable) | Traces to |
|---|---|---|---|
| `ONB-FR-01` | Entry modes: **new** (`/business/setup`), **resume** (`/business/setup?resume=<businessId>`, from the dashboard banner or the user's own local draft), **franchise location** (`?franchise=<id>&franchiseSlug=<slug>`). In franchise mode the franchise name is loaded from `GET /franchise` (not taken from the query), and a non-owner of that franchise sees "Only the franchise owner can add locations" with a link back. | `?franchiseName=<script>` has no effect; a franchise manager is refused before step 1. | `BUSINESS-SETUP-MF-11`, 00 `FND-FR-22` |
| `ONB-FR-02` | Location-limit pre-check before step 1 (standalone): `GET /subscription/usage` (`locationsCount`, `locationLimit`). At the limit, show the upgrade state (00 §4.3) with a link into plan change (`/dashboard/billing`), and don't render the form. The server 403 ("Location limit reached") is still handled on submit with the same state and the server message. | Fixture at limit: upgrade state, no form; race (limit reached on submit) shows the same state. | `BUSINESS-SETUP-MF-07`, `BUSINESS-SETUP-SA-02` |
| `ONB-FR-03` | Steps are identified by id: `essentials`, `features`, `catalog`, `tables`, `payment`, `launch`. Visible steps are derived: `catalog` only when `menu` is enabled after the features step (`services` is deferred with the restaurant-only launch; no launch type offers it); `tables` only when `tables` is enabled. A stepper shows reached steps (jump back allowed, never forward past `furthestStepId`); on each step change focus moves to the step heading and the change is announced. | Unticking `tables` removes the tables step; a cafe shows "Menu" as the catalog step label. | `BUSINESS-SETUP-MF-11` |
| `ONB-FR-04` | The wizard has its own shell with the user block and **Sign out**, which runs `signOutEverywhere()` (00 `FND-FR-76`) and therefore clears the draft. **Cancel** (step 1, before creation) returns to `/franchise/{slug}/locations` in franchise mode, otherwise `/dashboard`. | Sign out from the wizard leaves no `onboarding-wizard` key. | `BUSINESS-SETUP-MF-01`, GAPS-06 |

### 5.2 Step 1 — essentials
| ID | Requirement | Acceptance criteria (testable) | Traces to |
|---|---|---|---|
| `ONB-FR-05` | Fields, validated by the `packages/validation` `createBusinessSchema` (mirrors `CreateBusinessDto`): name 2–100; type from `packages/domain` `BUSINESS_TYPES` (10) **filtered by the launch config to the 4 food types** (`restaurant`, `cafe`, `bar`, `food_truck`; decision 2026-10-06, restaurant-only launch) with domain labels and descriptions; restaurant subtype (only for `restaurant`, from domain `RESTAURANT_SUBTYPES`, reset on type change); description ≤ 500; logo (crop → compressed data URL); country (domain country list filtered by the launch config: **India only at launch**, shown read-only); street address; city; state/UT (domain Indian states list); 6-digit pincode (`^[1-9][0-9]{5}$`, sent as `address.postalCode`); phone; timezone (IANA picker, prefilled from the country: `Asia/Kolkata`); currency (prefilled from the country: INR, read-only at launch). There is **no tax-rate field** here. Errors show per field on Next. | The type picker offers exactly Restaurant, Cafe, Bar and Food truck (no salon, spa, gym, retail, clinic or other); a forged `type: 'salon'` is refused client-side by the schema's launch filter. Description of 501 chars is rejected client-side; the country is India and cannot be changed; timezone defaults to `Asia/Kolkata` and currency to `INR`; pincode `12345` is rejected inline and `560001` accepted; no `taxRate` is sent. With a test launch config that includes UK, choosing UK prefills `Europe/London` and `GBP` (code stays generic). | `BUSINESS-SETUP-MF-05`, GAPS-41, GAPS-44, GAPS-48, FIX-LOG 2026-10-06 (restaurant-only launch) |
| `ONB-FR-06` | Create on Next: `POST /business` (or `POST /franchise/:id/businesses/create`) with `{name, type, subType?, description?, logo?, address{street?, city?, state?, postalCode?, country}, contact{email: user.email, phone?}, settings{timezone, currency}}`. Next is disabled while in flight. Errors: field 400s map to fields; other 4xx show the server message (no message-text matching); location limit → ONB-FR-02 state; a logo upload failure shows the server message and offers "Create without logo". | A duplicate-name 400/409 shows the server's text; the request body matches the schema fixture. | `BUSINESS-SETUP-MF-07`, GAPS-19 |
| `ONB-FR-07` | Double-create guard: if the create request fails with a network error or timeout, before re-enabling Next the wizard checks `GET /onboarding/incomplete` (uncached) for a business with the same name created by this user in the last 10 minutes, and resumes it instead of creating again. | Drop the create response after the server commits: the retry resumes the existing business; only one business exists. | GAPS-23 (pattern), 00 §8 |
| `ONB-FR-08` | After creation the business **type is locked** in the wizard (shown read-only with "Change type later in Settings → Features"); other essentials can be edited on revisit and are saved with `PATCH /business/:id` (no `type`, no `logo`); a changed logo is saved immediately with `PATCH /business/:id/logo`. | Revisit step 1 after creation: type is read-only; a new logo persists after reload. | `BUSINESS-SETUP-MF-04`, `BUSINESS-SETUP-MF-08` |

### 5.3 Step 2 — features
| ID | Requirement | Acceptance criteria (testable) | Traces to |
|---|---|---|---|
| `ONB-FR-09` | Load `GET /business/:businessId/features` (uncached) and render: core features (always on, not toggleable); the type's available extras with labels for the type, description, `minimumTier` lock ("Requires PRO"), `dependsOn` ("Needs Tables"); current selection = the server's `enabledFeatures` (the backend applied `defaultExtras` on create). The slot counter (`extraSlotsUsed / extraSlots`) is shown only on FREE; paid tiers show no counter. No feature list exists in the frontend. | A food truck lists `menu` as its enabled default (backend); restaurant offers kds (locked on FREE), reservations, qr-ordering, analytics, delivery, scheduling and ai-assistant (locked on FREE). | `BUSINESS-SETUP-MF-03`, GAPS-36, GAPS-48, `BUSINESS-SETUP-SA-04` |
| `ONB-FR-10` | Selecting an extra that would exceed slots is prevented with "No free slots — upgrade or deselect another" and an upgrade link; selecting a feature whose dependency is off adds the dependency to the selection (and counts its slot); deselecting a dependency deselects its dependents. The cascade is shown before applying. | Select `reservations` without `tables` → both selected with a notice; slot math includes the dependency. | `SETTINGS-FEATURES-MF-03` (same rules) |
| `ONB-FR-11` | Apply on Next: disables first, then enables, one call at a time (`{featureKey}`); then re-read features. On any failure, stop advancing and show a per-feature result list (applied / failed with the server message, e.g. "Not enough feature slots (x/y needed)…" or "requires PRO plan" → upgrade state) with Retry and "Continue with what was applied". | Mock the second enable to fail: the step stays, shows which succeeded, and the re-read state matches the server. | `BUSINESS-SETUP-MF-03`, GAPS-43 |
| `ONB-FR-12` | Feature toggling follows the capability map. A franchise owner may toggle features at its locations once the backend adds `FRANCHISE_OWNER` to the three feature routes (Q63). If the capability map denies toggling (any role without it, or a franchise owner before that backend change), the step renders the server's current features read-only with "An owner of this location can change features in Settings → Features" and Next simply advances. | Given franchise mode and a capability map that includes `franchise_owner` on `features:toggle`, the toggles render and an enable call succeeds; given a map without it, no toggles render and no 403 occurs. | 00 `FND-FR-15`, GAPS-35, Q63 |

### 5.4 Step 3 — catalog (menu; services / products deferred)
| ID | Requirement | Acceptance criteria (testable) | Traces to |
|---|---|---|---|
| `ONB-FR-13` | **Deferred (decision 2026-10-06: restaurant-only launch).** Vocabulary (step title, item/category nouns) comes from `packages/domain` labels for the business type (Menu, Services, Catalog/Products). | At launch: the catalog step is titled "Menu" with item/category nouns for every launch type (`restaurant`, `cafe`, `bar`, `food_truck`); no "Services" or "Products" copy renders. Post-launch: Salon sees "Services"; retail sees "Products". | `BUSINESS-SETUP-MF-11`, GAPS-48; FIX-LOG 2026-10-06 (restaurant-only launch) |
| `ONB-FR-14` | **Template mode:** templates offered are the backend's `getTemplatesForBusinessType(type)` (from `packages/domain`, generated from `menu-templates.ts`), minus the service-vertical templates (`salon`, `gym`), which the launch config hides (restaurant-only launch). This matters for `food_truck`: the backend has no case for it and returns every template key, including `salon` and `gym`. Pick one → `POST …/menu/seed-template {template}` → summary "Created N items across M categories". | A cafe is offered `cafe` and `bakery`; a restaurant `indian`, `italian` and `fast-food`; a food truck every food template but never `salon` or `gym`. No service-vertical template is offered at launch. | `BUSINESS-SETUP-MF-09`, GAPS-48 |
| `ONB-FR-15` | **Manual mode:** name (required), price (`MoneyInput`, > 0, decimal-safe, in the business currency), category (combobox of existing categories, or type a new name). A new category is created (`POST …/menu/categories`) before the item; existing ones match case-insensitively. Items post `POST …/menu/items {name, price, categoryId, isAvailable: true}`. Categories are read uncached after each create. No fallback to "the first category". | Typing a new category "Drinks" creates it and files the item there. | `BUSINESS-SETUP-MF-09`, GAPS-15 |
| `ONB-FR-16` | **CSV mode:** paste or upload; RFC 4180 parsing (quoted fields, embedded commas and quotes, optional header row `name,price,category,description`); a preview table validates each row with the import schema (name required, price > 0, category default "General") and shows per-row errors; only valid rows are sent to `POST …/menu/import {items[]}`; "No valid rows" blocks import. | A row `"Pasta, large",12.50,Mains,"Fresh, hand-made"` imports as one item with those values. | `BUSINESS-SETUP-MF-09` |
| `ONB-FR-17` | Once any mode succeeds, the step shows the summary and offers "Add more" (manual only) and Next; template and CSV are disabled after success (parity). Skip is allowed and is synced (ONB-FR-24). | Summary persists after reload (from server onboarding state). | `BUSINESS-SETUP-MF-10` |

### 5.5 Step 4 — tables
| ID | Requirement | Acceptance criteria (testable) | Traces to |
|---|---|---|---|
| `ONB-FR-18` | Count (presets 4/8/12/16/20 or custom integer 1–50) and default seats (integer 1–20), validated with inline errors (out-of-range values aren't silently ignored); preview `T1…Tn`; `POST …/tables/bulk {count, defaultCapacity}` → summary "N tables, C seats each". Skip allowed and synced. Shown only when `tables` is enabled. | Custom 60 shows "1–50" and blocks Create. | `BUSINESS-SETUP-MF-11` |

### 5.6 Step 5 — payment and tax
| ID | Requirement | Acceptance criteria (testable) | Traces to |
|---|---|---|---|
| `ONB-FR-19` | **Payment methods** use the single domain tender vocabulary shared with Settings → Payment methods and the POS tender list (`cash`, `card`, `upi`, `digital`; Q66, PRD 16, PRD 03). Cash is on by default; at least one method required. Saved with `PATCH /business/:id/settings {paymentMethods}`. | Onboarding and settings show the same saved values for a new business; the saved array contains only the four domain values; the POS tender list for the new business shows exactly the saved methods. | `SETTINGS-PAYMENT-METHODS-MF-02`, Q66 |
| `ONB-FR-20` | **UPI** (only when currency is INR): toggle + VPA validated with the server pattern `^[\w.-]+@[\w]+$` + optional merchant name (≤ 50); saved with `PUT …/qr/settings {enabled, vpa, merchantName?}`. UPI on sets `upi` in payment methods (Q66). Non-INR businesses don't see UPI (always INR at launch, so the section is always shown; the condition stays in code). | `merchant@upi` accepted, `merchant upi` rejected inline; UPI on saves `upi` in `paymentMethods`. With a non-INR test fixture, no UPI section. | `SETTINGS-PAYMENTS-MF-03` |
| `ONB-FR-21` | **Tax (GST only at launch, decision 2026-10-06 India-only launch):** "Collect tax" toggle; regime options come only from `GET …/tax/regimes` (ids sent verbatim), filtered by the launch config, so the only offered regime is GST (`gst_india`), preselected and shown read-only. The suggested regime still comes from the generic domain country map (`in` → `gst_india`; other countries' regimes are hidden at launch). Default rate is chosen from GST `standardRates` with a type-based suggestion (5% for food-service types, otherwise 18%). GSTIN (label from `registrationLabel`) with optional Validate (`POST …/tax/validate`); state/UT picker for the place of supply (prefilled from the step-1 state, `regionCode`/`regionName` and `gstConfig.placeOfSupply`); composition scheme and e-invoice toggles (`gstConfig.compositionScheme`, `gstConfig.eInvoiceEnabled`). CGST/SGST vs IGST split is computed by the server from the place of supply; no client tax maths. Saved with `PUT …/tax/settings` (`{enabled:false}` or `{enabled:true, regime:'gst_india', defaultTaxRate, registrationNumber?, regionCode?, regionName?, gstConfig}`). No `vatConfig` or `salesTaxConfig` is rendered or sent at launch. | An Indian restaurant saves `regime: 'gst_india'`, `defaultTaxRate: 5` and `gstConfig.placeOfSupply` equal to the chosen state; no VAT/sales-tax/custom option or US-state control renders; an unknown regime id can't be selected; the request body has no `vatConfig`/`salesTaxConfig`. | GAPS-44, `BUSINESS-SETUP-MF-02`, `SETTINGS-TAX-MF-01`, `-MF-04`, BE-40, Q71, FIX-LOG 2026-10-06 |
| `ONB-FR-22` | Copy under the tax section: "Tax is calculated by the server on every order: discounts first, then service charge, then tax. Service charge is set in Settings → Tax & charges." No client tax maths or example totals. | Copy present; no computed tax in the DOM. | FIX-LOG Decision 2026-10-05 (GST), GAPS-24, GAPS-32 |
| `ONB-FR-23` | Next saves the three sections independently (methods, UPI, tax); each shows its own success/failure; the step advances only when all attempted saves succeeded. There is no Skip on this step; choosing "Don't collect tax" is a valid save. | UPI save fails → methods and tax stay saved, the UPI section shows the error, the step doesn't advance. | `BUSINESS-SETUP-MF-06` (pattern), GAPS-14 |

### 5.7 Progress and resume
| ID | Requirement | Acceptance criteria (testable) | Traces to |
|---|---|---|---|
| `ONB-FR-24` | After creation, the server is the source of truth: hydrate from `GET …/onboarding` (`currentStepId`, `furthestStepId`, `completed{catalog,tables,payment}`, `summaries`, `skippedStepIds`, `selectedFeatures`). Every Next **and Skip** awaits `PATCH …/onboarding` with the partial state (including `skippedStepIds`); a failed sync shows a non-blocking "Progress not saved — Retry" banner and retries on the next step change. | Skip catalog, reload on another browser: the catalog step shows as skipped. | `BUSINESS-SETUP-MF-10` |
| `ONB-FR-25` | Before creation the draft is held under the user-scoped registry key `u:<userId>:onboarding-wizard` (00 §11). On load, a draft whose user id differs from the session user is deleted unread. The draft is removed on launch and by `signOutEverywhere()`. | User A drafts, signs out; user B opens setup and sees an empty form. | `BUSINESS-SETUP-MF-01`, GAPS-51 |
| `ONB-FR-26` | Resume from `?resume=<businessId>` loads the business and onboarding state from the server (no local draft required), so setup continues on any device; a business that isn't the caller's or is already complete redirects to its tenant dashboard. | Start on laptop, resume from the dashboard banner on a phone at the same step. | `BUSINESS-SETUP-MF-01`, `current/pages/(protected)/dashboard` resume banner |
| `ONB-FR-29` | **Step nav with server state.** The stepper (ONB-FR-03) marks every visible step from the server onboarding state (ONB-FR-24), derived on each render: **done** (with its `summaries` text): essentials and features once `furthestStepId` is past them, catalog, tables and payment when `completed[step]` is true; **skipped**: in `skippedStepIds`; **current**: `currentStepId`; **not reached**: after `furthestStepId` (not clickable, ONB-FR-03). Above the steps it shows "N of M steps done", where M is the number of visible steps and N the number marked done; a skipped step doesn't count as done. No percentage or count is stored or sent in `PATCH …/onboarding`. Each state has a text label as well as an icon. | <ul><li>Restaurant with menu and tables (6 visible steps), state `{currentStepId:'payment', furthestStepId:'payment', completed:{catalog:true}, skippedStepIds:['tables']}`: essentials, features and catalog are done; tables is skipped; payment is current; launch is not reached and can't be clicked.</li><li>The header reads "3 of 6 steps done", and another browser shows the same after reload.</li><li>The PATCH body has no count or percentage.</li></ul> | `BUSINESS-SETUP-SA-03`, design-refs R13 |
| `ONB-FR-30` | **Resume-setup progress on `/dashboard`.** One card per business from `GET /onboarding/incomplete` (uncached), showing the business name, "N of M steps done" computed from the returned `state` with the ONB-FR-29 rules (visible steps from `type` and `state.selectedFeatures`; when `selectedFeatures` is absent, the card shows "At: <current step name>" instead of a count), and the names of skipped steps (`skippedStepIds`, labelled with the step names). Continue goes to `/business/setup?resume=<businessId>`, which opens at `currentStepId` on any device (ONB-FR-26). Card placement on the dashboard belongs to the account-dashboard PRD; this FR owns the content and the resume target. | <ul><li>Two incomplete businesses show two cards.</li><li>A fixture with `skippedStepIds:['catalog']` shows "Skipped: Menu".</li><li>A fixture without `selectedFeatures` shows the current step name and no count.</li><li>Continue on a second browser opens the wizard at the fixture's `currentStepId`.</li></ul> | `DASHBOARD-SA-04`, design-refs R14 |

### 5.8 Step 6 — review and launch
| ID | Requirement | Acceptance criteria (testable) | Traces to |
|---|---|---|---|
| `ONB-FR-27` | Review lists each visible optional step (catalog, tables, payment & tax) as done (with its summary) or skipped, linking to the matching tenant route built from the business type and vocabulary (catalog → `/{type}/{slug}/menu/items`; tables → `/tables/layout`; payment & tax → `/settings/payments`). A "Recommended next" checklist links to Settings → Payment credentials (online payments), Tax & charges (service charge) and Hours. (Marking Hours required for bookings applies to service types, deferred with the restaurant-only launch.) | A food truck's review has no Tables row and lists Hours as recommended, not required. | `BUSINESS-SETUP-MF-11`, `SETTINGS-HOURS-MF-02` |
| `ONB-FR-28` | Launch awaits `PATCH …/onboarding {…state, complete: true}`; on failure it stays on the step with the error and Retry (no navigation). On success: clear the draft; standalone → `/{type}/{slug}/pos/new-order?tour=true`; franchise mode → `/franchise/{franchiseSlug}/locations`. If a plan intent from PRD 01 (`AUTH-FR-10`) exists, show the billing prompt with that plan after landing. | Mock the PATCH 500: user stays on launch; the business remains in `GET /onboarding/incomplete` until a retry succeeds. | `BUSINESS-SETUP-MF-06`, `BUSINESS-SETUP-MF-11`, `REGISTER-MF-01` |
| `ONB-FR-31` | **"Recommended next" states from data.** Each item in the review's "Recommended next" checklist (ONB-FR-27) shows **ready** or **needs attention**, derived when the review renders and never stored: online payments ready = the PRD 16 payments-readiness evaluator (an enabled Stripe/Razorpay business credential with a webhook secret, or platform collect where allowed, from `GET /business/:businessId/payment-credentials`, SET-FR-41); hours set = `settings.businessHours` has at least one open day; service charge decided = `settings.serviceCharge` is saved, and a saved 0% counts (needs BE-05). Until BE-05 ships, the service-charge item is a link with no state. The evaluator is the one PRD 16 `SET-FR-67` uses. Items never block Launch. | <ul><li>Fixture with an enabled Razorpay credential with a webhook secret and no hours: payments "Ready", Hours "Needs attention".</li><li>The same credential without a webhook secret: payments "Needs attention" with "Webhook secret missing".</li><li>Before BE-05, the service-charge item has no state badge.</li><li>Launch stays enabled in every case.</li></ul> | `BUSINESS-SETUP-SA-05`, design-refs R14, BE-05 |
| `ONB-FR-32` | **Business palette (owner choice, decided 2026-10-06).** The review step offers an optional **Appearance** choice of the business palette (`luna`, `ledger`, `graphite` or `stone`; `BUSINESS_PALETTES` / `DEFAULT_BUSINESS_PALETTE` in `packages/domain`, default `luna` since 2026-10-13, previously `ledger`). It shows as four selectable swatch cards, Luna first and marked "Default". Choosing one repaints the wizard immediately and saves `PATCH /business/:id/settings {palette}`. Only callers who may edit the business (owner, franchise owner) see it; skipping keeps the default. The palette is per business, not per user: tenant pages render with it from the first server response (`<html data-palette>`), and light/dark stays a per-device preference. Settings → Appearance hosts the same control (PRD 16). | <ul><li>Owner picks Graphite: the wizard turns ink-blue at once, and after a reload the tenant pages render Graphite with no flash.</li><li>A manager on the review step sees no Appearance section.</li><li>A save failure reverts the preview and shows the server message.</li></ul> | decision 2026-10-06 (user), design-refs R12/R16, theme-options.md |

## 6. Data and contracts

**Endpoints**
| Method + path | Contract type |
|---|---|
| `GET /subscription/usage` | `SubscriptionUsage {locationsCount, locationLimit, …}` |
| `GET /franchise` | `FranchiseSummary[]` (name, slug, caller role) |
| `POST /business`, `POST /franchise/:id/businesses/create` | `CreateBusinessRequest` → `{business}` |
| `PATCH /business/:id`, `PATCH /business/:id/logo` | `UpdateBusinessRequest` (no `type`), `UpdateBusinessLogoRequest` |
| `GET /business/:businessId/features`, `POST …/features/enable`, `/disable` | `BusinessFeatures`, `FeatureToggleRequest {featureKey}` |
| `POST …/menu/seed-template`, `/seed-categories`, `/import`, `/categories`, `/items`; `GET …/menu` | `SeedTemplateRequest`, `MenuImportRequest {items[]}` → `{itemsCreated, categoriesCreated}`, `CreateCategoryRequest`, `CreateMenuItemRequest` |
| `POST …/tables/bulk` | `BulkTablesRequest {count, defaultCapacity}` |
| `PATCH /business/:id/settings` | `UpdateBusinessSettingsRequest {paymentMethods}` |
| `PUT …/qr/settings` | `UpiSettings {enabled, vpa, merchantName?}` |
| `GET …/tax/regimes`, `PUT …/tax/settings`, `POST …/tax/validate` | `RegimeInfo[]`, `UpdateTaxSettingsRequest`, `ValidateTaxNumberRequest` |
| `GET/PATCH …/onboarding`, `GET /onboarding/incomplete` | `OnboardingState`, `IncompleteOnboarding[]` |

- **Domain (`packages/domain`):** `BUSINESS_TYPES` + labels/descriptions (all 10 kept; the launch config `launchBusinessTypes` offers 4), `RESTAURANT_SUBTYPES`, catalog vocabulary per type (menu only at launch), menu templates per type, `BUSINESS_TYPE_CONFIGS` (for copy only; the step reads the API), countries `{id (stored value: us, ca, uk, in, au), defaultCurrency, defaultTimezone, suggestedRegime}` (all kept; the launch config, 00 `FND-FR-113`, offers only `in`), currencies, tax regime ids, Indian states/UTs (place of supply), US states (hidden at launch), payment tender vocabulary (`cash`, `card`, `upi`, `digital`), GST suggested-rate rule, pincode pattern.
- **Validation:** `createBusinessSchema`, `updateBusinessSchema`, `menuItemQuickAddSchema`, `menuImportRowSchema`, `bulkTablesSchema`, `upiSettingsSchema` (VPA regex), `taxSettingsSchema`.
- **Client state:** wizard state machine in `client-core` (step ids, visibility from enabled features, furthest step); registry key `u:<userId>:onboarding-wizard` (pre-create draft only); queries `biz:<id>:features`, `biz:<id>:onboarding`, `biz:<id>:menu-categories` (uncached, invalidated by their writes); after launch, invalidate `user:businesses` and `user:onboarding-incomplete`.
- **Realtime:** none.

## 7. States and errors

| Step | Loading | Empty | Error (retry) | Forbidden | Feature-disabled / plan | Offline |
|---|---|---|---|---|---|---|
| Pre-check / essentials | skeleton | — | usage load failure: allow the form, server enforces | non-owner in franchise mode | at location limit → upgrade | "Creating a business needs a connection"; Next disabled |
| Features | skeleton mirroring rows | — | load error, Next disabled | read-only (ONB-FR-12) | tier lock per row | toggles disabled |
| Catalog | — | "Nothing added yet" | per mode | n/a (owner/franchise owner allowed) | `FEATURE_DISABLED` → "Turn on Menu first" with back to features | disabled |
| Tables | — | — | inline | — | `FEATURE_DISABLED` → back to features | disabled |
| Payment & tax | regimes skeleton | — | per section | — | — | disabled |
| Launch | — | — | PATCH failure with Retry | — | — | Launch disabled |

**Codes and messages to branch on:** location-limit 403 (server message; code if BE adds one) → upgrade; 400 "Not enough feature slots…", 403 "requires <TIER> plan" → upgrade state naming the tier; `PLAN_FEATURE_REQUIRED`; `FEATURE_DISABLED`; field 400s (name, description, timezone `@IsTimeZone`, logo URL) → inline; `RATE_LIMITED` → 00 §7; `BUSINESS_SUSPENDED` (franchise suspended mid-flow) → 00 §3.2.

## 8. Non-functional requirements

- **Accessibility:** stepper is a labelled list with `aria-current="step"`; every step operable by keyboard; CSV preview table has row headers and error text tied to cells; image cropper has keyboard controls and a "skip cropping" path.
- **Performance:** the cropper and CSV parser are lazy-loaded; each step's data loads only when the step opens.
- **Security and tenancy:** `businessId` comes from the create response or `?resume` resolved against the server, never from local storage alone; franchise id from the query is verified against `GET /franchise`.
- **PII:** the draft holds business contact data only (no end-customer PII) and is user-scoped and cleared on sign-out.
- **Currency / timezone:** prices entered in the business currency with its minor digits; no business times shown before creation.

## 9. Edge cases

1. **Franchise owner adds a location:** the backend writes a direct `restaurant_owner` row but resolves the caller as `franchise_owner` (higher rank), and feature toggles accept only `restaurant_owner`/`super_admin` exactly today, so the toggles would 403. Q63 adds `FRANCHISE_OWNER` to the feature routes; until that ships the capability map denies it and the step is read-only (ONB-FR-12).
2. **Type with no free extra slots and no defaults (e.g. `other`, post-launch only):** the features step shows core features and locked extras with the upgrade path; Next advances.
3. **User deselects `menu` after seeding a catalog:** disabling is allowed; the catalog step disappears and its summary stays in the server state; review shows nothing for it.
4. **Plan upgraded in another tab mid-wizard:** `subscription:plan_changed` isn't available outside a tenant shell, so the features step re-reads features on focus.
5. **Network drops after create:** ONB-FR-07 resumes the created business instead of creating a duplicate.
6. **Logo too large or not an image:** client rejects non-images; the server's upload error is shown and "Create without logo" offered.
7. **Currency other than INR with UPI previously enabled (resume after changing currency):** can't happen at launch (INR only); in code the UPI section hides and existing QR settings are left untouched.
8. **Country not in the launch config (e.g. a pre-existing non-Indian test business):** not selectable; the stored country is shown read-only and the tax step shows its saved regime read-only with "Not supported at launch"; no hidden regime is offered.
9. **Seeding a template twice (two tabs):** template mode is disabled once the server state says catalog completed; a second seed from another tab shows the server's response.
10. **Resume link for a business the user no longer owns:** "You no longer own this business" with a link to `/dashboard`.

## 10. Changes vs. today

| Today (cite current doc / MF ID) | Rebuild | Why |
|---|---|---|
| `onboarding-wizard` not keyed by user (`BUSINESS-SETUP-MF-01`) | User-scoped key, ignored for other users, cleared by `signOutEverywhere` | Cross-account leak |
| `vat → vat_uk` only if `GB` while stored value is `uk` (`-MF-02`) | Domain country → regime map; regime ids from the API; India/GST only at launch | UK businesses got EU VAT; India-only launch (decision 2026-10-06) |
| Hardcoded features, slots and defaults (`-MF-03`) | `GET …/features` drives the step | Drift, retail defaults wrong, paid plans shown free slots |
| Type editable on resume but dropped (`-MF-04`) | Type locked after creation; change in Settings with preview | Silent data loss |
| Flat `taxRate` in step 1 bypasses the tax engine (`-MF-05`) | Removed; tax only in step 5 | One tax source (Decision 2026-10-06) |
| Launch navigates even if `complete` failed (`-MF-06`) | Awaited; stays on failure | Business stuck in resume list |
| Create errors matched on message text (`-MF-07`) | Server message, upgrade state, pre-check | Accurate errors |
| Logo change on resume dropped (`-MF-08`) | `PATCH /business/:id/logo` | Silent data loss |
| Manual add falls back to the first category; naive CSV (`-MF-09`) | Create missing categories; RFC 4180 + preview | Wrong data |
| Skip not synced (`-MF-10`) | Skip syncs `skippedStepIds` | Cross-device resume |
| Stepper shows reached steps only, with no per-step state or progress (`BUSINESS-SETUP-SA-03`) | Done / skipped / current / not reached from server state, plus "N of M steps done" (ONB-FR-29) | design-refs R13 |
| Dashboard resume banner shows no progress and opens `/business/setup` (`DASHBOARD-SA-04`) | Card per business with "N of M", skipped steps named, resume at `currentStepId` (ONB-FR-30) | design-refs R14 |
| "Recommended next" are plain links (`BUSINESS-SETUP-SA-05`) | Each item marked ready or needs attention from data (ONB-FR-31) | design-refs R14 |
| Tables follow type; "menu" copy for services; franchise lands on POS (`-MF-11`) | Steps follow enabled features; domain vocabulary (menu only at launch); franchise returns to locations | Correct flow per type |
| Type picker offers every type, including service verticals the rebuild can't serve at launch | Picker filtered to the 4 food types by the launch config | Restaurant-only launch (decision 2026-10-06) |
| Onboarding writes `cash/upi/card` (`SETTINGS-PAYMENT-METHODS-MF-02`) | One tender vocabulary (`cash`, `card`, `upi`, `digital`) shared by onboarding, settings and POS | Settings showed "digital" off (Q66) |

## 11. Dependencies and open questions

**Backend dependencies**
| BE | Needed for | Status |
|---|---|---|
| BE-40 validate tax regime and currency ids | ONB-FR-21 (client already sends only known ids) | queued |
| `palette` in business settings, context and `GET /business` (PR #45) | ONB-FR-32 save and tenant palette | in progress |
| BE-05 `serviceCharge` in the settings DTO (PRD 16) | ONB-FR-31 service-charge item (shown without state until then) | queued |
| BE-15 owner's plan for plan-gated reads | features tier display consistency | queued |
| Location-limit 403 code | ONB-FR-02 branch on code instead of message | **not in GAPS; new** (optional — the pre-check covers the common case) |
| Feature toggles for franchise owners: add `FRANCHISE_OWNER` to enable, disable and type-change preview | ONB-FR-12, PRD 16 features | **not in GAPS; new**; decided (Q63) |

**Open questions:** none; all resolved (see [OPEN-QUESTIONS.md](OPEN-QUESTIONS.md)).
- Resolved: Q63 → yes; `FRANCHISE_OWNER` is added to the three feature routes (enable, disable, type-change preview); ONB-FR-12.
- Resolved: Q71 → India only at launch; other countries, currencies and regimes are hidden at launch (code stays generic); ONB-FR-05, ONB-FR-21.
- Resolved: Q66 → one shared tender vocabulary (`cash`, `card`, `upi`, `digital`), which onboarding writes and the POS tender list honours; ONB-FR-19, ONB-FR-20.

## 12. Release criteria

- [ ] E2E for each of the 4 launch business types (`restaurant`, `cafe`, `bar`, `food_truck`): create → features list equals the backend's `availableFeatures` for that type → visible steps follow enabled features → launch opens the tenant app at the canonical URL. The type picker offers no other type (restaurant-only launch).
- [ ] E2E: user-scoped draft (user B sees nothing of user A's draft); resume on a second browser via `?resume=`.
- [ ] E2E: network drop after create resumes rather than duplicates (one business).
- [ ] E2E: features apply with a mocked partial failure shows per-feature results and matches the server after re-read.
- [ ] E2E: CSV import with quoted commas; manual add creates a new category.
- [ ] E2E: India-only launch: country India (read-only), INR, `Asia/Kolkata`, pincode validation, GST (`gst_india`) preselected with place of supply and GSTIN; no VAT/sales-tax/US-state control renders. Unit: the generic country → regime map (UK → `vat_uk`, US → `sales_tax_us`) and UPI hidden for non-INR, against a test launch config.
- [ ] E2E: a franchise owner toggles features on a new location once Q63 ships (read-only before).
- [ ] E2E: launch failure keeps the user on the launch step; franchise mode returns to franchise locations.
- [ ] E2E: at the location limit the upgrade state replaces the form.
- [ ] axe zero serious/critical on every step; keyboard-only run through all six steps.
