# PRD 16 — Tenant settings and features

- **Status:** Draft · **Owner:** product · **Last updated:** 2026-10-06
- **Scope:** parity with the current app plus every audit fix and launch decision. Planned features that don't exist yet are out of scope (see GAPS.md "Out of scope", including its 2026-10-06 update).
- **Builds on:** [00-foundations.md](00-foundations.md) for personas, roles, tenancy, errors, data-fetching, design system and shared packages. Don't restate those here; reference them by section.

## 1. Problem and goals

The settings area configures how a business identifies itself, charges (tender, gateways, tax, service charge), sells online, routes kitchen tickets, rewards customers, which features it runs, and who can reach it by API. Today no section is role-gated, two sections can save defaults over the real config after a failed load, gateway readiness is invisible outside one page, service charge can't be set although pricing taxes it, the tax rate in effect is never shown, exports use broken URLs, and feature swaps aren't atomic (`_review/settings.md` X1–X8; GAPS-14, -26, -32, -43, -52).

| # | Goal | Measured by |
|---|---|---|
| G1 | No settings control is offered to a role, feature state or plan the backend refuses | Per-persona e2e: zero 403s from settings saves across the seeded personas |
| G2 | No section can be saved after its load failed | E2E: force each section GET to 500 → Save disabled everywhere |
| G3 | An owner can't enable online payment or prepayment without a working payment path, and always sees why | E2E with no gateway, with a gateway missing its webhook secret, and with a ready gateway |
| G4 | Wherever a tax rate is shown, the rate the server actually charges is shown; service charge is configurable with its tax treatment explained | E2E: regime on vs off changes the "rate in effect" on General, Tax, Online ordering and Tax export |
| G5 | Every export and webhook URL works in production | E2E against a cross-origin API: tax CSV and accounting download succeed; webhook URL uses `PUBLIC_BACKEND_URL` |

## 2. Personas and roles

> **VIEWER role removed (decision 2026-10-07).** The business `viewer` role no longer exists (existing members were migrated to `staff`). VIEWER columns, rows and criteria below are void; where a read-only rule also names ACCOUNTANT it still applies to ACCOUNTANT.

Personas: owner, franchise owner, manager, accountant, staff (assistant usage only), super admin (via impersonation). Viewers have no settings access. Role lists below are the backend's exact lists (`@BusinessRoles` / `validateBusinessAccess`, no hierarchy, 00 §2.3 R8); `SA` = `super_admin`, `FO` = `franchise_owner`, `RO` = `restaurant_owner`, `MGR` = `manager`, `ACC` = `accountant`, `STF` = `staff`.

| Section | Read | Write | Feature / plan gate | Source |
|---|---|---|---|---|
| General — identity (name, description, address, contact, website) | any member (context) | `PATCH /business/:id`: RO, FO, SA | — | [general](../current/pages/(protected)/[business]/[slug]/settings/page.md) |
| General — logo | any member | `PATCH /business/:id/logo`: RO, FO | — | same |
| General — defaults (timezone, flat tax rate), Hours, Payment methods + currency, Service charge (BE-05) | any member (context) | `PATCH /business/:id/settings`: RO, FO, MGR | — | [hours](../current/pages/(protected)/[business]/[slug]/settings/hours/page.md), [payment-methods](../current/pages/(protected)/[business]/[slug]/settings/payment-methods/page.md) |
| Business type change | — | `POST …/features/preview-type-change`: RO, FO, SA (FO added, Q63) **and** `PATCH /business/:id {type}`: RO, FO, SA → effective RO, FO, SA | — | [features](../current/pages/(protected)/[business]/[slug]/settings/features/page.md) |
| UPI | `GET …/qr/settings`: SA, FO, RO, MGR | `PUT …/qr/settings`: same | — | [payments](../current/pages/(protected)/[business]/[slug]/settings/payments/page.md) |
| QR self-ordering | `GET …/ordering/settings`: SA, FO, RO, MGR | `PUT`: same | — | same |
| Payment credentials | `GET …/payment-credentials`: SA, FO, RO, MGR; verify: same | `PUT`/`DELETE …/:provider`: SA, FO, RO | — | [credentials](../current/pages/(protected)/[business]/[slug]/settings/payments/credentials/page.md) |
| Tax | `GET …/tax/settings`, `/regimes`: SA, FO, RO, MGR | `PUT …/tax/settings`, `POST …/tax/validate`: same | — | [tax](../current/pages/(protected)/[business]/[slug]/settings/tax/page.md) |
| GST summary card | `GET …/tax/gst-summary`: RO, FO, MGR, ACC (owners, managers, accountants) | — | — | same |
| Tax export | `GET …/tax/export`: SA, FO, RO, MGR, ACC (ACC added by BE-30, Q67) | — | — | [tax/export](../current/pages/(protected)/[business]/[slug]/settings/tax/export/page.md) |
| Accounting exports | RO, FO, MGR, ACC | `POST …/accounting/export`: same | — | [accounting](../current/pages/(protected)/[business]/[slug]/settings/accounting/page.md) |
| Online ordering | `GET …/online-ordering/settings`: SA, FO, RO, MGR | `PUT`: same | — | [online-ordering](../current/pages/(protected)/[business]/[slug]/settings/online-ordering/page.md) |
| Kitchen stations | list: any member | create/update/delete, `unassigned-categories`: SA, FO, RO, MGR | `kds` + plan `kitchenDisplay` (owner's plan with BE-15) | [kitchen-stations](../current/pages/(protected)/[business]/[slug]/settings/kitchen-stations/page.md) |
| Loyalty | settings: SA, FO, RO, MGR; tiers/promotions list: any member | settings PUT, tiers POST, promotions POST: SA, FO, RO, MGR | `loyalty` | [loyalty](../current/pages/(protected)/[business]/[slug]/settings/loyalty/page.md) |
| Features | `GET …/features`: any member (`@AllowInactiveBusiness`) | enable/disable: RO, FO, SA (FO added, Q63) | tier + slots | [features](../current/pages/(protected)/[business]/[slug]/settings/features/page.md) |
| API keys | list: SA, FO, RO, MGR (own keys; owners see all); hidden for STF, ACC, viewers (Q36) | create/rotate/revoke/grantable: SA, FO, RO, MGR; `destructive` scope owners only | plan `api` (ENTERPRISE) for create/rotate | [api-keys](../current/pages/(protected)/[business]/[slug]/settings/api-keys/page.md) |
| Assistant usage | `GET …/agent/usage`: SA, FO, RO, MGR, STF; `scope=business`: SA, FO, RO | — | `ai-assistant` | [assistant-usage](../current/pages/(protected)/[business]/[slug]/settings/assistant-usage/page.md) |

Each row becomes one or more capabilities in the 00 §4 map (e.g. `settings.general.identity.edit`, `settings.credentials.edit`); pages call `can()` only.

## 3. Scope

- **In:** the settings shell and nav ([settings/page.md](../current/pages/(protected)/[business]/[slug]/settings/page.md) §Section layout) and the sections in §2. "Gateways & UPI" is split into **UPI** and **QR self-ordering** sections on the same page with independent loads and saves. Tax is renamed **Tax & charges** and holds service charge.
- **Shared ownership.** Four sections are also specified by area PRDs: Tax & charges, Tax export and Accounting by [13-finance.md](13-finance.md) (`FIN-FR-*`); Loyalty by [10-customers-loyalty-campaigns.md](10-customers-loyalty-campaigns.md) (`CRM-FR-*`); API keys and Assistant usage by [15-ai-assistant-api-keys.md](15-ai-assistant-api-keys.md) (`AI-FR-*`). The requirements were checked against each other on 2026-10-06 and agree. This PRD owns the settings shell, nav, section gating and the cross-section pieces (payments readiness, rate in effect, service charge); for page behaviour inside those four sections, the area PRD's FR is authoritative if the two ever diverge.
- **Out / non-goals:**
  - Salon and service-vertical settings (decision 2026-10-06: restaurant-only launch): the "hours required for bookings" warning for service types (part of SET-FR-09), changing to or from a non-food business type (SET-FR-57 offers only the launch types), and the `appointments`, `services`, `memberships` and `classes` features in the Features list (hidden by 00 `FND-FR-114`). The backend keeps all of them.
  - Business notifications page ([settings/notifications](../current/pages/(protected)/[business]/[slug]/settings/notifications/page.md)): **removed** — its toggles are device-only no-ops and push is out of scope (GAPS §5); notification history is part of the out-of-scope notification centre. KDS sound toggles stay on the KDS pages (device settings).
  - GST summary report page, delivery zones, team and permissions, billing, POS tender list behaviour, e-invoice generation per order (owned by their PRDs; linked from here).
  - Promotion edit/deactivate, split shifts and holiday hours (need backend work; GAPS §5 P2).
  - **Non-GST tax regimes** (`vat_eu`, `vat_uk`, `sales_tax_us`, `custom`), their settings blocks, and US sales-tax nexus (`salesTaxConfig.nexusStates`): hidden at launch, code stays generic (FIX-LOG decision 2026-10-06, India-only launch; Q71).
  - Choosing a currency or a country other than INR / India: hidden at launch (same decision). Addresses are Indian, with a 6-digit pincode.
  - Phone verification for online customers (`requirePhoneVerification`) and phone-OTP sign-in: out of launch scope (FIX-LOG decision 2026-10-06, SMS deferred). There are no SMS settings at launch.
  - A fixed-amount service charge (Q65: percent only at launch).

## 4. User stories

- `SET-US-01`: As an owner, I want to edit my business identity and logo, so that receipts and the storefront show the right details.
- `SET-US-02`: As a manager, I want to edit hours and operational defaults but see owner-only fields as read-only, so that I never hit a permission error after typing.
- `SET-US-03`: As an owner, I want to set a service charge and see how it is taxed, so that bills are correct.
- `SET-US-04`: As an owner, I want to see which tax rate is actually charged, so that I don't configure a field that has no effect.
- `SET-US-05`: As an owner, I want gateway credentials with the exact webhook URL and events, and a warning when the webhook secret is missing, so that online payments settle.
- `SET-US-06`: As an owner, I want online ordering to refuse online payment until a gateway is ready, so that customers never reach a checkout they can't pay.
- `SET-US-07`: As an owner or accountant, I want tax and accounting exports that download and show credit notes and net liability, so that I can file returns.
- `SET-US-08`: As an owner, I want to turn features on and off, swap them within my slots and preview a business-type change, so that I never lose a feature by accident.
- `SET-US-09`: As an owner or manager, I want API keys limited to what I may grant, so that I don't create a key the server rejects.
- `SET-US-10`: As a manager, I want kitchen stations to show category names and conflicts clearly, so that every item reaches a station.
- `SET-US-11`: As an owner, I want to set points expiry and custom tiers that the server accepts, so that loyalty works as I expect.

## 5. Functional requirements

### 5.1 Settings shell and nav
| ID | Requirement | Acceptance criteria (testable) | Traces to |
|---|---|---|---|
| `SET-FR-01` | The settings entry and section nav are built from the capability map: a section is listed when the user holds its read capability; feature-gated sections (Kitchen stations `kds`, Loyalty `loyalty`, Assistant usage `ai-assistant`) are hidden when the feature is off; plan-locked sections (API keys without `api`) are shown to owners with a lock and to managers as listed (existing keys stay manageable). Groups: Business (General, Hours), Money (Payment methods, UPI & QR ordering, Payment credentials, Tax & charges, Tax export, Accounting), Operations (Online ordering, Kitchen stations, Loyalty), Platform (Features, API keys, Assistant usage). | Accountant sees only Accounting and Tax export (with BE-30, Q67) and the GST summary link; staff see only Assistant usage when `ai-assistant` is on; viewer has no Settings entry; a manager opening an owner-only URL gets the forbidden state, not a form. | `SETTINGS-MF-03`, `GLOBAL-PERMISSIONS-AND-FEATURES-MF-08`, GAPS-35, GAPS-36, set X1, X3 |
| `SET-FR-02` | Every section is a `Section` (00 §6.1) with its own load; a failed or forbidden load disables that section's save; forms seed reactively and re-seed on reload unless dirty (00 `FND-FR-33`). Every save invalidates exactly the keys it changes (business context for `settings.*` and identity). | Force each section GET to 500: its Save is disabled and the other sections still work. | GAPS-13, GAPS-14, GAPS-16, set X2, X7, X8 |
| `SET-FR-03` | Write controls evaluate the section's write capability: users with read-only access see values as read-only with "Only <roles> can change this". Grace read-only (00 `FND-FR-16`) applies to feature-gated sections (Kitchen stations, Loyalty). A codeless 403 on save renders the same read-only notice (00 §7). | Manager on General identity: fields read-only with the owner notice; no Save button. | set X1, GAPS-20, GAPS-37 |
| `SET-FR-67` | **Launch readiness in the settings nav.** The settings shell shows "N of M launch essentials" and marks each matching nav entry **ready** or **needs attention** (icon plus text). The essentials, each derived from data on load and never from a stored flag or percentage: <br>• **Payment gateway ready:** the payments-readiness evaluator (SET-FR-41, SET-FR-20: an enabled Stripe/Razorpay business credential with a webhook secret, or platform collect where allowed). Marks Payment credentials.<br>• **Tax configured:** `GET …/tax/settings` has `enabled: true` with a regime and default rate, or `enabled: false` (shown as "Not collecting tax"). Marks Tax & charges.<br>• **Hours set:** `settings.businessHours` from the context has at least one open day. Marks Hours.<br>• **Service charge decided:** `settings.serviceCharge` is saved, and a saved 0% counts (needs BE-05). Until BE-05 ships the item is left out and M drops by one. Marks Tax & charges.<br>• **Online ordering on:** `GET …/online-ordering/settings` reports it enabled. Marks Online ordering.<br>An essential whose section isn't in the caller's nav (SET-FR-01) is left out of M. Each save re-evaluates through its own invalidation (SET-FR-17), without a page reload. The evaluator is shared with onboarding review (PRD 02 `ONB-FR-31`). | <ul><li>Fixture with everything done except hours: "4 of 5 launch essentials", with Hours marked needs attention.</li><li>An enabled Razorpay credential without a webhook secret marks Payment credentials needs attention.</li><li>Before BE-05: M is 4 and there's no service-charge marker.</li><li>Saving hours raises N by one without a reload.</li><li>No readiness value is written to any endpoint.</li></ul> | `SETTINGS-SA-04`, design-refs R13, BE-05 |
| `SET-FR-68` | **Settings → Appearance (owner).** The same palette control as onboarding (PRD 02 `ONB-FR-32`): three swatch cards (`ledger`, `graphite`, `stone`) with a live preview, saved as `settings.palette`. Owners and franchise owners only; others don't see the section. Light/dark stays per device and isn't part of this page. | Owner changes to Graphite: the shell repaints at once and stays Graphite for every team member after reload; a manager has no Appearance entry. | decision 2026-10-06 (user), FND-FR-120 |

### 5.2 General
| ID | Requirement | Acceptance criteria (testable) | Traces to |
|---|---|---|---|
| `SET-FR-04` | **Identity** (owners: RO, FO, SA): name (2–100), description (≤ 500), Indian address (street, city, state from the domain Indian-states list, 6-digit **pincode**; country fixed to India and not shown, since other countries are hidden at launch and the address schema stays generic), contact phone (+91), email, **website** (URL). Saved with `PATCH /business/:id` sending only identity fields (no nested `settings`, so `timezone`/`currency` aren't required). | Website round-trips; a manager can't submit. Pincode `40001` is rejected inline, `400001` accepted; the saved address carries country `IN`; no country control is rendered. | `SETTINGS-MF-01`, `SETTINGS-MF-06`, Q71, FIX-LOG 2026-10-06 |
| `SET-FR-05` | **Logo** (RO, FO): crop → `PATCH /business/:id/logo {logo: dataURI}` immediately, independent of the form; Remove sends `{logo: ''}`; non-image files rejected client-side; failure restores the previous preview with the server message. | Remove clears the logo in the shell header without reload. | `current/pages/.../settings/page.md` |
| `SET-FR-06` | **Defaults** (RO, FO, MGR): timezone via the IANA picker, showing the stored `business.timezone` (never the browser's), which defaults to `Asia/Kolkata` at launch; flat tax rate (`settings.taxRate`, 0–100) **disabled while a tax regime is enabled**, with the rate-in-effect component (SET-FR-23) and a link to Tax & charges. Saved with `PATCH /business/:id/settings {timezone, taxRate}`. | With GST enabled, the flat rate field is disabled and shows "Not used — GST India default 5% applies". | `SETTINGS-MF-02`, `SETTINGS-MF-05`, `SETTINGS-SA-02`, GAPS-32, FIX-LOG Decision 2026-10-06 (one tax-rate source) |
| `SET-FR-07` | **Business type change** (RO, SA): in Features (SET-FR-57) — General shows the current type read-only with a link there. | Link present; no type control on General. | `SETTINGS-SA-03` |

### 5.3 Hours
| ID | Requirement | Acceptance criteria (testable) | Traces to |
|---|---|---|---|
| `SET-FR-08` | Weekly hours: per weekday one window `{open, close, isClosed}` in `HH:mm`, with "Closes next day" allowed (close ≤ open means overnight, shown as "22:00 – 02:00 (next day)"); `open == close` is invalid. Day keys stored as the backend's capitalised English names. "Copy Monday to all" copies Monday's times **and** closed flag. Saved with `PATCH /business/:id/settings {businessHours}`. The business timezone is shown next to the times. | Enter Fri 22:00–02:00: saved and reloaded unchanged; the timezone label reads e.g. "Asia/Kolkata". | `SETTINGS-HOURS-MF-01`, `SETTINGS-HOURS-SA-01` |
| `SET-FR-09` | When `businessHours` is absent, show "Hours not set" (not defaults that look saved), with a "Start from typical hours" action that fills editable defaults. The service-type warning that bookings show no availability until hours are saved is deferred (decision 2026-10-06: restaurant-only launch). | New cafe with no hours: "Hours not set" and the action are visible, no booking warning renders; saving clears the notice. | `SETTINGS-HOURS-MF-02` |
| `SET-FR-10` | Read-only for roles outside RO, FO, MGR. | Accountant can't open; staff don't see the section. | `SETTINGS-HOURS-MF-03` |

### 5.4 Payment methods and currency
| ID | Requirement | Acceptance criteria (testable) | Traces to |
|---|---|---|---|
| `SET-FR-11` | Tender toggles use the single domain vocabulary `cash`, `card`, `upi`, `digital` (Q66), shared with onboarding (PRD 02 `ONB-FR-19`) and the POS tender list (PRD 03), which honours this setting; at least one required. Each of `card`/`upi`/`digital` shows the payments-readiness indicator (00 `FND-FR-52`) when it relies on a gateway or UPI settings, linking to Payment credentials or UPI. Saved with `PATCH /business/:id/settings {paymentMethods}`. | A business created through onboarding shows the same tenders here. Turning `card` off here removes Card from the POS tender list after the context reloads. A CI diff checks onboarding, settings and POS read the same domain constant. | `SETTINGS-PAYMENT-METHODS-MF-01`, `-MF-02`, `-SA-01`, GAPS-26, Q66 |
| `SET-FR-12` | Currency: INR at launch. The section shows "Currency: Indian Rupee (INR)" read-only, because the domain launch-currency list has one entry; the picker (domain ISO list, only listed ids sent, BE-40) and its confirm dialog ("Prices are not converted; existing orders, reports and gateway accounts stay in <old>…") stay in code and render only when the launch list has more than one currency (hidden at launch, FIX-LOG 2026-10-06). This is the only place currency is edited. | At launch: no currency picker is rendered and no `PATCH …/settings {currency}` can be sent from the UI; the label reads INR. Unit test with a two-currency launch list: the picker and confirm render. | `SETTINGS-PAYMENT-METHODS-MF-03`, GAPS-44, BE-40, Q71, FIX-LOG 2026-10-06 |
| `SET-FR-13` | The footer links to UPI & QR ordering and Payment credentials. | Links navigate. | `SETTINGS-PAYMENT-METHODS-MF-04` |

### 5.5 UPI and QR self-ordering
| ID | Requirement | Acceptance criteria (testable) | Traces to |
|---|---|---|---|
| `SET-FR-14` | **UPI** section (only for INR businesses): `GET/PUT …/qr/settings {enabled, vpa, merchantName}`; VPA validated client-side with the server pattern `^[\w.-]+@[\w]+$`; merchant name ≤ 50; when enabled with a VPA, a preview QR from `POST …/qr/payment {amount: 1, transactionNote: 'Test QR'}` labelled "Test amount ₹1.00". Non-INR businesses don't see UPI (none exist at launch; the rule stays). | INR business: UPI section shown; invalid VPA blocked inline. Unit test with a non-INR context: no UPI section. | `SETTINGS-PAYMENTS-MF-03` |
| `SET-FR-15` | **QR self-ordering** section with its own load and save: `GET/PUT …/ordering/settings {selfOrderEnabled, requirePrepayment, qrRequireSeated, qrTablePin, qrPrepayAbove}` (the last three are QR anti-abuse, online-ordering brief §7.1: seated-table gate default on, table PIN default off, prepay above a total, empty = off, 0 = always). A UPI load failure never affects this section and vice versa. | Force the UPI GET to 500: QR ordering still loads and saves. | `SETTINGS-PAYMENTS-MF-02`, GAPS-14 |
| `SET-FR-16` | `requirePrepayment` can be turned on only when a payment path exists: a ready gateway (enabled Stripe/Razorpay credential with webhook secret, or platform collect as defined in SET-FR-41; from 00 `FND-FR-52`) **or** UPI enabled. Otherwise the switch is disabled with the reason and a link. When the path is UPI only, show: "Customers self-report UPI payments; staff confirm or reject them on the order (Orders → order)". | No gateway, UPI off: switch disabled; enable UPI → switch enabled with the self-report note. | `SETTINGS-PAYMENTS-MF-01`, GAPS-26, GAPS-27, FIX-LOG C3, ORD-15 |
| `SET-FR-17` | Saves invalidate only their own keys (no `invalidateAll`). | Network log shows no layout reload after a UPI save, only the UPI query and readiness summary. | `SETTINGS-PAYMENTS-MF-04` |

### 5.6 Payment credentials
| ID | Requirement | Acceptance criteria (testable) | Traces to |
|---|---|---|---|
| `SET-FR-18` | Providers shown: Stripe and Razorpay (Dodo hidden: platform billing). Per provider: status (`none` → not configured; `platform` → platform keys, only when the deployment allows platform collect; `business` → active/inactive), mode, "Verified <date>" in the business timezone, masked secret (`••••<last4>`), `hasWebhookSecret`. Form: enabled, mode (`test`/`live`), public key (`publishableKey` / `keyId`), secret key, webhook secret. Secrets start empty; Save sends `{enabled, mode}` plus changed public key and any non-blank secret. Owners (SA, FO, RO) edit and delete; managers see read-only and may Verify. | Manager: Verify works, Save/Delete absent. | `SETTINGS-PAYMENTS-CREDENTIALS-MF-04`, `-MF-05` |
| `SET-FR-19` | **Webhook setup panel** per provider: the URL built from `PUBLIC_BACKEND_URL` — Stripe `${PUBLIC_BACKEND_URL}/webhook/stripe/:businessId`, Razorpay `${PUBLIC_BACKEND_URL}/webhook/razorpay/:businessId` (copy button); the events to subscribe — Razorpay `payment.captured`, `order.paid`; Stripe `payment_intent.succeeded` (settles payments), plus `payment_intent.payment_failed` and `charge.refunded` (informational); and where to paste the signing secret. If `PUBLIC_BACKEND_URL` is unset in production, no URL is shown: "Webhook URL unavailable — ask your administrator to set PUBLIC_BACKEND_URL". In development the API origin is used. | Production config without the var: no URL rendered; with it: exact URL per provider. | `SETTINGS-PAYMENTS-CREDENTIALS-MF-02`, `-SA-01`, GAPS-52, FIX-LOG C2 |
| `SET-FR-20` | **Missing-secret warning:** an enabled Stripe/Razorpay credential with `hasWebhookSecret = false` shows a blocking-severity warning on this page and in the readiness summary: "Webhook secret missing — payments won't be confirmed. Stripe payments only settle by webhook." | Fixture enabled + no secret: warning on credentials, online ordering and UPI & QR ordering. | `SETTINGS-PAYMENTS-CREDENTIALS-MF-01`, GAPS-26 |
| `SET-FR-21` | Key checks before save: Stripe publishable `pk_test_`/`pk_live_`, secret `sk_test_`/`sk_live_` (or `rk_` restricted), webhook `whsec_`; Razorpay key id `rzp_test_`/`rzp_live_`. A prefix that disagrees with the selected mode is a warning that must be acknowledged; a wrong-provider prefix is an error. | `pk_live_…` with mode test → acknowledge-to-save warning. | `SETTINGS-PAYMENTS-CREDENTIALS-MF-05` |
| `SET-FR-22` | Delete (owners, `source === 'business'`) confirms with: "Online payments and prepaid QR orders will stop working for this business." Verify shows `success:false` errors verbatim. | Copy matches; no "fall back to platform defaults". | `SETTINGS-PAYMENTS-CREDENTIALS-MF-03`, ORD-15 |

### 5.7 Tax & charges
| ID | Requirement | Acceptance criteria (testable) | Traces to |
|---|---|---|---|
| `SET-FR-23` | **Rate in effect** component (packages/ui + client-core), used on General, Tax & charges, Online ordering and Tax export: when tax is enabled with a regime → "<Regime name>: default <rate>% (items with their own rate keep it)"; otherwise → "Flat rate <settings.taxRate>%"; tax disabled and flat rate 0 → "No tax charged". Applies to POS, online and QR alike. | Toggle the regime off: every instance switches to the flat rate. | GAPS-32, `SETTINGS-TAX-MF-02`, `SETTINGS-SA-02`, `SETTINGS-ONLINE-ORDERING-SA-02`, `SETTINGS-TAX-EXPORT-SA-02`, FIX-LOG Decision 2026-10-06 |
| `SET-FR-24` | **Service charge** (RO, FO, MGR; requires BE-05): **percent only** at launch (Q65) — a percentage of the discounted subtotal, 0–100 with up to 2 decimals — with an optional override per order type (dine-in, takeaway, delivery; an empty override uses the default). Saved via `PATCH /business/:id/settings {serviceCharge}`. No fixed-amount option. Help text: "Added after discounts and taxed with the order. This applies to every business." Until BE-05 lands the section is hidden (capability `backed:false`) and this PRD's release is blocked (P0). | With BE-05: set 10% → a POS quote on a 100 subtotal with a 10 discount shows service charge 9.00 and tax on 99.00 (server values). `100.5` and `12.345` are rejected inline. A takeaway override of 0 gives a takeaway quote with no service charge while dine-in keeps 10%. No fixed-amount control is rendered. | GAPS-32, `SETTINGS-SA-01`, `SETTINGS-TAX-SA-01`, BE-05, Q65, FIX-LOG Decision 2026-10-05 (GST) |
| `SET-FR-25` | **Tax settings (GST at launch):** load `GET …/tax/settings` and `GET …/tax/regimes` as separate sections; module on/off; regime options are the intersection of `regimes` and the domain launch-regime list, which is `gst_india` only (other regimes hidden at launch; code stays generic); ids sent verbatim; a stored regime not offered renders an error "Unknown tax regime '<id>' — choose GST" and blocks Save until fixed; **GSTIN** (label from `registrationLabel`, ≤ 50) with Validate (`POST …/tax/validate`; `valid:false` with no `error` shows "Not a valid GSTIN"); legal name (≤ 255); **state** (Indian states with GST state codes; sets `regionCode` ≤ 10, `regionName` ≤ 100); default rate from `standardRates`; invoice prefix (≤ 20); financial-year start month (1–12, default April); GST block: composition scheme, **place of supply** (defaults to the state; drives CGST+SGST intra-state vs IGST inter-state), e-invoice enabled, auto-generate e-invoice, e-way bill. The VAT block and the US block (exemption id, `salesTaxConfig.nexusStates`) are hidden at launch; `nexusStates` is out of launch scope. Saved with `PUT …/tax/settings` sending only the GST block. | GST business: GSTIN `27AAPFU0939F1ZV` validates, state Maharashtra saves, place of supply defaults to Maharashtra and reloads unchanged. The regime picker lists only GST. A stored `vat_xx` or `sales_tax_us` shows the unknown-regime error. No VAT or nexus-state control is rendered. | `SETTINGS-TAX-MF-01`, `-MF-04`, `-MF-05`, GAPS-44, BE-40, Q71, FIX-LOG 2026-10-06 |
| `SET-FR-26` | Invoice-number example computed from today in the business timezone (`<prefix>/<FY label>/0001`, FY label `2026-27` when FY starts in April, else `2026`). | On 2026-10-06 with April start: `INV/2026-27/0001`. | `SETTINGS-TAX-MF-05` |
| `SET-FR-27` | **GST summary card** (regime `gst_india`; RO, FO, MGR, ACC): `GET …/tax/gst-summary` for the current month in the business timezone showing taxable value, tax collected, credit notes (count, taxable value, tax), `netTaxLiability` and `netTaxLiabilityLabel` (`payable` → "Payable"; `adjustment carried forward` → "Adjustment carried forward (credit notes exceed tax this period)"), linking to the full GST report. | Fixture with refunds: credit notes and net liability shown with the label. | GAPS-29, `SETTINGS-TAX-SA-02`, FIX-LOG Decision 2026-10-05 (GST credit notes) |
| `SET-FR-28` | Notes under the regime: (a) "Orders created before <deploy date> keep the old tax formula when edited"; (b) when e-invoicing is on, "Generate and check e-invoices from each order" (order PRD). | Copy present. | `SETTINGS-TAX-SA-03`, `-SA-04`, FIX-LOG Decision 2026-10-06 (legacy pricing) |
| `SET-FR-29` | Staff, viewers and accountants can't open the tax form (forbidden state distinct from load failure); accountants reach the GST summary card through Accounting/Reports links. | Accountant on `/settings/tax` → forbidden state with a link to the GST report. | `SETTINGS-TAX-MF-03` |

### 5.8 Tax export
| ID | Requirement | Acceptance criteria (testable) | Traces to |
|---|---|---|---|
| `SET-FR-30` | Separate states: load error (retry), forbidden, tax not enabled (link to Tax & charges), ready. | Force the settings GET to 500: error state, not "Tax not enabled". | `SETTINGS-TAX-EXPORT-MF-04` |
| `SET-FR-31` | Date range picker in the business timezone (date keys), default first of the current month → today; presets last month, current quarter, last quarter, financial year (from `financialYearStart`); `from ≤ to` validated. | In UTC−8 viewing an IST business at 23:00 local, "today" is the IST date. | `SETTINGS-TAX-EXPORT-MF-03`, GAPS-46 |
| `SET-FR-32` | Preview (`format=json`) shows totals, component totals, rate summary, the GST block (B2B + HSN, CGST/SGST/IGST; the VAT EC sales list and US state breakdown blocks are hidden at launch) **and** credit notes (count, taxable value, tax, component totals, rows) plus `netTaxLiability` with the label text (SET-FR-27 wording), the regime used and the rate in effect. | Fixture with a refund shows the credit-note row and net liability. | `SETTINGS-TAX-EXPORT-MF-02`, `-SA-01`, `-SA-02`, GAPS-29 |
| `SET-FR-33` | CSV and JSON downloads go through the shared client using `apiUrl('/business/:businessId/tax/export?from&to&format=csv')` (00 `FND-FR-95/96`); filename from `Content-Disposition`; failures show the server message. | Against a cross-origin API the CSV downloads; a 400 shows its message. | `SETTINGS-TAX-EXPORT-MF-01`, GAPS-52, FE-03 |
| `SET-FR-34` | Accountants can export GST reports (Q67): Tax export is in the accountant's settings nav, gated in the capability map on BE-30 (a launch dependency). | Given an ACCOUNTANT with BE-30 deployed, Tax export is in the nav and the CSV downloads. Without BE-30 the nav item is absent (no 403 surfaced). | `SETTINGS-TAX-EXPORT-MF-05`, BE-30, Q67 |

### 5.9 Accounting exports
| ID | Requirement | Acceptance criteria (testable) | Traces to |
|---|---|---|---|
| `SET-FR-35` | Generate: provider (domain list: QuickBooks IIF, Tally XML, Xero CSV, Zoho Books CSV, Generic CSV) + date range in the business timezone; `startDate ≤ endDate`, so single-day exports are allowed (Q32; backend change, 13-finance FIN-FR-55); `POST …/accounting/export`; the new export appears at the top with its status. | Generate → row with `ready`. | `SETTINGS-ACCOUNTING-MF-04` |
| `SET-FR-36` | History paginated with `limit`/`offset` and `total`; Section states distinguish error and forbidden from empty. | 25 exports → two pages. | `SETTINGS-ACCOUNTING-MF-03`, `-MF-04` |
| `SET-FR-37` | Download via the shared client (`apiUrl`), filename from `Content-Disposition` (fallback `accounting-export-<provider>-<start>-to-<end>.<ext>`), server error messages shown. Download is offered for `ready`; for `downloaded` only once BE-41 serves it again (until then the row says "Downloaded — generate again to re-download"). | Cross-origin download works; a `downloaded` row shows the note before BE-41. | `SETTINGS-ACCOUNTING-MF-01`, `-MF-02`, GAPS-52, FE-04, BE-41 |
| `SET-FR-38` | Accountants reach Accounting and Tax export from the settings entry (their only settings sections). | Accountant nav shows Accounting and, with BE-30, Tax export. | `SETTINGS-ACCOUNTING-SA-01` |

### 5.10 Online ordering
| ID | Requirement | Acceptance criteria (testable) | Traces to |
|---|---|---|---|
| `SET-FR-39` | Load `GET …/online-ordering/settings`; on failure show the error with Retry and **no form** (never defaults). | Force a 500: no switches rendered, Save absent. | `SETTINGS-ONLINE-ORDERING-MF-01`, GAPS-14 |
| `SET-FR-40` | Fields: store enabled; takeaway; delivery (link to Delivery zones for zones and fees); customer sign-in (`authEnabled`: Google sign-in or guest checkout, PRD 06) with the checkout behaviour table from the current doc; phone verification (`requirePhoneVerification`) is **not rendered at launch** (FIX-LOG decision 2026-10-06, SMS deferred) and the save never sets it to `true`; minimum order (`MoneyInput`, 0–100000, business currency); prep time (integer 1–300 minutes); accepted payment methods from the domain online list (`cash`, `online`, `card`). When enabled: at least one order type and one payment method. Saved with `PUT …/online-ordering/settings` (full config); the baseline resets to the response. | Prep time 0 rejected client-side; the minimum shows ₹ (INR). No phone-verification switch is rendered and the PUT body never carries `requirePhoneVerification: true`. | `SETTINGS-ONLINE-ORDERING-MF-03`, `-MF-05`, FIX-LOG 2026-10-06 (SMS deferred) |
| `SET-FR-41` | `online` can be selected only when the payments-readiness summary reports a ready gateway: an enabled Stripe/Razorpay business credential with webhook secret, **or** `source: 'platform'` only when the deployment has `PAYMENTS_ALLOW_PLATFORM_COLLECT=true` and the platform keys are configured (Q75; labelled "Platform payments"). Otherwise the option is disabled with "No payment gateway ready" (or "Webhook secret missing") and a link to Payment credentials. A stored `online` without a ready gateway shows the same warning at the top of the page. | No gateway: `online` disabled; add a ready Razorpay credential → enabled. `source: 'platform'` with the flag off, or with the flag on but no platform keys: not ready. Flag on with keys: ready, labelled "Platform payments". | `SETTINGS-ONLINE-ORDERING-MF-02`, `-SA-01`, GAPS-26, ORD-15, Q75 |
| `SET-FR-42` | Share panel: store URL `${PUBLIC_FRONTEND_URL or origin}/order-online/<slug>`, copy, open in new tab, QR generated locally (QrCode component) with PNG download `<slug>-online-ordering-qr.png`. | No request to a third-party QR service. | `SETTINGS-ONLINE-ORDERING-MF-04`, GAPS-54 |
| `SET-FR-43` | Pricing note: the rate-in-effect component (SET-FR-23) plus "Online and QR totals include the taxable service charge, calculated by the server". | Copy present. | `SETTINGS-ONLINE-ORDERING-SA-02` |

### 5.11 Kitchen stations
| ID | Requirement | Acceptance criteria (testable) | Traces to |
|---|---|---|---|
| `SET-FR-44` | Gate on `kds` (feature-disabled state) and plan `kitchenDisplay` (upgrade state, owner's plan; BE-15); a codeless plan 403 before BE-15 renders the upgrade state for owners and "Your owner's plan doesn't include kitchen stations" for managers. Neither renders as an empty list. | FREE business: upgrade state; `kds` off: feature-disabled state. | `SETTINGS-KITCHEN-STATIONS-MF-01`, GAPS-38, BE-15 |
| `SET-FR-45` | Stations list with category names resolved from the menu categories API (`GET …/menu`, uncached), coverage warning from `GET …/kitchen-stations/unassigned-categories` (uncached after every mutation). | Assigned categories show names, never ids; after a save the unassigned count updates immediately. | `SETTINGS-KITCHEN-STATIONS-MF-02`, `-MF-03`, GAPS-15 |
| `SET-FR-46` | Create/edit: name (required, ≤ 50), display colour (preset swatches or hex, ≤ 7 chars; stored as data and rendered from data), categories (own + unassigned; categories on another station listed as "On <station>" and not selectable). `POST`/`PATCH …/kitchen-stations[/:id]`. The 409 "already assigned to station <name>" shows inline on the category field. | Conflict 409 highlights the category. | `SETTINGS-KITCHEN-STATIONS-MF-04` |
| `SET-FR-47` | Deactivate (soft delete, confirm) → `DELETE …/:id`; the 409 "active orders" shows inline with "Finish or move those orders first". Inactive stations listed separately with **Reactivate** (`PATCH {isActive: true}`); stations reorderable (`PATCH {sortOrder}`; keyboard-accessible move up/down). | Deactivate → appears under Inactive; Reactivate restores it. | `SETTINGS-KITCHEN-STATIONS-MF-05` |
| `SET-FR-48` | Grace read-only per 00 `FND-FR-16`. | With grace active: add/edit/deactivate disabled with the banner. | `SETTINGS-KITCHEN-STATIONS-SA-01`, GAPS-37 |

### 5.12 Loyalty
| ID | Requirement | Acceptance criteria (testable) | Traces to |
|---|---|---|---|
| `SET-FR-49` | Route-gated on `loyalty`; staff/viewers/accountants (settings GET is MANAGER+) get the forbidden state; `FEATURE_DISABLED`, forbidden and load error are distinct; grace read-only per 00. | `loyalty` off: feature-disabled state with a Features link. | `SETTINGS-LOYALTY-MF-01`, `-MF-02`, GAPS-36, GAPS-37 |
| `SET-FR-50` | Programme form validated to match the server: `pointsPerUnit` 0–10000, ≤ 4 dp; `redemptionRate` ≥ 0; `minimumRedemption` ≥ 1. Redemption example in the business currency. `PUT …/loyalty/settings`. Tier thresholds and multipliers are **not** edited here: custom tiers (SET-FR-53) are the one tier model, and the built-in silver/gold/platinum thresholds only seed the default tiers (Q6; PRD 10 is authoritative). | `1.23456` rejected for `pointsPerUnit`. No built-in threshold or multiplier fields are rendered on the programme form. | `SETTINGS-LOYALTY-MF-03`, `-MF-04`, GAPS-41, GAPS-45, Q6 |
| `SET-FR-51` | **Points expiry** `pointsExpiryDays`: "Never" (`null`) or 1–3650 days. Help: "Points expire oldest first, checked nightly; balances never go negative." | Set 365 → reload shows 365; Never sends `null`. | `SETTINGS-LOYALTY-SA-01`, FIX-LOG loyalty batch |
| `SET-FR-52` | Earning help text: "Points are earned on the subtotal after discounts, reversed if the order is cancelled and reversed pro rata on refunds." | Copy present. | `SETTINGS-LOYALTY-MF-04`, FIX-LOG loyalty batch |
| `SET-FR-53` | Custom tiers are the authoritative tier model for earning (Q6; 10-customers-loyalty-campaigns `CRM-FR-38`); a business with no tiers starts from tiers seeded from the built-in defaults. Custom tiers (name required, `minPoints` int ≥ 0, multiplier ≥ 0.01, perks, colour, `sortOrder` re-indexed by `minPoints`) → `POST …/loyalty/tiers {tiers}`; replaced with the server's tiers on success. Promotions list (`?all=true`, uncached) with derived status (Scheduled/Active/Ended/Inactive) in the business timezone; create (`name`, type `bonus_points`/`multiplier` only — `free_item` hidden until it has an item picker; dates as date keys in the business zone; end > start; bonus int ≥ 1 or multiplier > 1). | A promotion created for "today" starts at the business's midnight. A new business shows the seeded tiers. | `current/pages/.../settings/loyalty`, GAPS-46, Q6 |

### 5.13 Features
| ID | Requirement | Acceptance criteria (testable) | Traces to |
|---|---|---|---|
| `SET-FR-54` | Load `GET …/features`: core features (always on), optional features for the type with labels, description, `minimumTier` lock naming the tier ("Requires ENTERPRISE"), `dependsOn`; header with tier and, on FREE, `extraSlotsUsed / extraSlots`. Toggling is for RO, FO and SA (FO added to the enable, disable and preview-type-change routes, Q63); everyone else sees a read-only view. | Manager: no toggles. Franchise owner at one of its locations: toggles enabled, and enabling a feature succeeds (no 403). A fixture business whose server list includes `appointments` shows no Appointments row (deferred, 00 `FND-FR-114`). | `SETTINGS-FEATURES-MF-02`, `-MF-05`, Q63 |
| `SET-FR-55` | Enable/disable confirm dialog lists the cascade before applying: dependencies that will be enabled (and slots they use) and dependents that will be disabled. Server 400/403 messages map to states: "Not enough feature slots…" and "requires <TIER> plan" → upgrade state naming the tier; others inline. After success, reload features **and** the business context so routes and nav update without reload (00 `FND-FR-10`). | Disable `tables` → dialog lists `reservations` and `qr-ordering` as also disabled. | `SETTINGS-FEATURES-MF-03`, GAPS-36 |
| `SET-FR-56` | **Swap** when slots are full: choose an enabled extra to replace. Uses the atomic swap endpoint when BE-25 lands. Until then: disable A, enable B; if B fails, re-enable A and report "Swap failed — <B> couldn't be enabled; <A> was restored"; if restoring A also fails, show a critical error listing what is now off. | Mock B's enable to fail: A is re-enabled and the message shown. | `SETTINGS-FEATURES-MF-01`, GAPS-43, BE-25 |
| `SET-FR-57` | **Business type change** (RO, FO, SA; Q63): pick a new type from domain `BUSINESS_TYPES` filtered by the launch config (`restaurant`, `cafe`, `bar`, `food_truck`; restaurant-only launch, 00 `FND-FR-113`) → `POST …/features/preview-type-change {newType}` → show `willBeDisabled[]`, `willBeAdded[]` and `newSlotLimit` with a typed confirm ("Change to Cafe") → `PATCH /business/:id {type}` → reload context → canonical redirect to `/{newType}/{slug}/settings/features` (00 `FND-FR-06`). | Restaurant → cafe preview lists `kds` and `qr-ordering` disabled (not in the cafe list); after confirm the URL type is `cafe`. The picker offers no salon, spa, gym, retail, clinic or other. | `SETTINGS-FEATURES-SA-01`, `SETTINGS-SA-03`, `BUSINESS-SETUP-SA-01` |
| `SET-FR-58` | **Grace banner** when `graceActive`: "Extras are read-only until <graceExpiresAt in business timezone> and will be turned off unless you upgrade", with a billing CTA (owners) and the list of affected features. Feature toggles themselves stay available (they aren't grace-gated). | Grace fixture: banner with date and CTA; toggles still enabled for owners. | `SETTINGS-FEATURES-MF-04`, GAPS-37 |

### 5.14 API keys
| ID | Requirement | Acceptance criteria (testable) | Traces to |
|---|---|---|---|
| `SET-FR-59` | Page capability: SA, FO, RO, MGR. STAFF and ACCOUNTANT get no list, not even read-only (Q36); they (and a codeless 403 or `API_KEY_ROLE_REQUIRED`) see "API keys are for owners and managers". | Staff or accountant by URL → role-required state and no `GET …/api-keys` request. | `SETTINGS-API-KEYS-MF-02`, GAPS-35, BE-31 |
| `SET-FR-60` | Without plan `api` (ENTERPRISE): existing keys stay listed and revocable; Create and Rotate are replaced by the upgrade state ("API access requires ENTERPRISE"); `PLAN_FEATURE_REQUIRED` (`feature:'api'`) from a race renders the same. | PRO business with an old key: list + revoke work, create shows upgrade. | `SETTINGS-API-KEYS-MF-03`, GAPS-38 |
| `SET-FR-61` | Create dialog driven only by `GET …/api-keys/grantable` → `{role, permissions[], scopes[]}`: scopes picker shows exactly `scopes` (so `destructive` appears only for owners and is never part of "Select all"); permissions picker shows exactly `permissions`, filtered and grouped by the selected scopes with labels from the server labels endpoint (Q74; 15-ai-assistant-api-keys `AI-FR-40`), falling back to grouping by resource prefix with `packages/domain` labels (`RESOURCE_LABELS` for the business type) until that endpoint deploys; name required (≤ 100); expiry never/7/30/90/365 days (ISO computed at submit); at least one scope and one permission. If `grantable` fails, the dialog shows an error instead of a fallback catalogue. Server 400s for permission/scope ceilings and "Maximum of 5 active API keys" show inline. | Manager: no `destructive`; "Select all" never includes it; grantable 500 → create disabled with retry. | `SETTINGS-API-KEYS-MF-01`, `-SA-01`, `-SA-03`, GAPS-39 |
| `SET-FR-62` | One-time reveal: the raw key shown once (masked by default, reveal and copy), held only in memory until the dialog closes (00 `FND-FR-108`). MCP setup guide shows `${PUBLIC_API_BASE}/mcp` and client snippets. | Closing the dialog removes the key from the DOM. | `current/pages/.../api-keys` |
| `SET-FR-63` | List: active and revoked tables; owners see the minting user (`user.name`, `user.email`) on every key and may revoke any; Rotate only on the caller's own active keys; managers see only their keys. The count is labelled "Your active keys: n / 5" for managers and "Active keys: n / 5" for owners. Load errors render the error state. Notes: "Scopes for disabled features are dropped at call time; during a grace period gated scopes are read-only." | Owner sees another user's key with Revoke but no Rotate. | `SETTINGS-API-KEYS-MF-04`, `-MF-05`, `-MF-06`, `-SA-02` |

### 5.15 Assistant usage
| ID | Requirement | Acceptance criteria (testable) | Traces to |
|---|---|---|---|
| `SET-FR-64` | Gate on `ai-assistant` (feature-disabled state linking to Features) and roles SA, FO, RO, MGR, STF (forbidden state for viewers/accountants). | Feature off: state, not a raw 403 message. | `SETTINGS-ASSISTANT-USAGE-MF-01` |
| `SET-FR-65` | Scope switch "Just me" / "Whole business" (business scope for SA, FO, RO) and a date range (`from`/`to`, business-local date keys; default last 30 days) — both uncached; an error after a switch keeps the previous data and shows the error inline. | Switch with a mocked 500: previous totals stay visible with an inline error. | `SETTINGS-ASSISTANT-USAGE-MF-02`, `-SA-01` |
| `SET-FR-66` | Totals (messages, tokens), per-day table (with an accessible bar), today's allowance from `quota` (used today derived from the quota payload or 0 when today has no row). No cost figure while `costMinor` is structurally 0. | No usage today → "0 of <limit> used". | `SETTINGS-ASSISTANT-USAGE-MF-03` |

## 6. Data and contracts

**Endpoints** (all under `/api/v1`; `:id` and `:businessId` are the context business id)
| Section | Method + path | Contract type |
|---|---|---|
| General | `PATCH /business/:id`, `PATCH /business/:id/logo`, `PATCH /business/:id/settings` | `UpdateBusinessIdentityRequest`, `UpdateBusinessLogoRequest`, `UpdateBusinessSettingsRequest {timezone?, currency?, taxRate?, businessHours?, paymentMethods?, serviceCharge? {percent, byOrderType?} (BE-05)}` |
| UPI / QR ordering | `GET/PUT …/qr/settings`, `POST …/qr/payment`, `GET/PUT …/ordering/settings` | `UpiSettings`, `QrPaymentRequest`, `OrderingSettings` |
| Credentials | `GET …/payment-credentials`, `PUT/DELETE …/payment-credentials/:provider`, `POST …/:provider/verify` | `MaskedPaymentCredential[]`, `UpdatePaymentCredentialRequest`, `VerifyResult` |
| Tax | `GET/PUT …/tax/settings`, `GET …/tax/regimes`, `POST …/tax/validate`, `GET …/tax/gst-summary`, `GET …/tax/export?from&to&format` | `TaxSettings`, `RegimeInfo[]`, `TaxValidateResult`, `GstSummary {…, creditNotes, netTaxLiability, netTaxLiabilityLabel}`, `TaxExportReport` |
| Accounting | `GET …/accounting/exports?limit&offset`, `POST …/accounting/export`, `GET …/accounting/exports/:id/download` | `AccountingExport`, `CreateAccountingExportRequest` |
| Online ordering | `GET/PUT …/online-ordering/settings` | `OnlineOrderingConfig` |
| Kitchen stations | `GET/POST …/kitchen-stations`, `PATCH/DELETE …/kitchen-stations/:stationId`, `GET …/kitchen-stations/unassigned-categories`, `GET …/menu` | `KitchenStation`, `UpdateStationRequest {name?, displayColor?, categoryIds?, sortOrder?, isActive?}` |
| Loyalty | `GET/PUT …/loyalty/settings`, `GET/POST …/loyalty/tiers`, `GET/POST …/loyalty/promotions` | `LoyaltySettings {…, pointsExpiryDays: number|null}`, `LoyaltyTier`, `CreatePromotionRequest` |
| Features | `GET …/features`, `POST …/features/enable`, `/disable`, `/preview-type-change`; future atomic swap (BE-25) | `BusinessFeatures`, `TypeChangePreview {currentType, newType, willBeDisabled[], willBeAdded[], newSlotLimit}` |
| API keys | `GET/POST …/api-keys`, `GET …/api-keys/grantable`, `POST …/api-keys/:keyId/rotate`, `DELETE …/api-keys/:keyId` | `ApiKey (+ user for owners)`, `Grantable {role, permissions[], scopes[]}`, `CreateApiKeyResponse {apiKey, key}` |
| Assistant usage | `GET …/agent/usage?scope&from&to` | `UsageResponse` |

- **Domain:** tender vocabulary (`cash`, `card`, `upi`, `digital`; Q66), online payment methods (`cash`, `online`, `card`), currencies and countries with a launch list (INR / India), tax regime ids with a launch list (`gst_india`), Indian states with GST codes, US states (kept, unused at launch), accounting providers and formats, consent-free; payment providers (`stripe`, `razorpay`; `dodo` hidden), webhook event lists per provider, key-prefix rules, feature registry and tiers, `BUSINESS_TYPES`, `RESOURCE_LABELS`, API-key scopes and permissions (labels), promotion types.
- **Validation:** `businessIdentitySchema`, `businessSettingsSchema` (timezone IANA, taxRate 0–100, businessHours with overnight rule, serviceCharge percent 0–100 ≤ 2 dp with optional per-order-type overrides), `addressSchema` (Indian pincode `^[1-9][0-9]{5}$` at launch), `upiSettingsSchema`, `credentialSchema` (prefix rules), `taxSettingsSchema` (DTO lengths, GSTIN format, FY 1–12, rate 0–100), `dateRangeSchema` (business-zone keys, from ≤ to), `onlineOrderingSchema` (min order 0–100000, prep 1–300, ≤ 10 methods), `kitchenStationSchema`, `loyaltySettingsSchema` (4 dp, threshold order, expiry 1–3650 or null), `loyaltyTierSchema`, `promotionSchema`, `createApiKeySchema`.
- **Client state (`client-core`):** queries keyed `biz:<id>:<section>` (uncached by default); `biz:<id>:payments-readiness` derived from credentials + UPI settings and invalidated by both; saves that touch `settings.*`, identity, logo, features or type also invalidate the business context. No persisted storage keys in this area.
- **Realtime:** none of its own; `subscription:plan_changed` (00 §9) refreshes plan-gated sections.

## 7. States and errors

| Section | Loading | Empty | Error (retry) | Forbidden | Feature-disabled / plan | Grace read-only | Offline |
|---|---|---|---|---|---|---|---|
| General / Hours / Payment methods | skeleton | Hours: "Hours not set" | Save disabled | read-only notice | — | — | Save disabled |
| UPI / QR ordering | per section | — | per section, Save disabled | forbidden | — | — | disabled |
| Credentials | skeleton per provider | "Not configured" | banner, actions disabled | read-only for managers | — | — | disabled |
| Tax & charges | per section | — | per section | forbidden (non-MGR+) | service charge hidden until BE-05 | — | disabled |
| Tax export | skeleton | "No invoices in this range" | distinct from not-enabled | forbidden | "Tax not enabled" | — | downloads disabled |
| Accounting | skeleton rows | "No exports yet" | error state | forbidden | — | — | disabled |
| Online ordering | skeleton | — | **no form** | forbidden | `online` disabled without a ready gateway | — | disabled |
| Kitchen stations | skeleton | "No stations" + add | error | forbidden for writes | `kds` off / plan upgrade | writes disabled | disabled |
| Loyalty | skeleton | tiers/promotions empty | error | forbidden | `loyalty` off | writes disabled | disabled |
| Features | skeleton rows | — | error | read-only view | tier locks | banner (toggles allowed) | disabled |
| API keys | skeleton | "No keys yet" + create | error | role-required | `api` upgrade (list/revoke kept) | — | disabled |
| Assistant usage | shimmer | "Nothing yet" | inline, keeps data | forbidden | `ai-assistant` off | — | — |

**Codes to branch on:** `FEATURE_DISABLED`, `FEATURE_GRACE_READONLY`, `PLAN_FEATURE_REQUIRED` (`api`), codeless plan 403 (kitchen stations, until BE-15), `API_KEY_ROLE_REQUIRED` and codeless role 403s, `BUSINESS_SUSPENDED`/`BUSINESS_DELETED` (shell, 00 §3.2; features GET and API-key list/revoke still work while suspended), `GATEWAY_NOT_CONFIGURED`/`PAYMENTS_UNAVAILABLE` (deep links into credentials from other areas), validation 400s (inline, server text), 409 station conflicts (inline), `RATE_LIMITED` (00 §7). Server messages are shown verbatim for every uncoded 4xx.

## 8. Non-functional requirements

- **Security:** secrets are write-only (masked last-4); API keys revealed once; webhook URLs only from configured origins; currency/regime ids only from the domain list; every request uses the context `businessId`.
- **Accessibility:** every form uses `Field` with linked errors; switches have visible labels and state; drag-free reordering (move up/down) for stations and tiers; confirm dialogs restore focus; the GST card and tax preview tables have headers and captions.
- **Performance:** each settings route loads only its own sections (no `invalidateAll`); credentials and readiness load once per page and are shared by components on it.
- **Audit:** all writes are audit-logged server-side; the UI shows "Last changed" only where the API returns it.
- **Currency / timezone:** all money via `formatMoney` in the business currency; all dates (verified at, grace expiry, export ranges, promotion windows, usage days) in the business timezone (00 §12).

## 9. Edge cases

1. **Regime enabled, then disabled:** the flat `settings.taxRate` becomes the rate in effect again; General re-enables the flat field.
2. **Currency changed while gateways exist:** not possible at launch (INR only, SET-FR-12); when the picker is enabled later, the confirm dialog warns and the readiness summary flags credentials whose account currency may differ (informational; the server decides).
3. **Credential enabled in test mode on a live business:** readiness shows "Test mode — real payments won't be taken".
4. **Two owners edit hours concurrently:** last write wins server-side; the second editor gets "Updated elsewhere — reload" if the context reloads while their form is dirty (00 `FND-FR-33`).
5. **Feature disabled while its settings page is open** (another tab): the next request returns `FEATURE_DISABLED`; the section switches to the feature-disabled state, keeping unsaved values visible.
6. **Type change to a type without the current page's feature:** after the redirect, Features is always available, so the user lands there.
7. **Swap restore fails** (SET-FR-56): critical error lists what is off; Features reloads from the server.
8. **Manager with a key whose permissions were later revoked:** the key keeps working only within the manager's effective permissions (server); the UI shows the key's stored permissions with a note.
9. **Kitchen station deactivated while it has open tickets:** server 409; inline message; nothing changes.
10. **Suspended business:** only Features (read) and API keys (list/revoke) remain reachable for owners, per 00 §3.2.
11. **Accountant deep-links to Tax export:** works with BE-30 (Q67); before BE-30 deploys, the forbidden state.
12. **`PUBLIC_BACKEND_URL` set to a URL with a trailing slash:** the builder normalises to one slash.

## 10. Changes vs. today

| Today (cite current doc / MF ID) | Rebuild | Why |
|---|---|---|
| Settings nav unfiltered; managers reach owner forms by URL (`SETTINGS-MF-03`, set X1) | Capability-filtered nav and read-only/forbidden states | 403s after typing |
| Managers edit identity and 403 (`SETTINGS-MF-01`) | Identity owners-only; defaults/hours for managers via `/settings` | Matches backend |
| Flat tax rate editable under a regime (`SETTINGS-MF-02`) | Disabled with rate-in-effect | Decision 2026-10-06 |
| No service charge field (`SETTINGS-SA-01`) | Service charge with tax help (BE-05) | Pricing already taxes it |
| No view of what's left to set up across sections (`SETTINGS-SA-04`) | "N of M launch essentials" with ready / needs-attention markers in the nav, derived from data (SET-FR-67) | design-refs R13 |
| Overnight hours impossible; unset hours look saved (`SETTINGS-HOURS-MF-01/02`) | "Closes next day"; "Hours not set" | Backend supports overnight; bookings fail closed |
| Tender vocabulary differs from onboarding (`SETTINGS-PAYMENT-METHODS-MF-02`) | One domain vocabulary | Data mismatch |
| UPI and QR ordering share one load (`SETTINGS-PAYMENTS-MF-02`) | Independent sections | Saved defaults over real values |
| Prepayment without a payment path (`SETTINGS-PAYMENTS-MF-01`) | Blocked unless gateway or UPI | Customers stuck |
| No webhook-secret warning; wrong webhook URL fallback (`SETTINGS-PAYMENTS-CREDENTIALS-MF-01/02`) | Warning + `PUBLIC_BACKEND_URL` URL + events | Payments never settled |
| `nexusStates` no input; regime any string (`SETTINGS-TAX-MF-01/04`) | GST only at launch (nexus out of scope); ids from API ∩ launch list; unknown regime is an error | India-only launch; money-path risk |
| Phone verification switch for online customers | Not rendered at launch | SMS deferred |
| Built-in tier thresholds and custom tiers both editable | Custom tiers only, seeded from defaults | Q6 |
| Tax CSV relative URL; preview lacks credit notes (`SETTINGS-TAX-EXPORT-MF-01/02`) | URL builder; credit notes + net liability | FE-03; filing figure |
| Accounting download relative URL; re-download 400 (`SETTINGS-ACCOUNTING-MF-01/02`) | URL builder; offer only what the server serves | FE-04 |
| Online ordering saves defaults after a failed load; `online` without gateway (`SETTINGS-ONLINE-ORDERING-MF-01/02`) | No form on error; `online` gated by readiness | Store could be disabled by accident |
| Third-party QR (`SETTINGS-ONLINE-ORDERING-MF-04`) | Local QR | Leak and dependency |
| Kitchen stations empty on plan/feature 403; ids instead of names (`SETTINGS-KITCHEN-STATIONS-MF-01/02`) | Distinct states; names resolved | Managers locked out silently |
| Loyalty generic failure; no expiry field (`SETTINGS-LOYALTY-MF-01`, `-SA-01`) | Feature/forbidden states; `pointsExpiryDays` | Loyalty batch |
| Non-atomic swap (`SETTINGS-FEATURES-MF-01`) | Atomic (BE-25) or compensating restore | Lost features |
| No type-change preview (`SETTINGS-FEATURES-SA-01`) | Preview + typed confirm | Silent feature loss |
| API keys ungated; `destructive` offered to managers (`SETTINGS-API-KEYS-MF-01..03`) | Role/plan gated; `grantable` drives pickers | 400/403 on create |
| Assistant usage raw 403; cached scope switch (`SETTINGS-ASSISTANT-USAGE-MF-01/02`) | Feature/forbidden states; uncached; inline errors | Stale or hidden data |
| Business notifications page with no-op toggles (`SETTINGS-NOTIFICATIONS-MF-01/02`) | Removed | No fake controls (GAPS-40) |

## 11. Dependencies and open questions

**Backend dependencies**
| BE | Needed for | Status |
|---|---|---|
| BE-05 `serviceCharge` in the settings DTO: percent 0–100 (2 dp), optional per order type | SET-FR-24 (release blocker); SET-FR-67 service-charge essential | queued; shape decided (Q65) |
| BE-15 owner's plan in `SubscriptionGuard` + `PLAN_FEATURE_REQUIRED` | SET-FR-44 | queued |
| BE-25 atomic feature swap | SET-FR-56 (compensating restore until then) | not queued |
| BE-30 accountant access to tax export and settings read | SET-FR-34 | decided (Q67); not queued |
| BE-31 reachable `API_KEY_ROLE_REQUIRED` | SET-FR-59 (codeless 403 handled meanwhile) | queued |
| BE-32 codes on `validateBusinessAccess` 403s | SET-FR-03 | not queued |
| BE-40 validate regime and currency ids | SET-FR-12, SET-FR-25 | queued |
| BE-41 serve `downloaded` accounting exports | SET-FR-37 | not queued |
| BE-46 bust HTTP cache on writes | post-save reads in every section | not queued |
| `FRANCHISE_OWNER` on the enable, disable and preview-type-change feature routes | SET-FR-54, SET-FR-57 | decided (Q63); not queued |
| `API_KEY_ROLES` on `GET /api-keys` | SET-FR-59 | decided (Q36); not queued (15 BE-new-AI-02) |
| Permission/scope labels and mapping endpoint | SET-FR-61 | decided (Q74); not queued (15 BE-new-AI-05) |
| Platform-collect readiness reports the flag and platform-key presence | SET-FR-41 | decided (Q75); verify |

**Open questions:** none; all resolved (see [OPEN-QUESTIONS.md](OPEN-QUESTIONS.md)).
- Resolved: Q66 → keep `settings.paymentMethods`; the POS tender list honours it, with one shared value set (`cash`, `card`, `upi`, `digital`) that onboarding also writes (SET-FR-11).
- Resolved: Q65 → service charge is percent only at launch (0–100, 2 dp), optional per order type (SET-FR-24).
- Resolved: Q67 → accountants can export GST reports; MANAGER+ and ACCOUNTANT (BE-30; SET-FR-34).
- Resolved: Q6 → custom tiers via `/loyalty/tiers` are the model; the built-in thresholds become seeded defaults (SET-FR-50, -53; PRD 10).
- Resolved: Q74 → the server exposes labels and grouping for permissions and scopes (SET-FR-61).
- Resolved: Q75 → platform collect counts as ready only when `PAYMENTS_ALLOW_PLATFORM_COLLECT=true` and the platform keys are configured (SET-FR-41).
- Also applied: Q63 (franchise owners change features, SET-FR-54/57), Q36 (API keys hidden for STAFF/ACCOUNTANT, SET-FR-59), Q32 (single-day accounting export, SET-FR-35), Q71/Q73 and the India-only decision (SET-FR-04, -06, -12, -25), SMS deferred (SET-FR-40).

## 12. Release criteria

- [ ] Per-persona e2e (owner, franchise owner, manager, accountant, staff, viewer): each sees exactly the sections and write controls in §2; no settings save returns 403.
- [ ] E2E: forced 500 on each section's GET disables its Save (online ordering shows no form).
- [ ] E2E: payments readiness — no gateway / gateway without webhook secret / ready gateway — drives online ordering `online`, QR prepayment and the credentials warning.
- [ ] E2E: webhook URL from `PUBLIC_BACKEND_URL` per provider; hidden when unset in production config.
- [ ] E2E: rate in effect switches on all four surfaces when the regime toggles; service charge saves and a POS quote reflects it (with BE-05).
- [ ] E2E: tax CSV and accounting download against a cross-origin API; tax preview shows credit notes and net liability.
- [ ] E2E: only GST is offered; GSTIN, state and place of supply round-trip; unknown or hidden stored regime blocks Save; no nexus-state, currency or country control is rendered.
- [ ] E2E: franchise owner toggles a feature at its location; accountant downloads the GST CSV (with BE-30); no phone-verification switch on online ordering.
- [ ] E2E: feature enable cascade preview; swap failure restores the original; type-change preview → confirm → canonical redirect.
- [ ] E2E: API keys — manager never offered `destructive`; non-`api` plan keeps list/revoke and shows upgrade; owner sees minting user.
- [ ] E2E: kitchen stations upgrade and feature-disabled states; inactive station reactivation; conflict 409 inline.
- [ ] E2E: loyalty expiry Never ↔ 365 days; threshold order validation; grace read-only.
- [ ] Money-path: unit tests for the readiness evaluator and rate-in-effect resolver; no client tax maths (lint).
- [ ] axe zero serious/critical on every settings route; keyboard-only save on General, Hours, Tax & charges and API-key create.
