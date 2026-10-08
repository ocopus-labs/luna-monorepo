# Tenant settings and features: design brief

- **PRD:** [16-settings-features.md](../prd/16-settings-features.md) (`SET-FR-*`), with the shared sections owned by [13-finance.md](../prd/13-finance.md) (tax export, accounting), [10-customers-loyalty-campaigns.md](../prd/10-customers-loyalty-campaigns.md) (loyalty tiers and promotions) and [15-ai-assistant-api-keys.md](../prd/15-ai-assistant-api-keys.md) (API keys, assistant usage).
- **Builds on:** [00-foundations.md](../prd/00-foundations.md) §4 (capability map), §6.1 (`Section` states), §7 (codes), §12 (money, time), §13 (design system); [account-area.md](account-area.md) (the `/dashboard/settings` screens: label/field columns, hairlines, sticky save bar); [online-ordering-brief.md](online-ordering-brief.md) §7.1 (QR anti-abuse settings, BE-OO-25..30).
- **Review notes fixed:** [`_review/settings.md`](../_review/settings.md) X1 (no role gating), X2 (defaults saved over real config after a failed load), X3 (feature gates missing from nav and routes), X4 (gateway readiness invisible), X5 (rate in effect), X6 (raw URLs, third-party QR), X7/X8 (stale reads, one-time seeding).
- **Screens:** `docs/frontend/design/screens/settings/` (375 / 768 / 1024 / 1280 px, light and dark), from `apps/web/tests/screens/settings.shots.ts`.
- **Status:** decisions taken (§9). Items marked **default — confirm** are the user's call; each has the recommended default applied.

Settings is where an owner makes the business correct: what it is called, when it is open, how it charges, which features it runs. It is used rarely and carefully, so it should read like a well-kept ledger, not a control panel: plain rows, the value or state in words, one save per form, and nothing offered that the server will refuse.

---

## 1. Research

Researched on Refero (screens opened and studied, not just listed) plus Petpooja's published product pages, 2026-10-08.

| Source | Took | Left |
|---|---|---|
| Kitchen.co settings, General ([page](https://refero.design/pages/aaa8ec62-50d2-4cfc-8548-c7aec4e3ee7c)) | A section rail grouped under small uppercase labels; business name and logo at the top of General; each row label + one-line description with the value or action on the right, hairlines between | The filled pink active pill; pencil-to-edit on every field (we edit in place) |
| Kitchen.co checkout providers ([page](https://refero.design/pages/29be182b-813e-4d22-ba47-32739bc3bfc1)) | Payment providers as plain divided rows: name, a muted status word, the action on the right | Icon-only gear actions; nine providers (we show two) |
| Linear preferences ([page](https://refero.design/pages/068eb844-e9aa-4d77-8caa-fd08bec6d252)) | A long grouped rail with small icons; label/description left, control right-aligned | Every group in a bordered card |
| Teachable taxes ([page](https://refero.design/pages/8f4ee17d-4c15-4c89-920c-df4ee776ef0e)) | An On/Off pill beside the section title and one plain sentence of what it does to the price: our "GST: On" + rate in effect | Per-field Save buttons |
| Square tax setup ([page](https://refero.design/pages/233bb30a-2d7f-42c3-a0ad-79ff91f193ce)) | The suggested rate stated with its source; place of supply defaulting to the state | The US jurisdiction breakdown; a wizard modal |
| Stripe payment methods ([page](https://refero.design/pages/fb25c594-47a1-4996-9533-19022c6fc61f)) | A full-width warning strip above the content with one action ("Activation required"); a persistent "Test data" marker | Settings in the top nav; accordions |
| Visitors "Connect Stripe" ([page](https://refero.design/pages/167a2c9c-d07f-4a6e-bde3-26012380c46e), [flow](https://refero.design/flows/9818)) | Masked key field with a "where to find this" link beside it | The connection in a modal |
| Voicenotes webhooks ([page](https://refero.design/pages/742fabda-d052-4add-9e14-4e20fcef09f7)), Cal webhook ([page](https://refero.design/pages/476006bd-428f-4f94-af6a-e6ffb90d8016)) | A read-only URL with Copy and the events as fixed chips, then where to paste the signing secret | An event picker (ours are fixed per provider) |
| OpenAI "Save your key" ([page](https://refero.design/pages/490b2e00-2be7-41e8-8599-5a9cd44fbbad)) | One-time reveal inside the create dialog: mono key, Copy, "you won't see it again", one Done | A toast stacked over the dialog |
| Cohere API keys ([page](https://refero.design/pages/9ca81230-32bb-4395-aa5d-1bae219ff7a1)) | Keys masked `••••1jqr`, a creator column for owners | A table in a card in a panel |
| Cal.com working hours ([page](https://refero.design/pages/1d072ae0-a6ba-4f65-bfe9-3f677ca26577)) | One row per day: switch, day, from–to; time zone beside the grid; "copy to all" | Several slots per day (split shifts are out of scope) |
| Zendesk unsaved changes ([page](https://refero.design/pages/61e849cf-7f65-4e84-86b9-051bc37dbe20)) | A leave-guard dialog whose safe choice is staying | A dialog with no way to stay |
| Reown API toggles ([page](https://refero.design/pages/f1ab45f3-2467-4a6c-a6b8-05e8e56b0b68)) | Feature rows whose description states the requirement ("Requires PRO", "Turns on Tables too"), switch on the right | Tabs splitting features by category |
| time2book / Square setup guides ([page](https://refero.design/pages/38456c68-bbf5-482c-9fb9-8bf602e1310b), [page](https://refero.design/pages/3aa65d14-77fe-4ab4-8ef5-ec8120141b31)) | "Essentials" counted N of M from data, each with its reason and its action | A percentage progress bar; a setup modal |
| Petpooja Scan & Order ([product](https://www.petpooja.com/poss/scan-and-order)) | Indian norms: QR ordering is one switch an owner flips by shift; staff confirm before the KOT prints (our seated-table gate and table PIN); KOTs route by item → station | The diner OTP (SMS is deferred) |

### 1.1 What we draw from it

1. **One grouped rail.** Business / Money / Operations / Platform, small uppercase labels, quiet icons, a muted fill for the active row. A readiness marker (dot + "Needs attention") sits at the right of the row it concerns.
2. **Label and description left, control right.** Sections are hairlines and whitespace (`SettingsSection`), never a box per group and never a card inside a card. Cards only for genuinely discrete choices (palette swatches).
3. **State on the title line, consequence under it.** "GST · On" beside the title; "GST India: default 5% (items with their own rate keep it)" under it.
4. **Blocking problems at the top of the page,** as one warning strip with one action ("Webhook secret missing — payments won't be confirmed · Open Payment gateways"). The same evaluator drives the rail marker. Test mode has its own badge.
5. **Secrets are write-only.** Saved secrets show `••••4242` and "Saved — paste a new one to replace it". New API keys are revealed once.
6. **One sticky save bar per form,** never per field. A conflict changes the bar's message instead of opening a modal.

### 1.2 What we're avoiding

- A dashboard of setting tiles; tabs inside a section; accordions that hide the value.
- Toggles that save instantly beside fields that need Save (except the features list, where each switch is its own confirmed action, and the logo, which uploads at once — both say so).
- "Fall back to platform defaults" copy; raw 403 text; empty lists after a failed load.

---

## 2. Section map

Routes are under `/{type}/{slug}/settings`. The rail lists a section only when the caller holds its read capability (from the generated capability map, computed on the server); feature-gated sections disappear when the feature is off.

| Group | Section | Route | Read | Write | Gate |
|---|---|---|---|---|---|
| Business | General (identity, logo, defaults) | `/settings` | RO, FO, MGR, SA | identity + logo: RO, FO, SA; defaults: + MGR | — |
| Business | Appearance | `/settings/appearance` | RO, FO, SA | same | — |
| Business | Opening hours | `/settings/hours` | RO, FO, MGR, SA | same | — |
| Money | Payment methods | `/settings/payment-methods` | RO, FO, MGR, SA | same | — |
| Money | Payment gateways | `/settings/payments/credentials` | RO, FO, MGR, SA | RO, FO, SA (MGR verifies) | — |
| Money | UPI and QR ordering | `/settings/payments` | RO, FO, MGR, SA | same | QR block needs `qr-ordering` |
| Money | Tax and charges | `/settings/tax` | RO, FO, MGR, SA | same | — |
| Operations | Online store | `/settings/online-ordering` | RO, FO, MGR, SA | same | `online-ordering` |
| Operations | Kitchen routing | `/settings/kitchen-stations` | RO, FO, MGR, SA | same | `kds` |
| Operations | Loyalty | `/settings/loyalty` | RO, FO, MGR, SA | same | `loyalty` |
| Platform | Features | `/settings/features` | any member | RO, FO, SA | — |
| Platform | API keys | `/settings/api-keys` | RO, FO, MGR, SA | same; create/rotate need plan `api` | plan `api` |

- **Staff and accountants** have no Settings entry at launch: their PRD sections (tax export, accounting, assistant usage) are deferred to the finance and assistant domains (D6). A staff or accountant URL to any settings route renders the forbidden state, not a form.
- **Launch essentials** (SET-FR-67) head the rail: "3 of 5 launch essentials" with each item derived on load from data — Payment gateway ready (readiness endpoint), Tax configured (`tax.enabled` with a regime, or explicitly off), Hours set (≥ 1 open day), Service charge decided (`settings.serviceCharge` saved, 0 counts), Online store on (only when `online-ordering` is enabled). An essential whose section isn't in the caller's rail is left out of M.
- **Below `lg`** the rail becomes a "Settings · <section>" button under the page title that opens the same list in a bottom sheet (shallow-routed, Back closes it).

---

## 3. Layout

- **The page plane** holds a two-column grid from `lg`: the rail (224 px, sticky, `top-6`) and the content column (`max-w-3xl`). Below `lg`, one column with the section button.
- **Page title** 28–32 px with one lead sentence (account-area §PageHeader). Under it, at most one warning strip (blocking readiness, unknown regime, grace, load failure).
- **Sections** are `SettingsSection` rows: title + description in a 13.5 rem column from `lg`, fields beside, hairline between sections. Inside a section, toggle rows are `divide-y` rows with the switch right-aligned.
- **Save bar:** sticky at the bottom of the content column (above the bottom nav below `md`): message on the left ("You have unsaved changes", "Saving is off until this section loads", "Someone else saved this — reload to see their changes"), Discard and Save on the right. Only forms have it; read-only viewers never see it.
- **Read-only:** a manager on an owner-only form sees values as plain text rows (no disabled inputs) and one line: "Only owners can change this."

---

## 4. Screens and states

Every section is its own `Section` (00 §6.1): its own query (`biz:<id>:<section>`, uncached), its own states, its own save. A failed or forbidden load **disables that section's save** and never renders defaults (SET-FR-02).

| Screen | Loading | Failed load | Saving | Conflict (409 `SETTINGS_CONFLICT`) | Permission denied |
|---|---|---|---|---|---|
| General · Identity | skeleton rows | error + Retry, Save off | button spinner, fields stay | bar: "Someone else saved this — Reload", Save off until reload | manager: read-only values + "Only owners can change this" |
| General · Logo | skeleton avatar | — (from the business record) | inline spinner; failure restores the old preview | — | hidden for managers |
| General · Defaults | skeleton | error, Save off | spinner | bar as above | — (MGR+) |
| Appearance | swatch skeletons | error | spinner | bar | forbidden state for managers |
| Hours | 7 skeleton rows | error, Save off | spinner | bar | — |
| Payment methods | 4 skeleton rows | error, Save off | spinner | bar | — |
| Payment gateways | skeleton per provider | error banner, actions off | per-provider spinner | — (write-only secrets; last write wins, audited) | manager: read-only + Verify |
| UPI · QR ordering | per section | per section, the other still works | per section | per section | forbidden |
| Tax and charges | per section (GST, service charge, GST summary) | per section | spinner | bar | forbidden for non-MGR+ |
| Online store | skeleton | **no form**, error + Retry (SET-FR-39) | spinner | bar | forbidden |
| Kitchen routing | skeleton rows | error | per action | 409 category conflict inline | read-only for writes |
| Loyalty | skeleton | error | spinner | bar | forbidden |
| Features | skeleton rows | error | per switch, then dialog | list reloads after any 400 `FEATURE_ALREADY_ENABLED` / `FEATURE_NOT_ENABLED` | read-only list for managers |
| API keys | skeleton rows | error | dialog-local | — | role-required state |

Codes branched on: `SETTINGS_CONFLICT`, `ROLE_REQUIRED`, `FEATURE_DISABLED`, `FEATURE_GRACE_READONLY`, `PLAN_FEATURE_REQUIRED`, `FEATURE_SLOTS_EXHAUSTED`, `PAYMENT_GATEWAY_NOT_READY`, `PAYMENT_PATH_REQUIRED`, `CREDENTIAL_KEY_INVALID`, `TAX_REGISTRATION_INVALID`, `BUSINESS_HOURS_INVALID`, `ONLINE_ORDERING_INVALID`, `FEATURE_SWAP_INVALID`, `RATE_LIMITED`. Uncoded 4xx show the server message verbatim.

### 4.1 General (`/settings`)
- **Identity** (owners): name, description, address (street, city, state from the Indian states list, 6-digit pincode; country fixed to India and not rendered), phone (+91), email, website. Saves only identity fields with `expectedVersion` (identity).
- **Logo** (owners): Upload / Replace / Remove, applied at once (says "Saved as soon as you choose it").
- **Defaults** (MGR+): time zone (stored `business.timezone`, never the browser's) and the flat tax rate — **disabled while GST is on**, with the rate-in-effect line and a link to Tax and charges.
- **Business type:** read-only "Restaurant · Change in Features".

### 4.2 Appearance (`/settings/appearance`)
The onboarding palette control (Ledger / Graphite / Stone swatch cards with a live preview). Owners only; the shell repaints on save.

### 4.3 Opening hours (`/settings/hours`)
One row per weekday: Open switch, day, opens, closes; a close at or before the open reads "02:00 (next day)". "Copy Monday to all" copies the times and the closed flag. The business time zone is stated above the grid. No hours saved yet → "Hours not set" with "Start from typical hours" (fills 11:00–23:00, editable, still unsaved).

### 4.4 Payment methods (`/settings/payment-methods`)
The four tenders (`PAYMENT_TENDERS`) as switch rows, at least one on. Card / UPI / Other digital show their readiness inline ("Needs a payment gateway for online card payments" / "UPI is set up"). Currency: "Indian Rupee (INR)" read-only. Footer links to UPI and Payment gateways.

### 4.5 Payment gateways (`/settings/payments/credentials`)
Razorpay first (India), then Stripe. Each provider is a section: status pill (Connected / Needs attention / Not connected / Test mode), Verified date in the business zone, the form (Enabled, Mode, key id / publishable key, secret key, webhook secret — secrets empty with "Saved ••••4242, paste a new one to replace it"), key-prefix checks (wrong provider = error; a key for the other mode switches the mode and says so), and the **webhook panel**: URL from `PUBLIC_BACKEND_URL` (dev: the API origin), Copy, the events as chips, "Paste the signing secret above". Missing webhook secret on an enabled gateway: the blocking strip. Delete confirms with "Online payments and prepaid QR orders will stop working for this business."

### 4.6 UPI and QR ordering (`/settings/payments`)
Two independent sections. **UPI:** enabled, VPA (pattern-checked), merchant name, a ₹1.00 test QR. **QR ordering** (`qr-ordering` on): self-ordering on/off, seated-table gate (default on), table PIN (default off), prepay above a total (empty = off, 0 = every order), require prepayment (disabled without a payment path, with the reason and a link; UPI-only path shows the self-report note). No service charge on QR orders (D4).

### 4.7 Tax and charges (`/settings/tax`)
- **Rate in effect** at the top, from the shared resolver (GST default rate / flat rate / no tax).
- **GST** (`gst_india` only at launch): on/off, GSTIN with Validate, legal name, state (sets region code + name), place of supply (defaults to the state), default rate from the regime's `standardRates`, invoice prefix with the example `INV/2026-27/0001`, FY start month, composition scheme, e-invoicing toggles. A stored regime outside the launch list renders "Unknown tax regime '<id>' — choose GST" and blocks Save.
- **Service charge** (POS orders): percent 0–100, two decimals, "Added after discounts and taxed with the order. Online and QR orders carry no service charge."
- **This month's GST** card is deferred to the finance domain (D6).

### 4.8 Online store (`/settings/online-ordering`)
Store on/off, takeaway (the only order type at launch; delivery hidden, its stored value kept — D5), customer sign-in (Google or guest), minimum order (`MoneyInput`, ₹), prep time (1–300 min), payment methods (Cash on pickup / Pay online / Card on pickup) with Pay online disabled until the gateway is ready. Share panel: the store URL with Copy and Open, a locally drawn QR with PNG download. Pricing note: rate in effect + "No service charge on online orders".

### 4.9 Kitchen routing (`/settings/kitchen-stations`)
KOT routing = kitchen stations. Rows: colour dot, name, the categories it takes (names, never ids), Move up/down, Edit, Deactivate. "N categories don't reach a station" warning from `unassigned-categories`. Create/edit sheet: name, colour (preset swatches, stored as data), categories (own + unassigned; "On <station>" for taken ones, not selectable). Inactive stations below with Reactivate.

### 4.10 Loyalty (`/settings/loyalty`)
Programme: on/off, points per ₹1 (≤ 4 dp), redemption value of a point, minimum redemption, expiry (Never or 1–3650 days), with the earning help text. Tiers and promotions are the Loyalty area's (D8).

### 4.11 Features (`/settings/features`)
Header: plan tier and, on FREE, "2 of 3 extra slots used". Core features listed as "Always on". Each optional feature: label, description, "Requires PRO" / "Turns on Tables too" in the description, switch on the right. Turning one on or off opens a confirm listing the cascade (what else turns on, what turns off). Slots full → the dialog offers a **swap** (choose which extra to replace), using the atomic swap endpoint. Deferred features (delivery, appointments, …) are never listed. **Change business type:** the launch types only, preview of what turns off and on, typed confirm "Change to Cafe", then the canonical redirect. Grace banner when extras are read-only.

### 4.12 API keys (`/settings/api-keys`)
"Active keys: n / 5". Rows: name, masked prefix, scopes, created by (owners), last used, expiry, Revoke (and Rotate on your own keys). Create dialog driven by `GET …/api-keys/grantable` (scopes, permissions, name, expiry); the raw key is shown once in the dialog with Copy and "You won't see it again". Without plan `api`: list and revoke stay, Create is replaced by "API access needs the Enterprise plan".

---

## 5. Components

### Reuse (`packages/ui`)
`Field`, `Input`, `NumberInput`, `MoneyInput`, `Switch`, `Select`/`NativeSelect`, `Combobox`, `Textarea`, `TimeInput`, `Checkbox`, `RadioGroup`, `Button`, `IconButton`, `Badge`, `Alert`, `Dialog`, `AlertDialog`/`ConfirmDialog`, `Sheet`, `Skeleton`, `ErrorState`, `CopyButton`, `QrCode`, `ReorderList`, `toast`, `Icon` (Solar).

### App (`apps/web/src/lib/settings`)
`SettingsShell` (rail + essentials + mobile sheet), `SaveBar`, `form.svelte.ts` (draft/seed/dirty/version/conflict per section + the leave guard), `ReadOnlyRow`, `RateInEffect`, `ReadinessStrip`, `WebhookPanel`, per-section components.

### `packages/client-core`
`settings/api.ts` (typed calls for every section incl. readiness and features swap), `settings/model.ts` (parsers with `version`), `settings/rate-in-effect.ts` (the shared resolver), `settings/essentials.ts` (launch essentials evaluator), key-prefix checks.

### `packages/domain`
`settings.ts`: `SETTINGS_SECTIONS`, `BUSINESS_SETTINGS_FIELD_SECTIONS`, `settingsVersionOf`, `ONLINE_PAYMENT_METHODS`, `BUSINESS_GATEWAYS`, gateway issues/statuses, webhook events, key prefixes. Nav: the Settings item depends on `PATCH …/settings` (MANAGER+).

---

## 6. Accessibility

Every input is a `Field` with its label, description and error linked; switches carry visible labels and state words; the save bar's message is a polite live region; the leave-guard and destructive dialogs focus the safe action; the rail is a `nav` with `aria-current="page"`; reorder is Move up / Move down buttons (no drag); touch targets ≥ 44 px; axe zero serious/critical on every route.

---

## 7. API gaps (BE-SET-NN)

| ID | Gap | Fix | Status |
|---|---|---|---|
| BE-SET-01 | `PATCH /business/:id`, `/settings`, `/logo`, `DELETE` checked roles by hand (`validateBusinessAccess`), so the capability map saw "any member" and managers were offered owner forms. | Param renamed `businessId` (URL unchanged): `BusinessAccessGuard` resolves membership, refuses suspended/deleted businesses and enforces `@BusinessRoles` (identity/logo/delete: RO, FO, SA; settings: RO, FO, MGR, SA; palette stays owners-only). The manifest now carries each floor. | **fixed** |
| BE-SET-02 | Two people editing the same settings section silently overwrote each other. | Per-section versions in `settings.versions` (identity, defaults, hours, paymentMethods, serviceCharge, appearance, tax, upi, qrOrdering, onlineOrdering, loyalty), bumped on every write under the row lock. `expectedVersion` (or `expectedVersions` on `PATCH …/settings`) → 409 `SETTINGS_CONFLICT` `{section, currentVersion}`. GETs return `version`. No migration (JSON). | **fixed** |
| BE-SET-03 | Gateway readiness lived only in the credentials page's client code. | `GET …/payment-credentials/readiness` (MGR+): per gateway source/enabled/mode/secret/webhook/verified + issues, overall status, active provider, platform collect, UPI readiness, `prepaymentPath`. No secrets. | **fixed** |
| BE-SET-04 | `online` and QR prepayment could be switched on with no way to pay. | Online store save refuses `online` without a ready gateway (409 `PAYMENT_GATEWAY_NOT_READY`) when the store is switched on or its methods change. QR prepayment (`requirePrepayment: true` or `qrPrepayAbove` set) needs a way for **QR** customers to pay — UPI with a VPA, or the platform order checkout — checked on the locked row (409 `PAYMENT_PATH_REQUIRED`); the business's own Razorpay/Stripe isn't offered on QR, so it doesn't count. | **fixed** |
| BE-SET-05 | Secrets reached the client: every business response (`GET /business/:id`, the list, the context, PATCH responses) carried `settings.paymentCredentials` (encrypted secrets); the masked list showed the last four of the **platform's** secret and listed Dodo. | `withoutSecrets` strips `paymentCredentials` from every business response; platform secrets never contribute a last-four; Dodo is not listed. | **fixed** |
| BE-SET-06 | Validation gaps: hours any object; payment methods any strings; flat tax rate any string; online payment methods any strings; GSTIN only checked by Validate; gateway keys any string; phone verification switchable though SMS is deferred. | Hours checked and keys normalised (400 `BUSINESS_HOURS_INVALID`); tenders from `PAYMENT_TENDERS`, ≥ 1, unique; tax rate `0–100`, 2 dp; online methods from `ONLINE_PAYMENT_METHODS`; enabled store needs an order type and a method (400 `ONLINE_ORDERING_INVALID`); GSTIN checked on save (400 `TAX_REGISTRATION_INVALID`); key prefixes per provider (400 `CREDENTIAL_KEY_INVALID`), keys trimmed before checking and storing, and the mode taken from the key prefix (an explicit mismatch is 400 `CREDENTIAL_MODE_MISMATCH`); in production test keys don't make a gateway ready unless `PAYMENTS_ALLOW_TEST_MODE=true`; GSTINs trimmed and upper-cased; nested `settings` on `PATCH /business/:businessId` gets the same checks and version bumps; `requirePhoneVerification: true` refused; Indian pincode checked on identity. | **fixed** |
| BE-SET-07 | Feature toggles were a read-then-write (lost updates), unaudited, with uncoded 400s; swaps weren't atomic (BE-25). | Toggles run in one transaction on the locked row, write audit rows, and refuse with `FEATURE_UNKNOWN` / `FEATURE_UNAVAILABLE_FOR_TYPE` / `FEATURE_ALREADY_ENABLED` / `FEATURE_NOT_ENABLED` / `FEATURE_CORE`; a dependency's plan tier is checked too. `POST …/features/swap {disable, enable}` is atomic (400 `FEATURE_SWAP_INVALID`). Responses list `enabled` and `disabled`. | **fixed** |
| BE-SET-08 | Accountants couldn't export GST returns (BE-30, Q67). | `ACCOUNTANT` on `GET …/tax/export`. | **fixed** |
| BE-SET-09 | `GET …/api-keys` was open to every member (Q36). | `@BusinessRoles` key-manager roles. | **fixed** |
| BE-SET-10 | Service charge per order type (Q65 optional). | One percent for POS orders; online and QR carry none (user decision 2026-10-07). | **deferred** — default — confirm |
| BE-SET-11 | Enabling a launch-deferred feature (delivery, appointments) is still accepted by the API. | The web never offers them; refuse server-side once the launch list is final. | **deferred** — default — confirm |
| BE-SET-12 | No receipt header/footer or printer settings exist; printing is the browser's 80 mm print. | Out of PRD 16 scope; KOT routing is kitchen stations. | **deferred** |
| BE-SET-13 | Accounting re-download after `downloaded` (BE-41), GST summary card, tax export page. | Finance domain (PRD 13). | **deferred** |
| BE-SET-14 | Payment credential writes have no version check. | Secrets are write-only and every write is audited; last write wins. | **deferred** |
| BE-SET-15 | Kitchen stations: the list only returned active stations, so a deactivated one could never be reactivated from the UI. | `GET …/kitchen-stations?includeInactive=true`. | **fixed** |
| BE-SET-16 | Settings GET/PUT responses were undocumented, so `version` wasn't in the contract; `GET /business/{id}` and `PATCH /business/{businessId}` were two OpenAPI paths for one URL. | `@ApiOkResponse` DTOs with `version` for tax, UPI, QR ordering, online store and loyalty; the GET is `:businessId` (`@AllowInactiveBusiness`). | **fixed** |
| BE-SET-17 | A stored `online` method or QR prepayment isn't re-checked when the gateway or UPI later breaks. | The settings pages warn from readiness; checkout still asserts the gateway at payment time. | **deferred** |
| BE-SET-18 | A business that never saved its store settings defaults to `acceptedPaymentMethods: ['cash','online']`, so switching the store on with no gateway is a 409 until Pay online is unticked. | The page warns and disables Pay online; changing the server default to `['cash']` would alter stores that rely on it today. | **deferred** — default — confirm |

---

## 8. Web build notes

- Access is computed on the server (`$lib/server/settings-access.ts`) from the capability map and passed as plain flags; the rail and each page read it. A section whose read is denied renders the forbidden state; deferred/unbacked routes 404.
- Each section's draft is seeded from its query and re-seeds after every load unless dirty (SET-FR-02). The save sends `expectedVersion`; the response replaces the query data and the draft. A 409 keeps the draft visible, shows the conflict message and offers Reload (refetch + re-seed).
- Saves that change what the shell shows (name, logo, palette, features, type) also `invalidate('app:business-context:<slug>')`; nothing calls `invalidateAll`.
- The leave guard (`beforeNavigate`) asks "Leave without saving?" with Stay focused; it covers every dirty section on the page.

---

## 9. Decisions

| # | Decision | Default taken |
|---|---|---|
| D1 | Settings shell | A grouped rail inside the page plane (Business / Money / Operations / Platform) with launch essentials on top; a section sheet below `lg`. |
| D2 | Routes | The old app's paths, so links in docs and the onboarding review keep working. |
| D3 | Concurrency | Optimistic per-section versions; a conflict asks you to reload (no field-level merge). |
| D4 | Service charge | POS orders only, one percent; no service charge on online or QR orders (user, 2026-10-07). Per-order-type overrides not built. **default — confirm** |
| D5 | Delivery | Hidden everywhere in settings (no zones, drivers, fee, delivery toggle, no Delivery row in Features). A stored `acceptsDelivery` is preserved, not shown. Delivery is **not** in `LAUNCH_CONFIG.deferredFeatures`, so the nav and POS still offer it where enabled; adding it there hides it app-wide. **default — confirm** |
| D6 | Tax export, accounting, GST summary, assistant usage | Left to the finance (PRD 13) and assistant (PRD 15) domains; staff and accountants therefore have no Settings entry yet. **default — confirm** |
| D7 | Receipts and printing | No receipt-customisation API exists; "Kitchen routing" covers KOT routing. **default — confirm** |
| D8 | Loyalty tiers and promotions | Programme settings here; tiers and promotions in the Loyalty area (PRD 10). **default — confirm** |
| D9 | API keys | Built here (PRD 16 §5.14), with the MCP endpoint shown under the list. |
| D10 | Gateway order | Razorpay first (INR launch), Stripe second; Dodo never shown. |
| D11 | Webhook URL | `PUBLIC_BACKEND_URL`, else the API origin in development; nothing in production without it. |
| D12 | Unsaved-changes guard | A dialog with Stay focused (not `window.confirm`). |
| D13 | Instant actions | Logo upload, feature switches and gateway Verify apply at once and say so; everything else waits for Save. |
| D15 | Who opens Settings | Owners and managers (the `PATCH …/settings` floor). Staff and accountants get "Settings are for owners and managers" even though the features list is readable by any member. |
| D16 | Layout widths | Settings rail 14 rem beside the app rail from `xl`; label column 11 rem (13 rem from `2xl`) so fields keep ~440 px at 1280. Below `xl` the rail is a section sheet. |
| D14 | Mode-mismatched gateway key | The mode follows the key: the form switches its mode to match the pasted key (and says so); the server refuses an explicit mismatch. Wrong provider is an error. In production, test keys don't count as ready unless the deployment sets `PAYMENTS_ALLOW_TEST_MODE`. |
