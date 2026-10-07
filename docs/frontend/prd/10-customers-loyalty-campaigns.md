# PRD 10 — Customers, loyalty and campaigns (staff CRM)

- **Status:** Draft · **Owner:** product · **Last updated:** 2026-10-06
- **Scope:** parity with the current app plus every audit fix and launch decision. Planned features that don't exist yet are out of scope (see GAPS.md "Out of scope", including its 2026-10-06 update: campaign dispatch, consent and unsubscribe are **in** launch scope).
- **Builds on:** [00-foundations.md](00-foundations.md) for personas, roles, tenancy, errors, data-fetching, design system and shared packages. Referenced here: **§5** routing & access (anonymous allowlist for the unsubscribe page), **§7** errors, **§8** money paths & idempotency (attempt keys, reused here for campaign send and points adjust), **§11** storage & logout hygiene (PII never persisted).

## 1. Problem and goals

Staff manage the per-business `Customer` record (AES-256-GCM PII with a blind index), segment customers, send email campaigns (SMS is deferred at launch, FIX-LOG 2026-10-06), and run a loyalty programme. Today segments never list (shadowed route), the segment preview shows ciphertext, campaign send is a stub with no consent and can double-send, export always 404s, errors look like empty lists, and loyalty columns are joined from a top-20 leaderboard.

| # | Goal (measurable at launch) |
|---|---|
| G1 | A campaign reaches only customers with recorded consent for that channel, and each recipient gets at most one message per campaign (double click, retry, two tabs). |
| G2 | Every unsubscribe link works anonymously and takes effect before the next send. |
| G3 | No screen, export or preview ever shows ciphertext; no customer PII is written to client storage, URLs or SW caches. |
| G4 | Every customer, segment, campaign and loyalty section renders exactly one of loading, error, forbidden, feature-disabled, read-only, empty or data. |
| G5 | Loyalty settings the server accepts are exactly what the UI lets staff enter (incl. `pointsExpiryDays`). |

## 2. Personas and roles

> **VIEWER role removed (decision 2026-10-07).** The business `viewer` role no longer exists (existing members were migrated to `staff`). VIEWER columns, rows and criteria below are void; where a read-only rule also names ACCOUNTANT it still applies to ACCOUNTANT.

Roles per 00-foundations. `OWNER` = `restaurant_owner`; `MANAGER+` = SUPER_ADMIN, FRANCHISE_OWNER, OWNER, MANAGER. `CUSTOMER_PII_ROLES` = MANAGER+ and STAFF.

| Capability | MANAGER+ | STAFF | ACCOUNTANT | Backend gate (cited) |
|---|---|---|---|---|
| List, search, view, create, edit customers | yes | yes | no | `CustomerController` class-gated to `CUSTOMER_PII_ROLES` ([customers](../current/pages/(protected)/[business]/[slug]/customers/page.md)) |
| Customer stats | yes | yes | yes | `GET …/customers/stats` override |
| Export, delete customer | yes | no | no | MANAGER+ (`customer.controller.ts:141,231`) |
| Record or withdraw marketing consent | yes | no (sees consent state read-only) | no | MANAGER+ (Q10; BE-20 consent write) |
| Data-subject export and erase of one customer (on request) | yes | no | no | MANAGER+ (Q9; BE-CRM-01, new) |
| Segments (all routes) | yes | no | no | `SegmentController` MANAGER+ ([segments](../current/pages/(protected)/[business]/[slug]/customers/segments/page.md)) |
| Campaigns (all routes) | yes | no | no | `CampaignController` MANAGER+ ([campaigns](../current/pages/(protected)/[business]/[slug]/customers/campaigns/page.md)) |
| Loyalty account, tier, transactions (read) | yes | yes (masked per BE-28) | no | feature `loyalty`; no role override ([detail](../current/pages/(protected)/[business]/[slug]/customers/[customerId]/page.md)) |
| Loyalty settings read/write, tiers/promotions write, adjust, referrals | yes | settings read masked (BE-28) | no | `@RequireBusinessFeature('loyalty')`, MANAGER+ ([loyalty settings](../current/pages/(protected)/[business]/[slug]/settings/loyalty/page.md)); referrals MANAGER+ (CUS-23 fixed) |
| Tiers and promotions read | yes | yes | yes | any member |

## 3. Scope

- **In:**
  - Staff-initiated data-subject export and erase of a per-business `Customer` record (Q9, decision 2026-10-06; CRM-FR-42).
  - [`/[business]/[slug]/customers`](../current/pages/(protected)/[business]/[slug]/customers/page.md): list, search, filters, stats, insights, create/edit/delete, export, loyalty columns.
  - [`/customers/[customerId]`](../current/pages/(protected)/[business]/[slug]/customers/[customerId]/page.md): profile, orders, loyalty card, adjust, referrals, consent.
  - [`/customers/segments`](../current/pages/(protected)/[business]/[slug]/customers/segments/page.md): list, rule builder, preview, refresh, delete.
  - [`/customers/campaigns`](../current/pages/(protected)/[business]/[slug]/customers/campaigns/page.md): compose, consent-filtered audience, idempotent send, status and stats, delete.
  - New anonymous page `/unsubscribe/[token]` (BE-20).
  - [`/settings/loyalty`](../current/pages/(protected)/[business]/[slug]/settings/loyalty/page.md): programme, tiers, `pointsExpiryDays`, promotions.
- **Out / non-goals:**
  - SMS campaigns, SMS consent capture and SMS opt-out ("reply STOP") handling: deferred with SMS (FIX-LOG decision 2026-10-06, SMS deferred; Q8). Campaigns are email-only at launch; the channel model stays generic.
  - segment edit, campaign draft edit, promotion edit/deactivate, segment `autoRefresh` (GAPS §5 P2 list); redemption at the POS (POS PRD); customer-side loyalty view ([06](06-online-ordering-customer-accounts.md) ONL-FR-57); consent capture at checkout ([06](06-online-ordering-customer-accounts.md) ONL-FR-30).

## 4. User stories

- `CRM-US-01`: As staff, I want to find a customer by exact phone or email, so that I can attach an order or answer a question.
- `CRM-US-02`: As a manager, I want to record and withdraw a customer's marketing consent, so that we only message people who agreed.
- `CRM-US-03`: As a manager, I want to see how many consented customers a campaign will reach before I send it.
- `CRM-US-04`: As a manager, I want a send to go out exactly once even if I click twice or the network drops.
- `CRM-US-05`: As a customer who got a campaign email, I want to unsubscribe with one click, without an account.
- `CRM-US-06`: As a manager, I want to set points expiry and tier rules that the server will accept.
- `CRM-US-07`: As a manager, I want to correct a customer's points with a reason and see the full history, including refund reversals.

## 5. Functional requirements

### 5.1 Access and states

| ID | Requirement | Acceptance criteria (testable) | Traces to |
|---|---|---|---|
| `CRM-FR-01` | Gate every page and action from the capability map | Customers routes: `CUSTOMER_PII_ROLES`. Export and Delete: MANAGER+ only (hidden for STAFF). Segments and Campaigns: MANAGER+ in nav and route guard; nav entries under Customers. Loyalty UI: feature `loyalty` + role per §2. Test per role: no visible action returns 403. | `CUSTOMERS-MF-03`; `CUSTOMERS-SA-04`; `CUSTOMERS-SEGMENTS-MF-03`, `-SA-03`; `CUSTOMERS-CAMPAIGNS-MF-07`, `-SA-03`; GAPS-35, GAPS-36 |
| `CRM-FR-02` | Settled per-section states | Each load (list, stats, insights, loyalty, segments, campaigns) renders its own loading, error (retry), forbidden, `FEATURE_DISABLED` ("Loyalty is turned off" + link to features for owners), grace read-only, empty or data. A failed load never shows "No customers yet". Detail distinguishes 404, 403, feature-disabled and network. | `CUSTOMERS-MF-02`; `CUSTOMERS-SA-02`; `CUSTOMERS-CUSTOMERID-MF-01`; GAPS-13 |
| `CRM-FR-03` | Grace period is read-only | With `FEATURE_GRACE_READONLY`, every loyalty write is disabled with the explanation and billing link (00-foundations §7). | `SETTINGS-LOYALTY-MF-02`; GAPS-37 |

### 5.2 Customer list

| ID | Requirement | Acceptance criteria (testable) | Traces to |
|---|---|---|---|
| `CRM-FR-04` | Blind-index search semantics | One search box: name substring, or **exact** full phone or email. Hint text says so. Phone input normalised to E.164 the same way the server normalises the blind index (CAT-10) before sending. Test: `+91 98765 43210` and `9876543210` both find the customer once CAT-10 lands. | `CUSTOMERS-MF-05`; CAT-10 |
| `CRM-FR-05` | PII search terms stay out of the URL | Status, tag, page and size are in the URL; the search term is not written to the address bar, history or any storage when it looks like a phone or email. | GAPS-57; CLAUDE.md PII rule |
| `CRM-FR-06` | Server filters and paging | Status (`active`/`inactive`), tags (P2), page size 1–100, offset; totals from the server. | `CUSTOMERS-SA-03`; GAPS-17 |
| `CRM-FR-07` | Create and edit | One `packages/validation` schema per DTO (name ≤255, phone ≤20 (Indian mobile normalised to E.164 at launch), email, address parts with a 6-digit Indian pincode, notes ≤2000, tags, `taxId` labelled "GSTIN" and validated as a 15-character GSTIN when tax is enabled, status on edit). Clearing an optional field sends `null`. 409 → "A customer with this phone already exists". | `CUSTOMERS` Validation; GAPS-41, GAPS-42 |
| `CRM-FR-08` | Delete (MANAGER+) | Confirm dialog. 400 "has orders" → offer "Set inactive" in the same dialog. A campaign-recipient FK error never shows a raw 500 (CAT-39). Also available on the detail page. | `CUSTOMERS-MF-06`; `CUSTOMERS-CUSTOMERID-SA-01`; CAT-39 |
| `CRM-FR-09` | Export (MANAGER+) | `GET …/customers/export?status&search` built from the API base and downloaded through the authenticated client so 401/503 apply (00-foundations URL builder). Test: CSV downloads in a prod-like build. | `CUSTOMERS-MF-01`; GAPS-52, GAPS-53; FE-02 |
| `CRM-FR-10` | Stats and insights | Business currency everywhere (no `USD`). Insights refetch after create/edit/delete (BE-46 busts the 60 s server cache). | `CUSTOMERS-MF-07`; GAPS-45; BE-46 |
| `CRM-FR-11` | Loyalty per row from the server | Points and tier come with each list row (or one batch read for the page), not a client join on the top-20 leaderboard. Shown only when `loyalty` is enabled. | `CUSTOMERS-MF-04` |

### 5.3 Customer detail and loyalty card

| ID | Requirement | Acceptance criteria (testable) | Traces to |
|---|---|---|---|
| `CRM-FR-12` | Profile and orders | Decrypted profile; latest orders with number, date, type, status, refund-aware payment status, total; each row links to `orders/[orderId]`. | `CUSTOMERS-CUSTOMERID-MF-02`; GAPS-29 |
| `CRM-FR-13` | Loyalty card gated deliberately | STAFF+ see points, tier, tier progress and history when `loyalty` is on; adjust and referral actions only for MANAGER+. Visibility never depends on an accidental 403. | `CUSTOMERS-CUSTOMERID-MF-03`; BE-28 |
| `CRM-FR-14` | Adjust points | Integer, non-zero, reason required; button disabled while pending; the POST is never auto-retried (00-foundations §8: non-keyed write); "would go below zero" shows the server message; card refreshes after success. | `CUSTOMERS-CUSTOMERID-MF-04`; CUS-10 |
| `CRM-FR-15` | Referral code | Shows the customer's existing code on open; "Generate" only when none exists; copy and share. MANAGER+ can complete a referral by code (`POST …/loyalty/referrals/:code/complete`); a second completion shows the server's "already completed". | `CUSTOMERS-CUSTOMERID-MF-05`, `-SA-03`; CUS-23 |
| `CRM-FR-16` | Full loyalty history | Paged transactions (`…/transactions?limit&offset`) with every type from `packages/domain`: earn, redeem, adjust, expire, **reverse**; reverse and earn rows link to their order. | `CUSTOMERS-CUSTOMERID-SA-04`; `GLOBAL-DOMAIN-CONSTANTS-MF-02` |
| `CRM-FR-17` | Expiring points | "N points expire on D" only from a server summary; hidden when `pointsExpiryDays` is `null` or no summary is returned. Never computed from the last 5 rows. | `CUSTOMERS-CUSTOMERID-MF-06`; CUS-22 |

### 5.4 Consent

| ID | Requirement | Acceptance criteria (testable) | Traces to |
|---|---|---|---|
| `CRM-FR-18` | Consent panel per customer | Consent is stored per business **and** channel (Q4) and the consent record is the source of truth (Q68). At launch only the email channel is shown and collected; the SMS row is not rendered (SMS deferred). Shows state (granted, withdrawn, unsubscribed, none), source (staff, online checkout, QR, unsubscribe link), timestamp, who recorded it, and history. **MANAGER+ only** can record consent with an attestation ("The customer agreed to receive …") and withdraw it (Q10); STAFF see the state read-only. Unsubscribed can only be re-granted with a new attestation. Given STAFF, no record/withdraw control renders and a direct consent write returns 403. | `CUSTOMERS-SA-01`; `CUSTOMERS-CUSTOMERID-SA-02`; GAPS-58; BE-20; CAT-11; Q4, Q10, Q68; FIX-LOG 2026-10-06 (SMS deferred) |
| `CRM-FR-19` | Consent on create | For MANAGER+, the create dialog has one unticked email-consent checkbox with the attestation text; no default grant and no SMS checkbox at launch. For STAFF the checkbox is absent and the customer is created with no consent. | BE-20; Q10; FIX-LOG 2026-10-06 (SMS deferred) |

### 5.5 Segments

| ID | Requirement | Acceptance criteria (testable) | Traces to |
|---|---|---|---|
| `CRM-FR-20` | The list renders | `GET …/customers/segments` returns segments (BE-16 route-order fix). Release is blocked until a created segment appears in the list (e2e). | `CUSTOMERS-SEGMENTS-MF-01`; BE-16; FE-10 |
| `CRM-FR-21` | Typed rule builder | One row per field (`minOrders` int ≥0, `minSpend` money ≥0, `lastVisitDays` int ≥1, `tags`, `status`); a used field can't be added twice; copy says all rules must match (AND); no operator control. Server 400s shown on the field. | `CUSTOMERS-SEGMENTS-MF-04`; CAT-27 |
| `CRM-FR-22` | Preview never shows ciphertext | Preview shows count and up to 50 customers with server-decrypted name and masked phone/email (BE-19). Contract test: preview fixture values never match the encryption envelope; runtime guard per CRM-FR-40. | `CUSTOMERS-SEGMENTS-MF-02`; GAPS-57; BE-19 |
| `CRM-FR-23` | Counts and refresh | `autoRefresh` toggle hidden; each segment shows "Last refreshed" and a manual Refresh. Spend summaries in the business currency. | `CUSTOMERS-SEGMENTS-MF-05`, `-MF-06` |
| `CRM-FR-24` | Delete | Confirm dialog warns that campaigns using the segment lose their target. | segments actions |

### 5.6 Campaigns

| ID | Requirement | Acceptance criteria (testable) | Traces to |
|---|---|---|---|
| `CRM-FR-25` | Compose (email-only at launch) | Name, subject (required), body, audience (all active customers or a segment, working picker after BE-16). The channel is email (Resend); the channel picker shows email only, and SMS and "both" are not rendered at launch even if a provider flag is returned. Channel availability still comes from the backend so SMS can return later without a client rewrite. Test: no `channel: 'sms'` or `'both'` request can be built from the UI. | `CUSTOMERS-CAMPAIGNS-MF-04`; BE-20; FIX-LOG 2026-10-06 (SMS deferred: campaigns email-only) |
| `CRM-FR-26` | Required footer preview | The compose preview shows the email footer the server appends (business name and address, unsubscribe link). Staff can't remove it. (The SMS opt-out instruction is deferred with SMS.) | BE-20; CAT-11; FIX-LOG 2026-10-06 (SMS deferred) |
| `CRM-FR-27` | Consent-filtered audience | Before send, the server-computed count shows: will receive, and excluded by reason (no email consent, unsubscribed, no email address). The send button shows the "will receive" number. 0 recipients → Send disabled with the reason. | `CUSTOMERS-CAMPAIGNS-MF-02`; BE-20 |
| `CRM-FR-28` | Idempotent send | Send opens a confirm dialog (channel, count). Confirm mints one key per send attempt (00-foundations §8), reused on every retry; the button disables on click. "Already sending/sent" 400 → refresh status, no error toast. Test: double click and a forced retry → one recipient row per customer. | `CUSTOMERS-CAMPAIGNS-MF-03`; GAPS-43; BE-20; CAT-12 |
| `CRM-FR-29` | Status lifecycle | draft → sending → sent, or failed / partially failed from the server. While any campaign is `sending`, its status and stats poll uncached every 5 s and stop at a terminal state; a server-marked stuck campaign shows failed with the reason. | `CUSTOMERS-CAMPAIGNS-MF-06`; CAT-28; GAPS-15 |
| `CRM-FR-30` | Honest stats | The funnel shows only metrics the backend reports as tracked (sent, failed always; delivered, opened only when provider webhooks feed them). Uncached reads. Before real dispatch exists, no funnel is shown. | `CUSTOMERS-CAMPAIGNS-MF-01`, `-MF-06` |
| `CRM-FR-31` | Scheduling | Shipped at launch (Q11): BE-20 schedules sends on the existing BullMQ queue, idempotent per recipient. "Send later" takes a future time entered and shown in the business timezone (Asia/Kolkata default); the campaign shows `scheduled` with that time until it starts sending. Given a time in the past, Schedule is disabled. Given the job fires twice (retry), each recipient still gets one email (server test). Consent and unsubscribes are evaluated at send time, not at scheduling. | `CUSTOMERS-CAMPAIGNS-MF-05`; GAPS-46; Q11; BE-20 |
| `CRM-FR-32` | Accurate copy and delete | Create says "Saved as draft"; sending is a separate action. Delete hidden while sending. | `CUSTOMERS-CAMPAIGNS-MF-08` |
| `CRM-FR-33` | Anonymous unsubscribe page | `/unsubscribe/[token]` (on the foundations allowlist, [19](19-public-site-tracking.md) §3 allowlist): shows business name and channel, one "Unsubscribe" button (`POST` per BE-20; also works as RFC 8058 one-click from the mail client server-side), idempotent success ("You're unsubscribed"), invalid/expired token state. No staff or customer session; no PII shown beyond a masked address. | `CUSTOMERS-CAMPAIGNS-SA-01`; GAPS-58; BE-20 |

### 5.7 Loyalty settings

| ID | Requirement | Acceptance criteria (testable) | Traces to |
|---|---|---|---|
| `CRM-FR-34` | Route gating and states | Route guarded by feature `loyalty` and MANAGER+ (STAFF read-only masked per BE-28, or hidden). Feature off, forbidden and load error are distinct states; a failed load disables Save (GAPS-14). | `SETTINGS-LOYALTY-MF-01`; GAPS-14, GAPS-36 |
| `CRM-FR-35` | Validation matches the server | `pointsPerUnit` 0–10000 ≤4 dp; `redemptionRate` ≥0; `minimumRedemption` ≥1; tier name required and unique, `minPoints` int ≥0 and strictly increasing across tiers, multiplier 0.01–10 ≤4 dp; promotion end > start. Shared schema in `packages/validation`. | `SETTINGS-LOYALTY-MF-03` |
| `CRM-FR-36` | `pointsExpiryDays` | "Never" (`null`) or 1–3650 days. Help: applies to points earned from now on only (Q7); oldest points expire first, checked nightly, a balance never goes negative. Given a customer with 500 points earned before expiry was enabled, when it is set to 30 days, then those 500 points never expire and only later earns carry an `expiresAt`. | `SETTINGS-LOYALTY-SA-01`; CUS-22; FIX-LOG Loyalty; Q7 |
| `CRM-FR-37` | Earn and reversal help text | States that points are earned on subtotal minus discounts at completion, reversed on cancel, and reversed pro rata on refunds (refunded ÷ tax-inclusive total, max 100%). Redemption example in the business currency. | `SETTINGS-LOYALTY-MF-04`; FIX-LOG Decision 2026-10-05 (reversal fraction) |
| `CRM-FR-38` | One tier model: custom tiers | The page edits custom tiers (`/loyalty/tiers`) only (Q6). New programmes are seeded with Silver/Gold/Platinum as editable custom tiers using the former built-in thresholds; the built-in threshold/multiplier fields are not shown. Earning uses the custom tiers. Test: a fresh business shows three seeded tiers; renaming Gold and changing its `minPoints` changes the tier a customer earns at. | CUS-30; Q6 |
| `CRM-FR-39` | Promotions | Create (bonus points, multiplier; `free_item` hidden until an item picker exists) and list with Scheduled / Active / Ended / Inactive computed in the business timezone. | settings/loyalty actions; GAPS-46 |

### 5.8 Encrypted PII handling

| ID | Requirement | Acceptance criteria (testable) | Traces to |
|---|---|---|---|
| `CRM-FR-40` | Never show ciphertext | PII fields are typed as such in `packages/contract`. A value matching the encryption envelope format renders "Unavailable" and reports a client error event (no value in the report). Contract tests cover list, detail, segment preview, campaign recipients and export. | GAPS-57; CAT-27; BE-19 |
| `CRM-FR-41` | PII never persisted client-side | Customer name, phone, email, address and notes are never written to localStorage, sessionStorage, IndexedDB, Cache Storage, URLs or analytics. Staff API responses are NetworkOnly (00-foundations §11). Test: storage and Cache Storage scan after a CRM session is clean. | GAPS-55, GAPS-57 |

### 5.9 Data-subject requests (per-business `Customer`)

| ID | Requirement | Acceptance criteria (testable) | Traces to |
|---|---|---|---|
| `CRM-FR-42` | Staff-initiated export and erase of one customer on request (MANAGER+) | On the customer detail page, MANAGER+ see "Export this customer's data" and "Erase this customer". Export downloads (authenticated client, never cached, never persisted) the decrypted profile, consent history, loyalty account and transactions, and order references. Erase opens a confirm that requires typing the customer's name, then the server crypto-erases or anonymises the PII, withdraws all consent, and keeps order and tax records with the customer reference anonymised (GST record retention). Both actions are audited (who, when, no PII in the audit row). Given STAFF, neither action renders and the endpoints return 403. Given an erased customer, the list shows "Erased customer" and search by the old phone or email finds nothing. | `CUSTOMERS-SA-01`; CUS-21; Q9; FIX-LOG 2026-10-06 (export and erase in launch scope); BE-CRM-01 |

## 6. Data and contracts

| Area | Endpoints (`/api/v1/business/:businessId/…`) |
|---|---|
| Customers | `GET customers?search&status&tags&limit&offset`, `GET customers/stats`, `GET customers/insights`, `POST customers`, `PATCH customers/:id`, `DELETE customers/:id`, `GET customers/export?status&search`, `GET customers/:id/orders` |
| Loyalty | `GET loyalty/settings`, `PUT loyalty/settings`, `GET/POST loyalty/tiers`, `GET loyalty/promotions?all=true`, `POST loyalty/promotions`, `GET loyalty/customers/:id`, `GET loyalty/customers/:id/transactions?limit&offset`, `GET loyalty/accounts/:id/tier`, `POST loyalty/customers/:id/adjust`, `POST loyalty/referrals`, `POST loyalty/referrals/:code/complete` |
| Segments | `GET customers/segments` (BE-16), `POST customers/segments`, `POST customers/segments/preview`, `POST customers/segments/:id/refresh`, `DELETE customers/segments/:id` |
| Campaigns | `GET campaigns`, `POST campaigns`, `POST campaigns/:id/send` (+ key), `GET campaigns/:id/stats`, `DELETE campaigns/:id`; BE-20: audience count, channel availability, consent read/write per customer |
| Public | BE-20 unsubscribe read + confirm by token |
| Data-subject requests | **BE-CRM-01:** customer data export and erase (MANAGER+, audited), e.g. `GET customers/:id/data-export`, `POST customers/:id/erase` |

- **Contract types:** `Customer` (PII fields marked), `CustomerConsent {channel, state, source, at, by}`, `SegmentRules`, `CampaignAudience {eligible, excluded{noConsent, unsubscribed, unreachable}}`, `CampaignStatus`, `CampaignStats {tracked metrics}`, `LoyaltySettings` (incl. `pointsExpiryDays`), `LoyaltyTransaction` (type enum incl. `reverse`, `expire`).
- **Domain constants:** `CUSTOMER_PII_ROLES`, role map, feature `loyalty`, campaign channels and statuses, loyalty transaction types, consent channels and sources.
- **Validation:** customer, segment rules, campaign compose, loyalty settings, tier, promotion, adjust.
- **Client state:** no shared GET cache; explicit invalidation keys per section (customers list, stats/insights, customer detail, loyalty account, segments, campaigns). Send attempt key held in memory per campaign; no PII persisted.
- **Realtime:** none; uncached polling for campaigns in `sending`.

## 7. States and errors

| Screen | Loading | Empty | Error / forbidden / disabled |
|---|---|---|---|
| Customers list | skeleton rows | "No customers yet" / "No matches" (exact-match hint) | per-section, CRM-FR-02 |
| Customer detail | skeleton | "No orders yet"; loyalty "No points yet" | 404 vs 403 vs disabled vs network |
| Segments | skeleton | "No segments yet" | MANAGER+ only |
| Campaigns | skeleton | "No campaigns yet" | channel unavailable; 0 eligible recipients |
| Loyalty settings | skeleton form | — | feature off; grace read-only; Save disabled after failed load |
| Unsubscribe | spinner | — | invalid/expired token |

Offline: CRM is online-only; writes are disabled while offline (00-foundations §10).

| Code / status | Behaviour |
|---|---|
| `FEATURE_DISABLED` | Loyalty sections show the disabled state; customer list still renders |
| `FEATURE_GRACE_READONLY` | Writes disabled with explanation |
| 403 without code | Treated as "role required" (00-foundations §7) |
| 409 duplicate phone | Field error on phone |
| 400 "has orders" on delete | Offer Set inactive |
| 400 already sending/sent | Refresh campaign status |
| 400 no recipients | Disable Send, show reasons |
| 400 negative balance on adjust | Inline error |
| `RATE_LIMITED` / 429 | Retry time (export, send) |

## 8. Non-functional requirements

- **PII:** CRM-FR-40, CRM-FR-41; exports MANAGER+ only; masked phone/email in previews and audience samples.
- **Security/tenancy:** every call is business-scoped; ids from another tenant render 404, never data.
- **Accessibility:** rule builder and consent controls keyboard-operable; confirm dialogs focus the safe action; status changes announced.
- **Currency/time:** business currency and timezone (insights, spend rules, promotion windows, schedule).
- **Performance:** list page ≤1 s p75 for 25 rows; search debounced 400 ms.
- **Audit:** consent changes and sends are audit-logged server-side (BE-20); the UI shows who recorded consent.

## 9. Edge cases

1. Manager double-clicks Send, then refreshes: one send, status shows sending.
2. Customer unsubscribes while a campaign is sending: no message after the unsubscribe is recorded (server); the funnel counts them excluded.
3. Segment deleted after a campaign was drafted against it: the campaign shows "segment removed" and Send is disabled until a new audience is chosen.
4. Customer has no email address: an email campaign excludes them under "no email address".
5. Search for a partial phone returns nothing: the empty state repeats the exact-match hint.
6. Encryption key misconfigured and the server returns ciphertext: fields show "Unavailable", not the envelope.
7. Adjust that would take the balance below zero: server 400 shown; balance unchanged.
8. Refund on a completed order: history shows a `reverse` row for the pro-rata points.
9. `pointsExpiryDays` changed from 365 to never: points already carrying an `expiresAt` keep it unless the server clears it; help text says expiry settings apply to new earns only (Q7).
10. STAFF opens `/customers/segments` by URL: forbidden state, no API calls made.
11. Delete a customer who has campaign recipients: friendly message, never a 500.
12. Unsubscribe link opened twice: second visit shows "already unsubscribed".

## 10. Changes vs. today

| Today (cite) | Rebuild | Why |
|---|---|---|
| Segments list shadowed, always empty (`CUSTOMERS-SEGMENTS-MF-01`) | Working list (BE-16) | FE-10 |
| Preview shows ciphertext (`…-SEGMENTS-MF-02`) | Decrypted/masked + runtime guard | GAPS-57 |
| Send is a stub, no consent, can double-send (`CUSTOMERS-CAMPAIGNS-MF-01..03`) | Real dispatch, consent-filtered audience, keyed send | FIX-LOG Decision 2026-10-06 (campaigns) |
| No unsubscribe | Anonymous `/unsubscribe/[token]` | BE-20 |
| Scheduling offered, never fires (`…-MF-05`) | Real scheduled send on BullMQ, idempotent per recipient | CAT-11; Q11 |
| Email and SMS channels offered | Email-only campaigns | FIX-LOG 2026-10-06 (SMS deferred) |
| No data-subject export/erase | MANAGER+ export and erase per customer (CRM-FR-42) | Q9 |
| Export always 404s (`CUSTOMERS-MF-01`) | API-base URL, authenticated download | GAPS-52 |
| Errors render as empty lists (`CUSTOMERS-MF-02`) | Distinct states | GAPS-13 |
| Loyalty columns from top-20 leaderboard (`…-MF-04`) | Server per-row data | correctness |
| Loyalty card hidden for STAFF by accident (`CUSTOMERS-CUSTOMERID-MF-03`) | Deliberate gating, masked reads | BE-28 decision |
| Referral minted on every click (`…-MF-05`) | Show existing, generate once | CUS-23 |
| No `pointsExpiryDays` field (`SETTINGS-LOYALTY-SA-01`) | Never or 1–3650 | FIX-LOG Loyalty |
| No consent anywhere (`CUSTOMERS-SA-01`) | Consent panel, capture, history | GAPS-58 |

## 11. Dependencies and open questions

**Backend dependencies**

| ID | Needed for | Status |
|---|---|---|
| BE-16 | Segments list route (CRM-FR-20, -25) | queued |
| BE-19 | Segment preview decrypts (CRM-FR-22) | queued |
| BE-20 | Email-only dispatch (Resend), `Customer` consent per business and channel + history (MANAGER+ writes), audience count, channel availability, atomic keyed send with unique recipients, scheduled send on BullMQ idempotent per recipient, unsubscribe routes, required footer, stuck/failed status (CRM-FR-18..33). SMS dispatch and STOP handling deferred. | queued; decided in launch scope (email-only) |
| **BE-CRM-01** (new) | Per-business `Customer` data-subject export and erase, MANAGER+, audited (CRM-FR-42) | **not queued**; decided in launch scope (Q9) |
| BE-28 | STAFF loyalty reads with masked output (CRM-FR-13, -34) | decided; not queued |
| BE-46 | Bust insights `@HttpCacheTTL` on writes (CRM-FR-10) | not queued |
| not in GAPS §3 | CAT-10 normalised blind index (CRM-FR-04); CAT-39 FK on delete (CRM-FR-08) | **not queued** |
| not in GAPS §3 | Loyalty points/tier on list rows (CRM-FR-11); read existing referral code (CRM-FR-15); expiring-points summary (CRM-FR-17) | **not queued** |

**Open questions:** none; all resolved (see [OPEN-QUESTIONS.md](OPEN-QUESTIONS.md)).
- Resolved: Q6 → custom tiers via `/loyalty/tiers`; the built-in thresholds become the seeded defaults (CRM-FR-35, CRM-FR-38).
- Resolved: Q7 → `pointsExpiryDays` applies to new earns only (CRM-FR-36).
- Resolved: Q8 → SMS opt-out ("STOP") is deferred with SMS; campaigns are email-only at launch (§3, CRM-FR-25, CRM-FR-26).
- Resolved: Q9 → per-business `Customer` export and erase on request is in launch scope (CRM-FR-42, BE-CRM-01).
- Resolved: Q10 → only MANAGER+ record or withdraw consent (§2, CRM-FR-18, CRM-FR-19).
- Resolved: Q11 → scheduled send via the BullMQ queue, idempotent per recipient (CRM-FR-31).
- Also applied: Q4 → consent per business and channel (email only collected at launch); Q68 → the consent record is the source of truth.

## 12. Release criteria

- [ ] E2E: create a segment → it appears in the list → campaign targets it.
- [ ] E2E: campaign to 3 customers (2 consented, 1 not) → 2 recipients; double-click Send + forced retry → 2 recipient rows.
- [ ] E2E: unsubscribe link anonymous → next send excludes that customer.
- [ ] Contract tests: no PII field in list, detail, preview, audience or export fixtures matches the ciphertext envelope.
- [ ] Storage/Cache scan after a CRM session: no customer PII.
- [ ] Role matrix test (MANAGER, STAFF, VIEWER): no visible action 403s.
- [ ] Export downloads in a production build.
- [ ] Loyalty: adjust, refund reversal row and `pointsExpiryDays` round-trip match the server.
- [ ] a11y: axe clean; keyboard-only campaign compose and send.
- [ ] No SMS channel, SMS consent or STOP copy renders anywhere in CRM; a scheduled campaign fires once per recipient.
- [ ] STAFF can't record consent (UI absent, API 403); MANAGER export and erase of one customer works and is audited.
