# Customers, loyalty, coupons and campaigns: design brief

- **Status:** proposal, 2026-10-09. This is the build spec for the PRD 10 web UI and the API work it needs on `feat/customers-api`.
  - Behaviour comes from [PRD 10](../prd/10-customers-loyalty-campaigns.md) (`CRM-FR-*`). Where they disagree, the PRD wins unless a decision in §11 says otherwise.
  - **This brief widens PRD 10 in three places**:
    - **Coupons** are not in PRD 10 at all. They have a nav entry, an ungated API and no web route, so they are brought in here.
    - **Redemption at the POS** is out of scope in PRD 10 §3. The audit shows that today's redeem endpoint burns points without touching any bill (BE-CUS-01), so it is either fixed here or switched off, and this brief fixes it.
    - **Customer merge** is new. Duplicate customers are a direct consequence of the phone-index defects (BE-CUS-12).
  - Places that need a PRD or API change are marked **[PRD]** or **[API]** and are listed in §7 and §11.
- **Builds on:**
  - [00-foundations.md](../prd/00-foundations.md): §4 (capability map), §6.1 (`Section` states), §7 (codes), §8 (money paths and attempt keys), §11 (storage and logout hygiene), §12 (money, time), §13 (design system).
  - [settings-brief.md](settings-brief.md) §4.10. Settings → Loyalty (programme rules) is **built**, and its D8 sends tiers and promotions here.
  - [finance-brief.md](finance-brief.md): `FigureStrip`, `PeriodStepper`, `LedgerTable` and `StatusTimeline` in `packages/ui/src/finance/`, and the refund dialog rules.
  - [inventory-brief.md](inventory-brief.md): §2.4 for the optionality pattern, §12 for sequencing.
  - [pos.md](pos.md): the POS `CustomerSheet`.
- **Evidence:**
  - An audit of `apps/api/src/modules/{customer,customer/segmentation,customer/campaigns,loyalty,coupon,customer-auth,customer-order,order,payment,notification,mail,receipt,mcp,agent,auth}`, `apps/api/src/lib/{crypto,sms,events,queues}`, the Prisma models, and `packages/domain/src/{feature-registry,nav,roles,errors}.ts`, all on `dev` @ `f8575d5`.
  - Three read-only passes: PII boundary, money path (loyalty and coupons), and campaigns/tenancy/roles/web. Findings with `file:line` are in §7. Paths are relative to `apps/api/src/` unless they start with `apps/`, `packages/` or `prisma/`. `prisma/` means `apps/api/prisma/`.
  - What already exists in `apps/web`:
    - Settings → Loyalty, programme rules only (`routes/(protected)/[business]/[slug]/settings/loyalty/+page.svelte`, 227 lines).
    - The POS `CustomerSheet` (find by phone or create; `apps/web/src/lib/pos/CustomerSheet.svelte`).
    - Nothing else. Customers, Loyalty, Coupons, Campaigns and Reviews in the sidebar (`packages/domain/src/nav.ts:194-235`) all fall through to `[...rest]`, "This page doesn't exist yet".
    - `packages/client-core` has no customers module; the only customer client is the POS one (`packages/client-core/src/pos/api.ts:373-416`).
  - Refero screens and published guidance (DPDP Act 2023 and Rules 2025, TRAI TCCCPR, Petpooja and Reelo loyalty conventions) are in §1.
- **Rules that don't bend:**
  - **Colour:** per-business accent (`primary`) and semantic tokens only. Consent and campaign states use `success` / `warning` / `destructive` / `muted` **with the word beside the colour** (Subscribed, Withdrawn, Unsubscribed, No consent).
  - **Icons:** Solar icons via `<Icon>`, never Lucide. The nav still names Lucide icons (`Contact`, `Award`, `TicketPercent`, `Megaphone`, `nav.ts:199-224`); they map through the Solar registry (`packages/ui/src/icons/registry.ts`) and any that are missing get added there.
  - **Cards:** only for discrete objects. Lists are tables with hairlines, summaries are inline figure strips (Finance's `FigureStrip`), and detail is a 480 px right sheet with divided sections. The only boxed things are dialogs, sheets, the coupon summary rail and the campaign preview.
  - **PII:**
    - PII never goes into a URL, localStorage, sessionStorage, IndexedDB, Cache Storage or analytics (CRM-FR-41). Search terms that look like a phone or email stay out of the address bar (CRM-FR-05).
    - A value that matches the ciphertext envelope (`iv:tag:ct`, base64) renders "Unavailable" (CRM-FR-40).
  - **Figures:** every figure (spend, visits, points, coupon uses, audience counts) is a **server** figure. No `reduce` over money or points in `apps/web`.
  - **Formatting:**
    - Money goes through `formatMoney` and points through `formatPoints` (integer, `en-IN` grouping, "1,250 pts").
    - Use tabular numerals and right-align amounts.
    - Negatives use a true minus (`−200 pts`) and are never shown in red alone.
  - **Time:** every "today", campaign schedule, coupon window, promotion window and expiry date is a business-timezone value (`Restaurant.timezone`, default Asia/Kolkata).
  - **Charts:** use `@ocopus/ui/charts` (evilcharts-sv `BarChart`, `BarList`; `packages/ui/src/charts/index.ts:7-8`). **No pies or donuts**, and no gauge "loyalty health" dials.
  - **Svelte Query:**
    - Never write `const loading = $derived(listQ.isPending || statsQ.isPending)`. `||` short-circuits: while `listQ` is pending, `statsQ.isPending` is never read, so the derived never subscribes to it and won't re-run when only stats changes.
    - Read each query in its own `Section` (preferred; it is the settled-load rule anyway), or read both into locals first (`const a = listQ.isPending; const b = statsQ.isPending; return a || b;`).
  - **Display and access:** light and dark on every screen; WCAG 2.2 AA; targets ≥ 44 px (≥ 48 px in the POS customer and redeem sheets).

Customers should feel like a well-kept guest book: who they are, what they've had, what they're owed in points, and whether they said yes to hearing from you. Everything the business can send them is gated on that last answer.

---

## 1. Research

Refero screens were opened and studied (images, not just listings) on 2026-10-09, alongside published guidance.

| Source | Took | Left |
|---|---|---|
| Shopify customer profile (`44011ede-046f-4296-9380-60bc8f14ec0f`) | Header strip of four figures (Amount spent · Orders · Customer since · RFM group); **More actions → Merge customer · Request customer data · Erase personal data · Delete customer** as one menu; a right column of label/value blocks: Contact, Default address, **Marketing: "Email subscribed" / "SMS not subscribed" with a dot + word**, Tax details, Notes; the timeline as the main column | The comment composer on the timeline; store credit |
| Mangomint client details (`34439be7-792f-4d9f-baaf-e023db5c4408`) | The **list stays visible** while a side sheet shows the client; a left identity column (name, phone, email, notes) and tabs on the right (Timeline · Wallet · Packages · Memberships), which become our Overview · Orders · Loyalty · Consent | Avatar photo, gift cards, card on file |
| Cycle customers (`aee0343b-…`, `b9c10ddf-…`) and Acuity clients (`6c3e5b23-…`) | Plain table, search right-aligned beside the primary Add; no metric cards above the list | People/Companies tabs; bulk checkboxes on PII rows |
| RevenueCat customers (`493c43ee-…`) | Search **by exact identifier** (ID, email, order ID), stated in the placeholder, which matches our blind-index semantics | Four KPI cards (ours are an inline strip) |
| Shopify create discount (`7f52420d-2f97-463b-a739-03984b920c20`, flow 5409) | Code with **Generate random code**; Discount value (percentage/fixed + amount); minimum purchase as radio rows; a **summary rail** on the right that restates the rules in words ("10 % off · No minimum · All customers · No usage limits · Can't combine with other discounts · Active from today until 30 Apr"); one Save | Collections picker (we apply to the order), sales channels |
| Lemon Squeezy discounts (`b2cc97fb-…`) | Redemptions as a number beside each code; the list with a status word | Charts of redemptions over time on the list page |
| Mailchimp segment builder (`56032e9d-6ecf-4e05-a6be-79ecfdc5fb5a`) | One block per rule field with its own typed control; **+ Add another filter**; audience count in the header | Radio "is blank / is not blank" operators (our rules are AND-only, CRM-FR-21) |
| Mailchimp recipients (`b5cd908a-…`) and Lemon Squeezy broadcast confirm (`dafd5613-…`) | Settings → Content → Review & send as three steps; the confirm step restates the audience count | The step header in three colours |
| Mangomint campaign Review & send (`42aceaa3-e818-470c-8aaf-ebe4d7cc9290`) | **Immediately / Later** as radio rows; "This campaign requires N credits; your balance after sending will be …", which becomes our cost-cap line ("Sends 412 emails · 1,588 left today") | The lilac info panel |
| DocuSign "Duplicate recipients found" (`30fa2f2d-…`) and Calendly import duplicates (`ea264e50-…`) | Merge as an explicit, confirmed choice with the consequence stated; three options as radio cards with a recommendation | Auto-merge on import |
| ManyChat contact (`00615f17-…`) | "Opted-in source" shown on the contact; download / merge / delete in one menu | Automations |
| Petpooja loyalty ([petpooja.com](https://www.petpooja.com/poss/restaurant-loyalty-program), [blog](https://blog.petpooja.com/industry-business-guides/restaurant-loyalty-program-guide-indian-owners/)) | Phone captured at billing; points per ₹; minimum bill; expiry 30/60/90/custom days; **minimum points before redemption**; redemption at the till with **customer OTP** so staff can't spend points without consent | Wallet top-ups (stored value is a regulated instrument; Later) |
| Reelo ([product update](https://reelo.io/blog/product-update-new-features-to-boost-your-customer-engagement), [points vs cashback](https://reelo.io/blog/points-vs-cashback-vs-tiered-loyalty-which-reward-works-best)) | **Cap redemption at a % of the bill** (e.g. 10 % of ₹300 → ₹30); **once-a-day redemption** limit; expiry reminders; a healthy redemption rate is 20–30 %, under 10 % means guests aren't engaging | WhatsApp drips (SMS/WhatsApp deferred) |
| DPDP Act 2023 §5–6 and Rules 2025 r.3 ([dpdpa.com r.3](https://www.dpdpa.com/dpdparules/rule3.html), [SCC Online](https://www.scconline.com/blog/post/2026/04/10/consent-governance-dpdp-act-most-misread-obligation/), [protectcomply](https://protectcomply.com/blog/dpdp-consent-whatsapp-sms-email-marketing/)) | Consent must be free, specific, informed, unambiguous, by **clear affirmative action** (no pre-ticked boxes, no bundling); a notice that stands alone with an itemised purpose; **withdrawal as easy as giving** it; the fiduciary carries the **burden of proving consent** (§6(10)), so keep who/what text/when/how; withdrawal is not retroactive; pre-Act data needs a notice but that notice **does not create consent** | Consent Manager integration (Later) |
| TRAI TCCCPR ([Telerivet](https://www.telerivet.com/blog/india-sms-compliance-trai-dlt-registration-and-tcccpr-guide), [Message Central](https://www.messagecentral.com/sms-guideline/india)) | Promotional SMS only between **10:00 and 21:00 IST** (sources disagree on 09:00 vs 10:00, so 10:00 is the safe edge); DLT entity/header/template registration; scrubbing against DND | SMS itself (deferred, FIX-LOG 2026-10-06) |

### 1.1 What we draw from it
1. **One profile, four questions.** Who (contact, tax id), what they've had (orders, spend, visits), what they're owed (points, tier, expiring), and what they've agreed to (consent per channel). The profile sheet has exactly those four sections.
2. **Search is exact for contact details.** "Name, or full phone or email" in the placeholder. The server normalises the phone the same way it indexes it.
3. **Marketing state reads like Shopify:** dot, word, source, date ("Subscribed · staff, 3 Oct, by Asha"), on the profile and in the campaign audience breakdown.
4. **Rules in words beside the form.** Coupons and loyalty both get a live summary rail that restates what the server will do, in the business currency and timezone.
5. **Redemption is part of the bill,** capped, confirmed by the customer (OTP later; for now a confirm on the customer-facing step), and given back if the bill is cancelled.
6. **Campaigns say who won't get it and why** before Send: no consent, unsubscribed, no email, sent recently (frequency cap), and the cost line.

### 1.2 What we're avoiding
- Metric cards above every list; donut "customer mix" charts; RFM bubble charts.
- Pre-ticked consent, "implied" consent for imported or legacy customers, opt-out buried in a menu.
- A loyalty balance that changes because a cron ran, with no ledger row to explain it.
- Showing ciphertext, partial phones as search hints, or PII in URLs.

---

## 2. Scope

### 2.1 Information architecture
The existing **Customers** group (`packages/domain/src/nav.ts:59`) keeps its entries. Each is shown only when the caller's capability and the business feature allow it.

| Nav entry | Route | Sub-routes / sheets | Feature (capability) | Phase |
|---|---|---|---|---|
| Customers | `/customers` | `?status&tag&page` (no search term in the URL), sheet `?customer=:id` with sections Overview · Orders · Loyalty · Consent, merge dialog, new customer dialog `?new=1` | `customers` (core, always on) | A |
| Loyalty | `/loyalty` | `/loyalty` overview (figures, top members by **lifetime points**, no PII beyond name), `/loyalty/tiers`, `/loyalty/promotions`; programme rules stay at **Settings → Loyalty** (built) | `loyalty` | B |
| Coupons | `/coupons` | `/coupons/new`, `/coupons/:id` (edit, redemptions) | **`coupons` (new)** | B |
| Campaigns | `/campaigns` | `/campaigns/new` (composer), `/campaigns/:id` (status, stats, recipients summary), `/campaigns/segments`, segment sheet `?segment=:id` | **`campaigns` (new)** | C |
| — (public) | `/unsubscribe/[token]` | anonymous, on the foundations allowlist | — | C |

- **[PRD] Route change (D2):** PRD 10 puts segments and campaigns under `/customers/segments` and `/customers/campaigns`. The nav already has a top-level Campaigns entry, so they live at `/campaigns` and `/campaigns/segments`, and the PRD paths 308 there.
- **[API] Loyalty route mismatch:** `nav.ts:203-211` gives path `/loyalty` but route `loyalty/settings`, while the registry route is `/settings/loyalty` (`feature-registry.ts:165`). Fix `loyalty.routes` to `['/loyalty', '/settings/loyalty']` and set the nav route to `biz('loyalty')`.
- `feature-registry.ts` gains `coupons` and `campaigns` (FREE, available for every type, in no type's `defaultExtras`), plus `routes` for each. `nav.ts:212-227` gains `feature: 'coupons'` / `'campaigns'`.
- Multi-business labels come from `getResourceLabel` and the registry labels (`customers` → Members for a gym, Patients for a clinic, `feature-registry.ts:47`). Copy never says "diner" or "guest".

### 2.2 In
- **A, customers core:**
  - The list (server search, filters, paging, figure strip) and the profile sheet (overview, orders, loyalty read, consent).
  - Create and edit with phone validation and E.164.
  - **Dedupe and merge.**
  - **Consent per channel with history** (email is collected at launch).
  - **Data-subject export and erase per customer** (CRM-FR-42).
  - Export (MANAGER+, audited).
  - Every PII fix in §7 marked A.
- **B, loyalty and coupons:**
  - Earn, redeem and reversal made transactional and idempotent.
  - Redemption on the POS bill.
  - One tier model with tiers and promotions UI.
  - Coupons as a gated feature: list, builder, redemptions, POS apply, release on cancel/refund.
- **C, campaigns and segments:**
  - Segments: list fix, typed rules, preview masked.
  - Campaigns: email dispatch via Resend; audience with exclusions by reason; atomic keyed send with unique recipients; scheduling on BullMQ in the business timezone; send window, frequency cap and daily cost cap; unsubscribe page and RFC 8058 one-click; required footer.

### 2.3 Out, and why
| Out | Why |
|---|---|
| SMS and WhatsApp campaigns, SMS consent, STOP handling | Deferred with SMS (FIX-LOG 2026-10-06; PRD 10 §3). The channel model stays generic (`channel` column, `email` only accepted). |
| Customer-side loyalty view, consent capture at checkout | PRD 06 (ONL-FR-57, ONL-FR-30). The API in A stores consent sourced `online_checkout` so PRD 06 can call it. |
| Redemption on QR and online | Needs a verified identity (OTP, BE-23) or the points of whoever's phone was typed can be spent (BE-CUS-24). Later (D5). |
| Wallet / stored value, gift cards | A regulated prepaid instrument in India. Later. |
| Birthday and anniversary campaigns | No birthday field (`prisma/schema.prisma:573-608`); automated journeys are out. Later. |
| Segment edit, campaign draft edit, `autoRefresh` | PRD 10 §3 / GAPS §5 P2. |
| Per-tenant blind-index keys | Needs a reindex migration (BE-CUS-49). Later. |
| Encrypting order `customerInfo` copies | A cross-domain change to orders, receipts and sockets; this brief does the redaction-on-erase and socket stripping in A (BE-CUS-29) and leaves encryption at rest to a follow-up. |

### 2.4 Optional at every level (user requirement; matches inventory-brief §2.4)
`customers` stays a core feature: every order can carry a customer. **Loyalty, coupons and campaigns are each opt-in.** A business that never turns them on sees no change in POS, QR, online, orders or receipts. A business that turns one off keeps all its data; nothing is deleted.

| Feature | Control | Default | When off |
|---|---|---|---|
| `loyalty` (exists, `feature-registry.ts:161`; gates `loyalty.controller.ts:33`) | Settings → Features, plus the programme `enabled` switch in Settings → Loyalty | Off for every type (it is in no `defaultExtras` today) | No Loyalty nav or routes; the profile has no Loyalty section; the POS shows no points line and no Redeem; **no earn, no expiry, no tier evaluation** for that business (today's earn path checks `settings.enabled`, and BE-CUS-04 also makes it check the feature); MCP loyalty tools refuse with `FEATURE_DISABLED`. Balances, tiers and history are kept; turning it back on resumes from the stored balances, with no backfill for orders completed while off. **Reversals of earns made while it was on still post**, so a refund later doesn't leave points standing. |
| `coupons` (**new**) | Settings → Features | **Off, except businesses with ≥ 1 coupon row at migration time are switched on** (D12) so nothing changes for them | No Coupons nav or routes; POS has no "Apply coupon"; QR/online checkout hides the code field and the server refuses codes (`FEATURE_DISABLED`). Redemptions on existing orders are kept and **still release** on cancel/refund. Coupons are kept (inactive in effect, not edited). |
| `campaigns` (**new**) | Settings → Features | Off | No Campaigns nav or routes; scheduled campaigns are **paused** (`status: paused`, not deleted) and resume only when turned back on and confirmed; unsubscribe links keep working (an unsubscribe must always be honoured). Consent capture on the profile stays: consent belongs to the customer, not the campaign feature. |
| Redemption at the till | Settings → Loyalty → "Let customers pay with points" | On when loyalty is on | Earn and tiers only; Redeem not offered. |
| Redemption caps | Settings → Loyalty: max % of bill (default 50 %), once per day (default off), minimum points (exists) | as stated | — |
| Tier multipliers | Per tier (1.00 = none) | 1.00 | Earn at base rate. |
| Campaign send window | Settings → Campaigns: window (default 10:00–21:00 business time), frequency cap (default 2 per 7 days per customer), daily cap (default 2,000 emails) | as stated | Can be tightened but not removed (the send window can be widened to 08:00–22:00 for email only, D14). |

Every toggle is audited (`auditLog` row with the feature, the old and new value, and who), as in inventory-brief §2.4.

---

## 3. Role × capability (VIEWER removed)

✓ allowed, — refused (403 `ROLE_REQUIRED`). **Bold** marks a change from the code today; the cited BE-CUS row fixes it. SA and FO follow OWN everywhere. "M+" means SA/FO/OWN/MGR.

| Capability | Endpoint | OWN | MGR | STAFF | ACCT | Feature |
|---|---|---|---|---|---|---|
| List / search customers | `GET …/customers` (`customer/customer.controller.ts:85`, class floor `CUSTOMER_PII_ROLES` `:43-49, 68`) | ✓ | ✓ | ✓ (**masked phone/email in rows, 25/page, search-first**, D8, BE-CUS-23) | — | — |
| Customer figures | `GET …/customers/stats` (`:113-114`) | ✓ | ✓ | ✓ | ✓ (no PII) | — |
| Profile (decrypted) | `GET …/customers/:id` (`:189`) | ✓ | ✓ | ✓ (**opening a profile is audited**, D8) | — | — |
| Create / edit | `POST`, `PATCH …/customers` (`:72`, `:205`) | ✓ | ✓ | ✓ | — | — |
| Delete (no orders), erase, data export | `DELETE …/:id` (`:226-233`); **`POST …/:id/erase`, `GET …/:id/data-export` (new)** | ✓ | ✓ | — | — | — |
| Merge | **`POST …/customers/merge` (new)** | ✓ | ✓ | — | — | — |
| Export CSV | `GET …/customers/export` (`:136-179`) | ✓ | ✓ | — | — | — |
| Record / withdraw consent | **`POST …/customers/:id/consents` (new)** | ✓ | ✓ | — (**read-only state**, CRM-FR-18) | — | — |
| Insights | `GET …/customers/insights` (`:125-126`) | ✓ | ✓ | ✓ (**top list without phone**) | — | — |
| Loyalty account, history, tier | `GET …/loyalty/customers/:id*` (`loyalty/loyalty.controller.ts:71, 83, 190`, **no roles today**) | ✓ | ✓ | ✓ | **— (today ✓)** | `loyalty` |
| Redeem on a bill | **order create / `PATCH …/orders/:id/loyalty-redemption` (new)**; the standalone `POST …/redeem` (`:106-113`) is **removed** | ✓ | ✓ | ✓ | — | `loyalty` |
| Adjust points | `POST …/adjust` (`:122`) | ✓ | ✓ | — | — | `loyalty` |
| Tiers, promotions write; referrals | `:166`, `:244`, `:204`, `:222` | ✓ | ✓ | — | — | `loyalty` |
| Tiers, promotions read | `:184`, `:262` | ✓ | ✓ | ✓ | ✓ | `loyalty` |
| Leaderboard / overview | `GET …/loyalty/leaderboard` (`:145`) | ✓ | ✓ | — | — | `loyalty` |
| Coupons list / write | `coupon/coupon.controller.ts:17-54` (M+) | ✓ | ✓ | read (**code picker on POS**) | — | **`coupons`** |
| Apply a coupon on POS | **order create / apply (new)** | ✓ | ✓ | ✓ | — | **`coupons`** |
| Segments, campaigns | `segment.controller.ts:22-92`, `campaign.controller.ts:23-92` (M+) | ✓ | ✓ | — | — | **`campaigns`** |
| Notification history | `notification.controller.ts:62-68` (M+) | ✓ | ✓ | — | — | — |

- **REST and MCP disagree (BE-CUS-16).** MCP customer tools gate on `operations:read` (`mcp/tools/customer.tools.ts:54`), which ACCOUNTANT holds (`packages/domain/src/roles.ts:352-356`), so an accountant's agent reads decrypted phones that REST refuses them. STAFF holds `operations:create/update` (`roles.ts:326-331`), so a STAFF agent can create campaigns and segments that REST reserves for M+. Fix: new generic permissions `customers:read`, `customers:write`, `customers:export`, `customers:consent`, `loyalty:redeem`, `loyalty:manage`, `coupons:manage`, `campaigns:manage`, with `CUSTOMER_PII_ROLES` moved from the controller-local constant into `packages/domain/src/roles.ts` and used by both REST and MCP.
- **Conflict note:** Finance BE-FIN-17 and Inventory (BE-INV `inventory:read`) also edit the ACCOUNTANT array (`roles.ts:352-365`); merge all three edits.

---

## 4. Workspace frame

- **1280 × 800:** app rail + page plane (`max-w-6xl`). The header has the title, one lead line, the primary action on the right (New customer / New coupon / New campaign) and More (Export, M+). The figure strip sits under the header. The customer sheet is 480 px on the right, and the list stays visible and keyboard-navigable behind it (Mangomint).
- **1024 / 768:** the strip wraps and tables drop low-value columns (listed per screen). The sheet is 420 px at 1024 and full height at 768.
- **375 × 812:** title and primary action on one line, then search. Rows become two-line (name + masked phone left, last visit + spend right). The sheet is a full-screen page with a back button.
- **POS (768–1280, touch):** the customer sheet in the register (exists) gains a points line and **Redeem**, and the bill panel gains a Coupon row. 48 px targets.

---

## 5. Screens

States key (00 §6.1, per `Section`):
- **L**: skeleton mirroring the layout
- **E**: error + Retry
- **F**: forbidden
- **X**: feature disabled
- **G**: grace read-only
- **0**: empty after a successful load
- **D**: data

### 5.1 Customers list (`/customers`) (A)
**Who:** M+ and STAFF; ACCOUNTANT gets F with "Customer details are limited to managers and staff".

- **Figure strip** (`GET …/customers/stats`, server):
  - **Customers 2,418** (lead)
  - New this month 86 (business-tz month, BE-CUS-41)
  - Returning in 90 days 38 %
  - Email subscribers 612 (consent `granted`)
  - Loyalty members 1,104 (only when `loyalty` is on)
- **Search:** one box, placeholder "Name, or full phone number or email". Debounced 400 ms. The phone is normalised client-side with the same rules as `normalizePhone` (`lib/common/utils/phone.util.ts:37-59`) and sent in the request body/headers of a `POST …/customers/search` (**new**, D9) so it never lands in a URL or a log line. Empty result with a partial phone: "No match. Phone and email need the full number or address."
- **Filters (URL):** Status (Active · Inactive · Erased hidden by default), Tag, Consent (Subscribed · No consent · Unsubscribed, M+ only), Tier (when loyalty is on). Changing any filter resets to page 1.
- **Table:**
  - Columns:
    - **Name** (tags muted under it)
    - **Phone** (masked `•••• 43210` for STAFF, full for M+)
    - **Last visit** (business-tz date)
    - **Visits**
    - **Spend**, net of refunds (server, BE-CUS-41)
    - **Points** (loyalty on)
    - **Tier**
    - **Email**: a dot + word (Subscribed / —)
  - Column drops: 1024 drops Tags and Visits; 768 drops Tier and Email.
- **Row → sheet** `?customer=:id`. Keyboard: ↑/↓ moves the selection, Enter opens it, Esc closes.
- **Duplicate hint:** when the server reports `possibleDuplicates > 0` (same `emailIndex`, or same name + phone last 4, BE-CUS-17), a quiet line above the table says "12 possible duplicates · Review", which opens the merge queue dialog (M+).
- **0:** "No customers yet. They're added when you attach a phone number to an order, or here." + New customer.
- **New / edit dialog:**
  - Fields: Name (required), Phone (required, Indian mobile → E.164, `CUSTOMER_PHONE_INVALID`), Email, Address (line, city, 6-digit pincode), GSTIN (only when tax is on; 15-char validation), Tags, Notes (≤ 2000, "Don't record health or payment details here"), Status on edit.
  - **M+ only:** one **unticked** checkbox "The customer agreed to receive marketing emails from {business}" with the notice link (CRM-FR-19).
  - 409 `CUSTOMER_PHONE_EXISTS` → the field error links "Open existing customer".

### 5.2 Customer profile sheet (`?customer=:id`) (A; Loyalty section B)
**Header:** the name at 20 px, "Customer since Mar 2025", status word, and More (M+): **Merge with another customer… · Export this customer's data · Erase this customer · Delete** (Delete only when there are no orders; otherwise the menu says "Has orders: erase instead").

Sections (divided, not boxed):
1. **Overview**
   - A label/value strip: Spend (net) · Orders · Avg order · Last visit · First visit.
   - Contact rows (phone, email, address, GSTIN), with copy buttons and no reveal-on-hover tricks.
   - Tags and notes, with an Edit link.
2. **Orders**
   - The latest 10, from `GET …/customers/:id/orders`. Columns: number, date (business tz), type, status word, refund-aware payment status, total. Each row links to `/orders/:id`.
   - "View all" goes to `/orders?customer=:id` (the id only, never the phone).
3. **Loyalty** (feature on)
   - Points at 28 px, tier, and "320 pts to Gold".
   - **"450 pts expire on 12 Nov"**, from the server summary (BE-CUS-38).
   - History via `LedgerTable` (Time · What · Points ± · Balance), with every type: Earn · Order 1042 / Redeemed · Order 1050 / Reversed · refund on Order 1042 / Expired / Adjusted by Asha "Goodwill" / Merged from duplicate.
   - Adjust (M+) and Referral code (show the existing code; Generate only when none exists).
4. **Consent**
   - One row per channel shown at launch: **Email · Subscribed · since 3 Oct 2026 · recorded by Asha (staff, in person)**.
   - History through `StatusTimeline` (granted / withdrawn / unsubscribed via link / re-granted), each with source, actor and the notice version.
   - M+: **Record consent** (attestation dialog: notice text shown in full, "The customer agreed …" checkbox, source = in person / phone call / written form) and **Withdraw** (one click + confirm: "They won't get marketing emails from now on.").
   - Unsubscribed can only be re-granted with a new attestation, and the dialog says so.
   - STAFF: read-only rows and no controls.

**Merge dialog (M+).**
- Step 1: pick the other customer (server search, exact phone/email or name).
- Step 2: a side-by-side comparison of the two records:
  - Contact fields: radio per field for which value to keep, defaulting to the survivor's non-empty value.
  - Orders: "18 + 3 → 21".
  - Points: "1,250 + 300 → 1,550".
  - Tier: the higher one.
  - Consent: **the most restrictive state wins per channel**, shown as "Email: Unsubscribed (from the duplicate)".
  - Tags: union.
  - Notes: concatenated.
- Step 3: confirm, which states "This can't be undone. The duplicate's phone and email will no longer find a customer." Primary button: **Merge into {survivor}**.
- Refusals:
  - erased or already-merged record: 409 `CUSTOMER_MERGE_INVALID`;
  - a referral between the two: 409 `CUSTOMER_MERGE_REFERRAL_CONFLICT`;
  - an open order on the duplicate: 409 `CUSTOMER_HAS_OPEN_ORDERS`.

**Erase dialog (M+).**
- States what is removed (name, phone, email, address, GSTIN, notes, tags, consent, loyalty balance) and what is kept (orders and invoices with "Erased customer", for GST record retention).
- Requires typing the customer's name.
- Result: the row stays as "Erased customer · 9 Oct 2026" and is filtered out by default. A search by the old phone finds nothing.

**Export this customer's data (M+).** An authenticated blob download (never cached) of JSON: profile (decrypted), consent history, loyalty account and ledger, and order references. The export is audited.

### 5.3 POS: customer, points and coupon on the bill (B)
- **Customer sheet** (exists): after attaching a customer, the bill panel shows "Asha R · 1,250 pts · Gold".
- **Redeem points** (STAFF+):
  - A stepper preset to the max allowed: min(balance, cap % of the payable subtotal after discount, `maximumRedemption`). It shows "500 pts = ₹50.00".
  - Confirm sets `loyaltyRedemption.points` on the order. The server prices it, decrements in the order transaction, and adds a `Points` line to the bill.
  - Removing it before payment gives the points back immediately (`sale_reversal`-style ledger row `redeem_release`).
  - Errors (inline): `LOYALTY_INSUFFICIENT_POINTS`, `LOYALTY_BELOW_MINIMUM_REDEMPTION`, `LOYALTY_REDEMPTION_CAP` ("Up to ₹150.00 (50 % of the bill)"), `LOYALTY_ONCE_PER_DAY`.
- **Coupon** (feature on): an "Apply coupon" row opens a code field with picker suggestions (active coupons; M+ and STAFF read). The server validates and prices the coupon through `recordRedemption(tx)`, and the bill shows "WELCOME10 · −₹45.00".
  - A manual discount while a coupon is applied is refused: `COUPON_DISCOUNT_LOCKED`, "Remove the coupon first".
- The receipt shows Points redeemed and the coupon on separate lines.

### 5.4 Loyalty (`/loyalty`, `/loyalty/tiers`, `/loyalty/promotions`) (B)
**Who:** M+ write. STAFF reads tiers and promotions. ACCOUNTANT reads figures only.

- **Overview:**
  - Figure strip: **Points outstanding 1,84,300 (₹18,430.00 liability)** (lead; liability at the current redemption rate, server) · Earned this month · Redeemed this month · Redemption rate 24 % (with Reelo's "healthy 20–30 %" as help text) · Expiring in 30 days.
  - `PeriodStepper` (month default).
  - `BarChart` of earned vs redeemed per week.
  - Members by tier as a `BarList`.
  - **Top members** by lifetime points: name, tier and points only, no phone (BE-CUS-39).
- **Tiers:**
  - One editable table: Name · From (lifetime points) · Multiplier (×1.00–×10.00) · Perks (text) · Members (server count).
  - New programmes are seeded with Silver 0 / Gold 2,000 / Platinum 5,000 (Q6, CRM-FR-38).
  - `minPoints` must be strictly increasing; otherwise 422 `LOYALTY_TIER_ORDER`.
  - Help text: "Tiers go up with lifetime points and never go down." (D7)
- **Promotions:**
  - Columns: Name · Type (Bonus points / Multiplier) · Window (business tz) · Status (Scheduled / Active / Ended / Inactive, computed server-side in the business tz) · Points awarded so far.
  - The create dialog has a live summary line: "Orders over ₹500.00 between 1 and 7 Nov earn ×2 points."
  - `free_item` stays hidden.
- Programme rules remain in **Settings → Loyalty** (built). That page gains the redemption caps (§2.4) and a link back to `/loyalty`.

### 5.5 Coupons (`/coupons`, `/coupons/new`, `/coupons/:id`) (B)
- **List:**
  - Status tabs with counts: All · Active · Scheduled · Expired · Archived.
  - Table: Code (mono) · Rule in words ("10 % off, up to ₹100") · Min order · Uses ("38 / 100", server) · Per customer · Window (business tz) · Status word.
  - Primary: **New coupon**.
- **Builder** (Shopify layout, our tokens):
  - Left column:
    - Code (uppercase, `[A-Z0-9_-]`, **Generate**).
    - Type (Percentage · Fixed amount · Free delivery, the last only when delivery is enabled).
    - Value, plus a cap for percentage (MoneyInput).
    - Minimum order (radio: None / Amount).
    - Limits: total uses; per customer, which needs a known customer (D10); first order only.
    - Active dates: start, optional end, business-tz dates, "ends at 23:59 on the end date".
    - Channels: POS · QR · Online (default all).
  - Right **summary rail**: the rules restated in words, plus "Can't be combined with other discounts or points? ✓ Points can be redeemed on top" (D6).
  - Save writes the coupon; 409 `COUPON_CODE_EXISTS`.
- **Detail:**
  - The same form, plus a **Redemptions** `LedgerTable`: Time · Order (link) · Customer (name, or "Guest") · Discount · Released (when the order was cancelled or refunded).
  - A coupon with uses can't be deleted. **Archive** instead: 409 `COUPON_IN_USE` explains it (BE-CUS-31).

### 5.6 Segments (`/campaigns/segments`) (C)
- **List:** Name · Rules in words ("5+ orders · spent ₹2,000+ · visited in the last 30 days · tag VIP") · Customers · Email reachable (consented with an email) · Last refreshed · Refresh. Server counts.
- **Builder (sheet):**
  - One block per field (Mailchimp style) with typed controls: `minOrders` int ≥ 0, `minSpend` money ≥ 0 (net of refunds), `lastVisitDays` 1–3650, `tags`, `status`, tier (loyalty on).
  - **+ Add rule** lists only unused fields. The copy says "Customers must match every rule."
  - The live count is debounced, from `POST …/segments/preview`. The preview shows up to 20 customers as name + masked email, never ciphertext.
- Delete warns: "2 draft campaigns use this segment and will need a new audience."

### 5.7 Campaigns (`/campaigns`, `/campaigns/new`, `/campaigns/:id`) (C)
- **List:** Name · Audience · Status word (Draft · Scheduled 12 Nov 18:00 · Sending 140 / 412 · Sent · Partially failed · Failed · Paused) · Sent · Failed · Opened (only when tracked, CRM-FR-30) · Date.
- **Composer** (three steps: Audience → Message → Review & send):
  1. **Audience:**
     - All active customers, or a segment.
     - The server's breakdown:
       - **Will receive 412**;
       - excluded: no email consent 1,860 · unsubscribed 31 · no email address 98 · contacted twice in 7 days 17.
     - With 0 recipients, Next is disabled and the reason is given.
  2. **Message:**
     - Subject (required, ≤ 150) and body (plain text with light markdown: paragraphs, bold, links; ≤ 10,000).
     - A preview of the email with the **fixed footer** the server appends: business name and address, "You're getting this because you agreed to hear from {business}", **Unsubscribe**. Staff can't remove it.
     - "Send a test to me" (M+, to the signed-in user's own email only).
  3. **Review & send:**
     - **Send now / Schedule**. The schedule input is a date and time in the business timezone, inside the send window (10:00–21:00 default; outside it is disabled with "Emails go out between 10:00 and 21:00").
     - Cost line: "Sends 412 emails · 1,588 left of today's 2,000".
     - Confirm dialog: channel · count · time.
     - Send mints one attempt key, reused on retry. 409 `CAMPAIGN_ALREADY_SENDING` refreshes the status with no error toast.
- **Detail:**
  - Status via `StatusTimeline` (created → scheduled → sending → sent).
  - Figures: Sent · Failed (with reasons: bounced, provider error) · Excluded at send time (consent changed since scheduling) · Opened (only if tracked).
  - While `sending`, the status polls uncached every 5 s and stops at a terminal state.
  - Recipients appear as counts by status only, no per-person list (no PII, D15).

### 5.8 Unsubscribe (`/unsubscribe/[token]`, public) (C)
- Business name and logo, "You're unsubscribing **a•••@gmail.com** from marketing emails from {business}." One **Unsubscribe** button.
- Success: "You're unsubscribed. You'll still get receipts and order updates." The action is idempotent: a second visit says "You're already unsubscribed."
- Invalid or tampered token: "This link isn't valid." No session, no other PII.
- The server also honours `List-Unsubscribe-Post` (RFC 8058 one-click) on the same token.

---

## 6. Data model (proposal)

Every new table carries `restaurant_id`, and every query filters on it. Points are `Int`; money is `Decimal(12,2)`. Arithmetic uses `Prisma.Decimal` (no `Number()` and no `Math.round(x*100)/100` on money).

### 6.1 `customers` (alter)
| Change | Notes |
|---|---|
| Drop `@@unique([restaurantId, phone])` (`prisma/schema.prisma:602`) | `phone` is AES-GCM ciphertext with a random IV (`lib/crypto/field-encryption.ts:67`), so this constraint never matches two encryptions of the same number and gives a false sense of dedupe. Uniqueness lives on `phone_index` (`:603`). Keep the plaintext-mode lookup on `phone_index` too (it is set in both modes once the keys are mandatory, BE-CUS-14). |
| `phone_index` → `NOT NULL` after backfill | The backfill script re-normalises legacy rows to E.164, re-encrypts and indexes them, and reports rows whose phone won't parse (left as-is, flagged `needs_review`). |
| `merged_into_id uuid null` | FK to `customers(id)`. Set on the duplicate. A merged row is never listed or found, and reads by id redirect to the survivor (301-style `{mergedInto}` in a 410 body, `CUSTOMER_MERGED`). |
| `erased_at timestamptz null`, `erased_by text null` | Set by erase. PII columns are nulled or replaced by a per-row placeholder (`REDACTED-<hash(id)>` for `phone`, which stays NOT NULL). |
| `status` | Gains `erased` and `merged` as values (CHECK). |
| `phone_last4 text null` | Plaintext last 4 digits for masked display and the duplicate hint. Low-risk (not identifying alone) and avoids decrypting every row for a masked list. |
| `UNIQUE (restaurant_id, id)` | Target for composite FKs from the consent and recipient tables. |

### 6.2 `customer_consents` (new; current state, one row per customer × channel × purpose)
`id`, `restaurant_id`, `customer_id` (composite FK → `customers(restaurant_id,id)` ON DELETE CASCADE), `channel` (`email` · `sms` · `whatsapp`; only `email` accepted by the API at launch), `purpose` (`marketing`), `state` (`granted` · `withdrawn` · `unsubscribed`), `source` (`staff_in_person` · `staff_phone` · `staff_written` · `online_checkout` · `qr` · `unsubscribe_link` · `import` · `merge`), `notice_version text not null`, `updated_at`, `updated_by text null` (user id; null for public sources). `UNIQUE (restaurant_id, customer_id, channel, purpose)`. "No row" means no consent. Index `(restaurant_id, channel, purpose, state)` serves audience counts.

### 6.3 `customer_consent_events` (new; append-only proof, DPDP §6(10))
`id`, `restaurant_id`, `customer_id`, `channel`, `purpose`, `from_state`, `to_state`, `source`, `notice_version`, `notice_text_hash` (SHA-256 of the exact notice shown), `actor_user_id null`, `actor_role null`, `campaign_id null` (for unsubscribe-from-campaign), `ip_hash null` (HMAC; never the raw IP), `user_agent_family null`, `created_at`. No updates and no deletes. Erase keeps the events, because they prove the customer *withdrew*; the customer row is anonymised, so the events no longer identify anyone.

### 6.4 `customer_merges` (new; audit)
`id`, `restaurant_id`, `survivor_id`, `merged_id`, `moved jsonb` (counts: orders, appointments, loyalty rows, recipients, referrals), `field_choices jsonb` (field names → which side won, no values), `performed_by`, `created_at`, `idempotency_key UNIQUE per tenant`.

### 6.5 Loyalty (alter)
- `loyalty_transactions`:
  - Add `restaurant_id` (backfilled from the account) and `source_type` (`order` · `manual` · `referral` · `promotion` · `merge` · `erase` · `expiry`).
  - Extend `type`: `earn` · `redeem` · `redeem_release` · `reverse` · `expire` · `adjust` · `merge_in` · `merge_out` · `erase`.
  - Keep `idempotency_key UNIQUE` with these keys: `earn:<orderId>`, `redeem:<orderId>`, `redeem_release:<orderId>:<n>`, `reverse:<orderId>:…` (exists), `adjust:<key>`, `merge:<mergeId>:<side>`.
  - Index `(restaurant_id, created_at desc)` for the overview figures.
- `loyalty_accounts`:
  - `tier` (string) is **deprecated**: `tier_id` becomes the only tier (D7, BE-CUS-05). The backfill maps the name to the seeded `loyalty_tiers` row per business, and the column stops being written.
  - Add `last_redeemed_on date null` (business-tz date, for once-a-day).
- `loyalty_tiers`: `UNIQUE (restaurant_id, lower(name))`; CHECK `multiplier BETWEEN 0.01 AND 10`.
- Orders: `pricing.loyaltyRedemption {points, value, rate}` is written by the server only and priced as a discount line **after** the coupon/manual discount and **before** service charge and tax (D6).
- `Restaurant.settings.loyalty` gains `redemption: {enabled: true, maxPctOfBill: 50, oncePerDay: false}` and drops `tiers`/`tierMultipliers` (D7).

### 6.6 Coupons (alter)
- Money columns `discount_value`, `max_discount`, `min_order_value` (`prisma/schema.prisma:674-676`) and `coupon_redemptions.discount_amount` (`:705`) become `Decimal(12,2)` (`ALTER … TYPE numeric(12,2) USING round(x::numeric, 2)`).
- Add `archived_at timestamptz null`, `channels text[] not null default '{pos,qr,online}'`, `requires_customer boolean not null default false` (set true when `per_customer_limit` or `first_order_only` is set, D10).
- `coupon_redemptions`: add `customer_id uuid null` (composite FK), `released_at timestamptz null`, `release_reason text null` (`order_cancelled` · `order_refunded` · `removed`); the relation becomes `ON DELETE RESTRICT` (today `Cascade`, which wipes history, BE-CUS-31); keep `order_id UNIQUE` (one coupon per order) but as a partial unique `WHERE released_at IS NULL` so a released coupon can be replaced on the same order.

### 6.7 Campaigns (alter, C)
- `campaigns`:
  - Add `channel` CHECK (`email` only accepted at launch; the column stays generic), `idempotency_key text`, `send_started_at`, `send_finished_at`, `paused_reason`.
  - Add `audience_snapshot jsonb` (counts by exclusion reason at send time, no ids).
  - Add `from_name`, `reply_to` (validated against the business), `footer_version`.
  - Extend `status`: `draft` · `scheduled` · `sending` · `sent` · `partially_failed` · `failed` · `paused` · `cancelled`.
  - `UNIQUE (restaurant_id, idempotency_key) WHERE idempotency_key IS NOT NULL`.
- `campaign_recipients`:
  - Add `restaurant_id` (backfilled), `channel`, `provider_message_id`, `error_code`, `attempts int`, `excluded_reason text null`.
  - **`UNIQUE (campaign_id, customer_id, channel)`**. Today there is none (`prisma/schema.prisma:2775-2787`), so `skipDuplicates` does nothing.
  - The `customer` relation becomes `ON DELETE CASCADE`, or the recipient is anonymised on erase. Today the default Restrict makes deleting a recipient 500 (CAT-39).
- `marketing_send_counters` (new): `restaurant_id`, `day date` (business tz), `channel`, `sent int`; PK `(restaurant_id, day, channel)`. It is incremented in the same statement that claims a recipient, for the daily cap.
- **Unsubscribe tokens are stateless (D3):** `base64url(v1.restaurantId.customerId.channel.campaignId).HMAC(UNSUBSCRIBE_TOKEN_KEY)`. No table; the effect is a `customer_consent_events` row plus the state change.
- `Restaurant.settings.campaigns`: `{sendWindow: {start: '10:00', end: '21:00'}, frequencyCap: {count: 2, days: 7}, dailyCap: 2000, fromName, replyTo, postalAddress}`. `postalAddress` is required before the first send (`CAMPAIGN_SENDER_INCOMPLETE`).

### 6.8 Feature registry (no schema)
`coupons` and `campaigns` slugs go into `packages/domain/src/feature-registry.ts`, `BUSINESS_TYPE_CONFIGS` (available for every type), `business-adapter.ts` `RESOURCE_LABELS` if they get labels, and the frontend `VALID_BUSINESS_TYPES` check is unaffected. `business-types.spec.ts` and `frontend/scripts/check-business-types.mjs` must pass. The data step (§6.9 A.6) switches `coupons` on for businesses that already have coupons.

### 6.9 Migration notes (hand-authored; never `migrate dev` or `reset`)
The latest migration on `dev` is `20261014100000_inventory_core`. Inventory B adds `20261015100000_inventory_counts` (on `feat/inventory-variance-api`). Customers migrations are stamped **after** whichever is latest on `dev` when they merge. Rebase and re-stamp if Inventory B lands first.

**Phase A**: `apps/api/prisma/migrations/<ts>_customers_core/migration.sql`:
1. `ALTER TABLE customers DROP CONSTRAINT customers_restaurant_id_phone_key;` then `ADD COLUMN merged_into_id, erased_at, erased_by, phone_last4`, and add the `status` CHECK and `UNIQUE (restaurant_id, id)`.
2. `CREATE TABLE customer_consents, customer_consent_events, customer_merges` with the composite FKs and indexes.
3. **No consent backfill.** Legacy customers have no consent row, so they get no marketing (D4). `EndCustomer.marketing_opt_in` is never true today (it is never set), so there is nothing to carry over.
4. The `phone_index` backfill is **not SQL**: it needs the keys. It is a one-off script `apps/api/prisma/scripts/backfill-customer-phone-index.ts`, run per environment, idempotent and resumable. It writes a report (counts only) and sets `NOT NULL` in a follow-up migration `<ts>_customers_phone_index_not_null` once the report is clean.
5. `phone_last4` is filled by the same script.
6. The `coupons` feature flag data step (an `UPDATE restaurants SET settings = jsonb_set(…)` for businesses with coupons) sits in phase B's migration, not here.

Then run `pnpm --filter api exec prisma generate`, then `prisma db execute --file prisma/migrations/<ts>_customers_core/migration.sql`, then `prisma migrate resolve --applied <ts>_customers_core`.

**Phase B** (`<ts>_loyalty_coupons`): the `loyalty_transactions` columns and backfill of `restaurant_id`; tier name → `tier_id` backfill (seed tiers where missing); coupon Decimal conversion; the `coupon_redemptions` columns, the partial unique and the FK change to RESTRICT; the `coupons` feature on for businesses with ≥ 1 coupon.

**Phase C** (`<ts>_campaigns_dispatch`): the campaign and recipient columns; a recipient dedupe before the unique index (`DELETE … WHERE ctid NOT IN (SELECT min(ctid) … GROUP BY campaign_id, customer_id)`, reporting the count); `marketing_send_counters`.

Each phase gets a migration test on a copy of dev data:
- A: no customer lost, every encrypted phone decrypts, `phone_index` unique per tenant after backfill.
- B: Σ points per account unchanged; coupon totals equal to the paisa.
- C: one recipient row per (campaign, customer).

**Not applied to staging/prod in the PR** (say so in the PR body). Each PR also says that the backfill script must run before the NOT NULL migration.

---

## 7. Backend gaps (BE-CUS-NN)

PRD 10 and the user's themes were compared with `apps/api` on `dev` @ `f8575d5`.

Severity:
- **P0**: wrong money or points, PII exposed to a role or log that must not see it, consent or DSR broken, or wrong tax.
- **P1**: needed for a launch requirement.
- **P2**: polish and hardening.
- **Later**: deferred.

Every fix ships with the named spec. Every API diff gets a `pii-boundary-auditor` pass, a `tenant-isolation-auditor` pass and (loyalty, coupons, orders) a `money-path-reviewer` pass. New error codes go into `packages/domain/src/errors.ts`; `error-codes.spec.ts` fails otherwise. Neither the loyalty nor the coupon module emits a `code` today: every throw is a message-only `BadRequestException`.

### 7.1 P0

| ID | Gap (evidence) | Fix (codes) | Test that proves it | Phase |
|---|---|---|---|---|
| BE-CUS-01 | **Redeeming points burns them with no bill attached.** `redeemPoints` decrements the balance and returns `discountAmount` (`loyalty/loyalty.service.ts:321-381`, controller `:106-120`); the ledger row has no `orderId`; nothing applies the value to an order, so the cashier types a manual discount that is unrelated and capped at 20 % for STAFF (`order/order.service.ts:1052-1110`); cancel or refund never gives the points back. | Redemption becomes part of the order: `loyaltyRedemption: {points}` on order create and `PATCH …/orders/:id/loyalty-redemption` (STAFF+, feature `loyalty`). The server computes the value (`points × redemptionRate`, Decimal), caps it (balance, `maxPctOfBill` of the payable subtotal after discount, minimum, once a day) and prices it in `priceOrder` as a `loyalty` discount line. A conditional decrement (`updateMany … points >= n`) runs **inside `withLockedOrder`**, writing a ledger row with `orderId` and key `redeem:<orderId>`. Removal before payment and order cancel post `redeem_release`. Refund handling is in §8. The standalone `POST …/redeem` is removed (410 `ENDPOINT_REMOVED` for one release) and the MCP `redeem-loyalty-points` maps to the order path. Codes: `LOYALTY_DISABLED`, `LOYALTY_INSUFFICIENT_POINTS`, `LOYALTY_BELOW_MINIMUM_REDEMPTION`, `LOYALTY_REDEMPTION_CAP`, `LOYALTY_ONCE_PER_DAY`. | `loyalty-redemption.spec.ts`: redeem 500 on a ₹1,000 bill → total −₹50.00, balance −500 and one row with the order id; cancel → `redeem_release` +500; two terminals redeem the last 500 at once → one succeeds, the other `LOYALTY_INSUFFICIENT_POINTS`; a cap of 50 % on ₹60 → max ₹30. | B |
| BE-CUS-02 | **A retried redeem burns twice.** No idempotency key (`loyalty.service.ts:342-378`, `dto/redeem-points.dto.ts`); a double tap or network retry removes 2×. The conditional decrement only stops overdraft. | Covered by the order key `redeem:<orderId>` (one redemption per order; changing it releases the old row and writes a new one in the same transaction). Order create already carries an idempotency key; a replay returns the existing order and its redemption. `PATCH` takes `expectedUpdatedAt` (409 `ORDER_CHANGED`). | Spec: same create replayed → one ledger row; PATCH 300 then PATCH 500 → release 300 then redeem 500, net −500. | B |
| BE-CUS-03 | **Points can be awarded to any customer for any walk-in order, including unpaid ones.** The ownership check only runs when the order has a customer (`loyalty.service.ts:203-211`); only `cancelled`/`refunded` are refused, so an `active` order earns. MCP `award-loyalty-points-for-order` needs only `billing:create_invoice` (`mcp/tools/loyalty.tools.ts:221-241`), so an agent or API key can farm points from every walk-in order. | Require `order.customerId === customerId` (non-null) and `status === 'completed'` (422 `LOYALTY_ORDER_NOT_ELIGIBLE`). Attaching a customer to a completed order (POS "add customer after paying") earns through the same path inside that write's transaction. Remove the MCP award tool (earning is automatic) or restrict it to the order's own customer. | Spec: walk-in order + arbitrary customer → 422; active order → 422; attach customer then complete → one `earn` row. | B |
| BE-CUS-04 | **Splitting an order re-applies a fixed discount (coupons included) to both halves.** Split clears `discountType`/`discountValue` but not `discountAmount` (`order/order.service.ts:3513-3528`); `repriceFrom` then treats the leftover amount as "online coupon orders store only the amount" and applies it again (`:487-493`). A ₹1,000 order with ₹200 off split ₹400 away: 600 − 200 and 400 − 200, so the customer pays ₹600, not ₹800; loyalty then earns on both reduced bases. | Set `discountAmount: 0` on the split-off order's pricing input, or pass the discount to `repriceFrom` explicitly and never infer it. With coupons as references (BE-CUS-28), the coupon stays on the source order only. Also check merge (`:3359`) for the same pattern. | `order-split.spec.ts`: the example above → new order ₹400, source ₹800 − 200 = ₹600; total payable ₹800. | B (fix ships in A if B slips; it's a one-liner) |
| BE-CUS-05 | **Two tier systems overwrite each other, so earn multipliers come out wrong.** The monthly `evaluateTier` writes `account.tier = LoyaltyTier.name.toLowerCase()` (`loyalty.service.ts:717-778`); the next earn reads `settings.tierMultipliers[account.tier]` (`:225-228`), gets `undefined` and uses ×1; `calculateTier` gets index −1 (`:1382-1402`), "upgrades" and writes bronze/silver back (`:256-267`). `LoyaltyTier.multiplier` is never read. The tier flips monthly and "never downgrade" breaks. | One source: `loyalty_tiers` + `loyalty_accounts.tier_id` (D7, Q6). Earn reads `LoyaltyTier.multiplier` (Decimal); the tier is recomputed **inside the earn transaction** from `lifetimePoints` (no monthly cron); never down. `settings.tiers`/`tierMultipliers` are removed. Seeded Silver/Gold/Platinum. Code: `LOYALTY_TIER_ORDER` for non-increasing thresholds. | Spec: Gold ×1.5 earns 150 on ₹1,000 at 0.1/₹; renaming Gold keeps the multiplier; run the old cron path → no change (deleted). | B |
| BE-CUS-06 | **No customer marketing consent exists.** `Customer` has no consent field (`prisma/schema.prisma:573-608`); `EndCustomer.marketingOptIn` (`:619`) is never set true and never read; `ConsentRecord` (`:168-185`) is the staff `User`'s cookie/policy consent. Campaigns go to every active customer or a segment (`customer/campaigns/campaign.service.ts:106-121`). Under DPDP §6 that's processing without consent, and the business can't prove anything (§6(10)). | `customer_consents` + `customer_consent_events` (§6.2–6.3). `POST …/customers/:id/consents {channel, state, source, attestation: true, noticeVersion}` (M+; STAFF 403 `ROLE_REQUIRED`; missing attestation 422 `CONSENT_ATTESTATION_REQUIRED`; an `unsubscribed` → `granted` change needs `source` ≠ `import` and a fresh attestation, `CONSENT_REGRANT_REQUIRES_ATTESTATION`). `GET …/customers/:id/consents` (history, PII-free). Create customer accepts `marketingConsent` for M+ only (STAFF → field ignored and audited, or 403, D8). An internal `ConsentService.grantFromCheckout()` for PRD 06. Audited. | `consent.spec.ts`: STAFF write → 403; grant → state and event; withdraw → state `withdrawn`; legacy customer → no row; a new event per change with the notice hash. | A (model + profile), C (enforced in send) |
| BE-CUS-07 | **Campaign send isn't atomic and can double-send.** Status is read then written with no compare-and-set (`campaign.service.ts:102-104`, `:128-139`); two POSTs both enqueue (`:156-170`); `failed`/`draft`/`scheduled` can all be re-sent; `campaign_recipients` has no unique (`prisma/schema.prisma:2775-2787`) so `skipDuplicates` (`campaign.service.ts:145-152`) does nothing; retries (`attempts: 3`, `:166-169`) restart the counters (`campaign.processor.ts:29-30, 92-103`). | `POST …/campaigns/:id/send {idempotencyKey, sendAt?}`: one `updateMany where status in ('draft','scheduled') AND restaurant_id` → `sending`/`scheduled` (0 rows → 409 `CAMPAIGN_ALREADY_SENDING`; same key replay → the first result; a different body with the same key → 409 `IDEMPOTENCY_KEY_REUSED`). Recipients are inserted with the unique (§6.7); BullMQ `jobId = campaign:<id>`; per-recipient claim `UPDATE … SET status='sending' WHERE id=$1 AND status='pending'` before the provider call; the provider gets `Idempotency-Key: <recipientId>` (Resend supports it); counters come from recipient rows (SQL counts), never in-process. | `campaign-send.spec.ts`: two concurrent sends → one 202, one 409, one row per customer; the job runs twice → each recipient emailed once; a worker crash mid-batch → resume sends only `pending`. | C |
| BE-CUS-08 | **Campaign dispatch is a stub, and it would send ciphertext.** The processor marks recipients `sent` and `delivered = sent` without calling any provider ("In production, this would dispatch…", `campaign.processor.ts:56-72, 92-103`); it never decrypts (`:41-43`); there is no unsubscribe, footer, send window, frequency cap or cost cap anywhere (grep for `unsubscribe`, `quietHours`: none). | Email dispatch through `mail/mail.service.ts` (Resend) with decryption inside the worker only. At send time per recipient: consent `granted` for the channel (checked at send, not at schedule, CRM-FR-31), email present, not contacted ≥ cap in the window, within the business-tz send window (else re-queued with a delay to the next window start), daily counter under the cap (else `paused` with `CAMPAIGN_DAILY_CAP_REACHED`). The required footer plus `List-Unsubscribe` and `List-Unsubscribe-Post` headers. `GET/POST /public/unsubscribe/:token` (anonymous, throttled 10/min/IP; bad HMAC → 404 `UNSUBSCRIBE_TOKEN_INVALID`; idempotent). Stats: sent/failed from rows; delivered/opened only from provider webhooks if configured (`tracked` flags). Stuck `sending` > 30 min with no progress → `failed` with reason. Codes: `CAMPAIGN_NO_RECIPIENTS`, `CAMPAIGN_SENDER_INCOMPLETE`, `CAMPAIGN_CHANNEL_UNAVAILABLE`, `CAMPAIGN_OUTSIDE_SEND_WINDOW`. | Spec: 3 customers (2 consented, 1 not) → 2 emails; one unsubscribes mid-send → no email after the event; 22:00 schedule → refused; the daily cap of 2 with 3 eligible → 2 sent, campaign `paused`; the footer is present and the token round-trips. | C |
| BE-CUS-09 | **Tax place of supply is computed from GSTIN ciphertext.** Order pricing selects `customer.taxId` and passes it straight to `resolvePlaceOfSupply` (`order/order.service.ts:619-632`); `deriveStateCodeFromGstin` needs two leading digits (`tax/utils/place-of-supply.ts:51-66`). Base64 ciphertext usually fails, so out-of-state B2B buyers get CGST+SGST instead of IGST; occasionally the ciphertext starts with two digits and a random state is used. Invisible in dev (encryption off). | `decryptCustomerPii({taxId})` before resolving, as `tax/utils/return-data.ts:131` already does. Add a spec with encryption on. | `order-tax-pos.spec.ts` with `FIELD_ENCRYPTION_KEY` set: a Karnataka business + Maharashtra GSTIN → IGST. | A |
| BE-CUS-10 | **OTP codes and phone numbers go to the production log; no real SMS is sent.** `lib/sms/sms.module.ts:5-13` resolves to `ConsoleSmsSender` for every value, including the default; `lib/sms/console-sms-sender.ts:9` logs `[SMS→${to}] ${body}`; the body is `Your verification code is ${code}` (`lib/auth/customer-auth.config.ts:150-153`). Anyone with log access can take over an end-customer account. | In production, boot fails when the sender is `console` (`SMS_PROVIDER_NOT_CONFIGURED`), unless customer phone OTP is disabled; the console sender never logs `body` and masks `to` (`•••• 43210`). Wiring the real provider is BE-23 (PRD 06). Customers A only closes the leak. | Spec: `NODE_ENV=production` + console → boot error; the console sender's output has no digits beyond the last 4 and no body. | A |
| BE-CUS-11 | **Ciphertext shown to staff, and segments never list.** The segment preview selects raw `phone`/`email` (`customer/segmentation/segment.service.ts:197-213`); the loyalty leaderboard returns `customer.phone` raw (`loyalty.service.ts:623-643`) in REST and MCP; `GET …/customers/segments` is shadowed by `GET …/customers/:customerId` because `CustomerController` registers first (`customer/customer.module.ts:25`, `customer.controller.ts:189`), so it 404s "Customer not found" (BE-16). | Preview: decrypt in the service and return name + masked email (`a•••@gmail.com`) + `phone_last4` only; add `restaurantId` to the second query (`:201-202`). Leaderboard: name, tier and points only (no phone). Route order: register `SegmentController` before `CustomerController`, or move segments to `/campaigns/segments` (D2), and add `ParseUUIDPipe` on `:customerId` so `segments` can never match it. A runtime guard in the response interceptor fails a request if any PII-typed field matches the envelope regex (test-only in prod: logs `PII_ENVELOPE_LEAK` with the route, no value). | Contract specs with encryption on: preview, leaderboard, list, detail and export contain no envelope match; `GET …/segments` → 200 list. | A (route, leaderboard), C (preview masking) |
| BE-CUS-12 | **Phone lookups skip normalisation, so the till misses customers and checkout creates duplicates.** `findByPhone` uses `blindIndex(phone)` on the raw input (`customer/customer.service.ts:216`); the list/export search does the same (`:74-82`); the plaintext fallback queries the raw phone against the normalised column (`:222-224`); writes normalise first (`lib/crypto/customer-pii.ts:27-29, 54-58, 115-117`). So `9876543210` doesn't find `+919876543210`; the web picker works around it by trying both forms (`apps/web/src/lib/pos/CustomerSheet.svelte:56-59`). Create doesn't validate the phone (`dto/create-customer.dto.ts:41-44`), so unparseable numbers are stored and indexed raw. | One `resolveCustomerPhone(input, region)` in `src/lib/crypto/customer-pii.ts`: normalise (E.164, `DEFAULT_PHONE_REGION` IN), refuse unparseable input (400 `CUSTOMER_PHONE_INVALID`), return `{e164, index, last4}`. Use it in find, search, create, update, the linker, QR and online. Search: when the term parses as a phone, match `phone_index`; when it contains `@`, match `email_index` (lowercased); otherwise ILIKE on name. Delete the client-side two-form workaround. | `customer-phone.spec.ts` with encryption on and off: `+91 98765 43210`, `09876543210`, `9876543210` all find one customer; `12ab` → 400. | A |
| BE-CUS-13 | **Owner-account erasure aborts once any business has two or more customers.** `auth/anonymization.service.ts:98-110` sets the same `phone: REDACTED-${idHash}` on every row with one `updateMany`, which violates `@@unique([restaurantId, phone])` (P2002) and rolls back the whole erasure. The spec mocks Prisma, so it passes. `customer-auth/end-customer-anonymization.service.ts:87-99` has the same pattern. | Per-row placeholder `REDACTED-<hmac(row.id)>` via one SQL `UPDATE … SET phone = 'REDACTED-' || encode(hmac(id::text, …), 'hex')` (or loop in a transaction); also null `phone_index`, `email_index` and `phone_last4`, set `erased_at`, and drop the plaintext-unique constraint (§6.1). Use one shared `eraseCustomerPii(tx, where)` for all three erasure paths (owner, end-customer, BE-CUS-15). | A Postgres-backed spec (repo harness): an owner with two businesses × three customers → erasure commits and every row is redacted. | A |
| BE-CUS-14 | **The ciphertext unique constraint is meaningless, and half-configured keys silently duplicate customers.** `@@unique([restaurantId, phone])` (`prisma/schema.prisma:602`) is over random-IV ciphertext, so it never fires. With `FIELD_ENCRYPTION_KEY` set but no `BLIND_INDEX_KEY`, `customerPhoneIndex` returns `''` and every lookup falls back to that constraint: every lookup misses and every checkout creates a new customer. `main.ts:47-50` enforces the keys only in production. Legacy rows written without an index have `phone_index` NULL and are never found. | Require both keys or neither in every environment (boot error `PII_KEYS_INCOMPLETE`). Drop the ciphertext unique; uniqueness is `phone_index` only; backfill script + NOT NULL (§6.9). | Spec: one key set → boot error; backfill dry run reports counts; after backfill, a legacy customer is found by phone. | A |
| BE-CUS-15 | **No data-subject export or erasure for a per-business customer.** Nothing exports a `Customer` (the EndCustomer export skips the profile's PII, `customer-auth/end-customer-data-export.service.ts:52-62`). Delete is refused when the customer has orders ("set inactive", `customer.service.ts:379-388`), so a walk-in's PII is kept forever. PRD 10 Q9 puts staff-initiated export and erase in launch scope (BE-CRM-01). | `GET …/customers/:id/data-export` (M+, JSON: decrypted profile, consent history, loyalty account and ledger, order refs; `Cache-Control: no-store`; throttled 5/min) and `POST …/customers/:id/erase {confirmName}` (M+; name mismatch → 422 `ERASE_CONFIRMATION_MISMATCH`). Erase runs `eraseCustomerPii` + consent → `withdrawn` (event source `erasure`) + loyalty → an `erase` row to zero + order `customerInfo`/`deliveryAddress` redacted on that customer's orders + recipients anonymised. Orders keep `customerId` and show "Erased customer". Both are audited (`customer.data_export`, `customer.erase`; who, when, customer id; no PII). | `customer-dsr.spec.ts`: export includes every section; erase → search by old phone/email finds nothing, orders keep totals and GST fields, the audit row has no PII; STAFF → 403. | A |
| BE-CUS-16 | **The agent and MCP read decrypted PII for roles REST refuses.** Customer tools gate on `operations:read` (`mcp/tools/customer.tools.ts:54`), which ACCOUNTANT holds (`packages/domain/src/roles.ts:352-356`), so an accountant's agent lists customers with decrypted phones and emails. STAFF holds `operations:create/update` (`roles.ts:326-331`), so it can create campaigns and segments through the agent (`customer.tools.ts:292, 407`). The `customers` MCP scope isn't feature-mapped. | Permissions `customers:read|write|export|consent`, `campaigns:manage`, `loyalty:redeem|manage`, `coupons:manage` in `roles.ts`, assigned like REST (§3); MCP tools check them; `SCOPE_FEATURES` maps `loyalty`, `coupons` and `campaigns`; capability JSON regenerated. Add `delete-campaign` and `delete-customer-segment` to `mcp/destructive-tools.ts:21-73` and take `refresh-customer-segment` off the no-approval list only if it starts sending (it doesn't; keep). `send-sms` (`mcp/tools/notification.tools.ts:48-80`) accepts any number: restrict it to a customer id with consent, or remove it at launch. | `destructive-gating.spec.ts` lists the new tools; ACCOUNTANT key → `list-customers` 403; STAFF agent → `create-campaign` 403. | A |

Counts: **P0 16** (BE-CUS-01..16).

### 7.2 Verified, no work

| ID | Area | Finding |
|---|---|---|
| V-01 | Encryption at rest | AES-256-GCM, random IV, production refuses a missing key (`lib/crypto/field-encryption.ts:54-67`; `main.ts:47-80`). Partial updates re-encrypt and re-index (`customer.service.ts:333-338`). |
| V-02 | Writers | `CustomerService`, the linker (`customer-auth/customer-linker.service.ts:73-84`), QR (`customer-order/customer-order.service.ts:661-686`), online (`customer-order/online-order.service.ts:812-843`) and GST return buyers (`tax/utils/return-data.ts:118-142`) encrypt and decrypt correctly. No direct plaintext writes into `Customer` PII columns. |
| V-03 | Audit rows | Create/update/delete audit rows list field names, not values (`customer.service.ts:124-139, 342-354, 393-405`). MCP intents are redacted (`mcp/mcp-context.factory.ts:142-168`); the envelope hides blind-index columns (`mcp/tools/envelope.ts:193-202`); agent tool parts are encrypted (`agent/agent-message-parts.ts:12-34`). |
| V-04 | Tenant isolation | Every customer, segment, campaign, loyalty and coupon query is scoped by `restaurantId` or by an id already verified in that tenant; body ids are tenant-checked: `segmentId` (`campaign.service.ts:29-36`), POS `customerId` (`order.service.ts:972-974`), appointment (`appointment/appointment.service.ts:272-273, 707-710`), referrals (`loyalty.service.ts:804-807, 870`), coupons. Crons scan all tenants by design and carry `restaurantId` from the row. Hardening in BE-CUS-45. |
| V-05 | Coupon redemption on online orders | `recordRedemption(tx)` runs inside the order-create transaction, locks the coupon `FOR UPDATE`, re-checks window/min/first-order/per-customer, uses a conditional increment for the global cap and a unique `orderId` (`coupon/coupon.service.ts:340-440`, schema `:695-714`). Codes are trimmed, upper-cased, `[A-Za-z0-9_-]`, unique per tenant; windows resolve in the business tz (`coupon.service.ts:168-178`). Discount → service charge → tax, the same on POS and online. |
| V-06 | Earn base and expiry | Earn base is `subtotal − discountAmount` (net of coupon/manual discount, pre-tax, excluding service charge and delivery; `loyalty.service.ts:217-224`), computed in whole paise (`computeEarnPoints`, `:1435-1444`). Expiry instants are stamped in the business tz at earn (`:37-59, 239-242`), consumed oldest-first under a row lock, never negative; the 02:00 cron has a lock. Refund reversal is idempotent per refund amount (`reverse:<orderId>:refund:<cents>`). Adjust's negative check is atomic. Referral double-completion is safe (conditional update + unique `(restaurantId, referredCustomerId)`). |
| V-07 | Coupon guest key | Redemptions store an HMAC `customerKey`, never the raw phone (`prisma/schema.prisma:695-714`; `coupon.service.ts:428, 560-579`). |
| V-08 | Delete/export roles | Delete and CSV export are M+ only (`customer.controller.ts:136-142, 226-233`). |

### 7.3 P1

| ID | Gap (evidence) | Fix (codes) | Test | Phase |
|---|---|---|---|---|
| BE-CUS-17 | **No merge, and checkout races 500.** No merge endpoint exists. Create pre-checks and catches P2002 → 409 (`customer.service.ts:97-103, 146-153`), but the linker (`customer-linker.service.ts:73`), QR (`customer-order.service.ts:679`) and online (`online-order.service.ts:832`) creates don't catch P2002, so a double-submit at checkout returns 500. | `POST …/customers/merge {survivorId, duplicateId, fieldChoices, idempotencyKey}` (M+) in one transaction, both rows locked in id order: move orders, appointments, loyalty (sum balance and lifetime; ledger rows `merge_out`/`merge_in`; expiry rows keep their dates), referrals, coupon redemptions, campaign recipients and consents (most restrictive per channel, plus an event with source `merge`); set `merged_into_id` and anonymise the duplicate's PII; `customer_merges` row; audit. Refusals: `CUSTOMER_MERGE_INVALID`, `CUSTOMER_MERGE_REFERRAL_CONFLICT`, `CUSTOMER_HAS_OPEN_ORDERS`. `GET …/customers/duplicates` (M+): pairs sharing `email_index`, or name similarity + `phone_last4` (pg_trgm on name, plaintext), with no PII beyond the list row. Every find-or-create catches P2002 and re-reads. | `customer-merge.spec.ts`: points 1,250 + 300 → 1,550; orders moved; unsubscribed beats granted; the duplicate is unreachable by phone; replay → same result. | A |
| BE-CUS-18 | **Order rows copy Customer PII in plaintext, and the socket room broadcasts it.** `customerInfo {name, phone, email}` (`customer-order.service.ts:751-755`; `online-order.service.ts:938-947`), `deliveryAddress` (`online-order.service.ts:905, 936`), and client-sent `customerInfo` (`order.service.ts:1344`; `payment/payment.service.ts:316, 613`) are stored as-is, against CLAUDE.md's rule that copies of `Customer` data are encrypted (tracked in `docs/DATA-COMPLIANCE-AUDIT.md:274`). The `business:<id>` socket room sends them to every member (`order/order.gateway.ts:63-66`). | A: strip `customerInfo` and `deliveryAddress` from socket payloads (screens fetch over HTTP); the erase paths redact them (BE-CUS-15). Follow-up (Later, orders domain): encrypt with `encryptJsonField` or replace with the `customerId` reference. | Spec: the socket payload has no phone; erase → order `customerInfo` redacted. | A (strip + redact) |
| BE-CUS-19 | **Earned points are lost silently when anything after commit fails.** `order.completed` is emitted in-process after the status transaction (`order.service.ts:2439-2450`) and enqueued with no outbox and no jobId (`lib/events/order.listener.ts:94-106`); the processor catches and warns, so BullMQ never retries (`lib/queues/order-events.processor.ts:66-80`). Redis down or a crash loses the earn, and there's no sweep. | Earn inside `updateOrderStatus` → `completed` under the order lock, using the caller's `tx` (`awardPointsForOrder(tx, …)`, already keyed `earn:<orderId>`); keep the event for notifications only. Nightly sweep: completed orders in the last 30 days with a customer, loyalty on and no `earn:` row → award. Earn failures must never block completing an order: run it in a savepoint and, on failure, record `loyalty_pending` for the sweep. | Spec: the earn throws → the order still completes and a `loyalty_pending` marker exists; the sweep then awards exactly once. | B |
| BE-CUS-20 | **Cancel side effects run after commit and are never retried.** `LoyaltyOrderListener` and `CouponOrderListener` are in-process `@OnEvent` handlers that log errors only (`loyalty/loyalty-order.listener.ts:20-36`; `coupon/coupon-order.listener.ts:17-30`; emitters at `order.service.ts:2428, 2767, 2877, 3151, 3410, 4277`). A crash leaves a cancelled order with its points earned and its coupon use counted. | Call `reversePointsForOrder(tx)`, the `redeem_release` and `releaseRedemptionForOrder(tx)` inside the cancelling transaction (all already idempotent). Delete the listeners. | Spec: cancel → reverse, release and coupon release in the same tx; an injected failure rolls the cancel back. | B |
| BE-CUS-21 | **Refund reversal lags up to 10 minutes, and redemptions are never reversed.** The payment service emits nothing on refund (`payment/payment.service.ts:999-1168`); a 10-minute cron and a nightly sweep reconcile (`loyalty.service.ts:1200-1305, 545-557`). A customer can spend the points in the gap, leaving a shortfall. Redeemed points on a refunded bill are lost. | Inside the refund-settled transaction: reverse earn pro rata (refunded ÷ tax-inclusive total, FIX-LOG decision; D6) and **restore redeemed points pro rata** (rounded down; `redeem_release`). Keep the cron as the backstop for gateway-async refunds. **Touches the refund paths that Inventory B is changing** (§13). | Spec: a full refund of a bill with 100 earned and 500 redeemed → −100, +500; a 50 % refund → −50, +250. | B |
| BE-CUS-22 | **A manual discount replaces a coupon, but the coupon still counts as used.** `applyDiscount` swaps the price discount but pushes onto `discountsApplied` (both on the receipt), and the `CouponRedemption` stays (`order.service.ts:3685-3705`). | Refuse while a coupon is applied: 409 `COUPON_DISCOUNT_LOCKED`. POS offers "Remove coupon", which releases it in the same transaction. | Spec. | B |
| BE-CUS-23 | **STAFF can page out the whole customer book.** The class floor includes STAFF (`customer.controller.ts:43-49, 68`); list pages up to 100 rows (`lib/common/utils/pagination.util.ts:1`) with decrypted phone and email, which sidesteps the M+ export rule. | STAFF list rows carry `phoneMasked`/`emailMasked` only (server-shaped, D8), page size ≤ 25; profile reads by STAFF are audited (`customer.view`, id only) and throttled (60/min/user); M+ unchanged. | Spec: STAFF list → no full phone in the body. | A |
| BE-CUS-24 | **Guest per-customer and first-order coupons can be dodged by typing a different phone; online orders attach to whoever owns a typed phone.** `coupon.service.ts:423-439`; `online-order.service.ts:813-865`; `customer-order.service.ts:~670-744`. Harmless for points while redemption is staff-only, but P0 the day online redemption ships. | Coupons with `requires_customer` need a signed-in end-customer online (422 `COUPON_SIGN_IN_REQUIRED`) and an attached customer on POS (422 `COUPON_CUSTOMER_REQUIRED`). Online/QR redemption stays out until OTP (D5). | Spec. | B |
| BE-CUS-25 | **Coupons have no feature gate anywhere.** `coupon.controller.ts:24-26` has no `@RequireBusinessFeature`; no `coupons` slug in `packages/domain/src/feature-registry.ts`; the nav entry has no feature (`nav.ts:212-219`); MCP `SCOPE_FEATURES` has none (`mcp/mcp-scopes.ts:136-148`); public preview and checkout accept codes regardless. | Add the `coupons` feature (§6.8); gate the controller, MCP scope and `validateAndCompute` (`FEATURE_DISABLED`); the data step keeps existing users on (D12). | Spec + `business-types.spec.ts`. | B |
| BE-CUS-26 | **Campaigns and segments have no feature gate.** `campaign.controller.ts`, `segment.controller.ts` and the nav entry (`nav.ts:220-227`) are ungated. | Add the `campaigns` feature; gate both controllers and the MCP scope; when it's turned off, scheduled campaigns → `paused`. | Spec. | C (slug lands in A with the registry edit) |
| BE-CUS-27 | **Coupons can't be used at the till.** POS `discount.code` is free text that looks like a coupon in `discountsApplied` but is never validated (`order/dto/order.dto.ts:170-187`; `order.service.ts:1102-1110`). | `couponCode` on POS create and `PATCH …/orders/:id/coupon` through `recordRedemption(tx)`; rename the free-text field `label`. | Spec: a POS coupon respects limits; free text no longer counts as a coupon. | B |
| BE-CUS-28 | **A percentage coupon becomes a fixed amount, and the minimum isn't re-checked after edits.** Online checkout stores only the amount (`customer-order/online-order.service.ts:162-171`); reprice keeps it (`order.service.ts:487-493`). 20 % off ₹600 = ₹120; staff remove ₹300 of items and ₹120 still comes off ₹300. | Store `pricing.coupon {couponId, code, type, value, maxDiscount, minOrderValue}`; re-run `computeDiscount` on every reprice; below the minimum → drop it and release the redemption in the same tx (event on the order audit trail, `COUPON_MIN_ORDER_NOT_MET` surfaced to POS as a notice). | Spec. | B |
| BE-CUS-29 | **PII in application logs.** `notification/notification.service.ts:43`, `lib/queues/sms.processor.ts:28`, `notification/providers/twilio-sms.provider.ts:39, 44`, `receipt/whatsapp/whatsapp.provider.ts:63, 68`, `mail/mail.service.ts:117, 122` log phones and emails (`email.processor.ts:24` already masks with `maskEmail`). `NotificationLog.recipient` stores the phone in plaintext (`prisma/schema.prisma:2396`; `notification.service.ts:23-33`) and `notifications/history` returns it. | `maskPhone`/`maskEmail` in every logger call (a lint rule bans `${to}`/`${phone}`/`${email}` in `logger.*` template strings under `src/`); `NotificationLog.recipient` stores masked + a `recipient_index` (HMAC) for support lookups; retention 90 days. | Spec + lint. | A |
| BE-CUS-30 | **EndCustomer erasure and export are incomplete.** Erasure leaves `EndCustomerAddress` rows, order `customerInfo`/`deliveryAddress`, `Delivery.customerPhone/Address`, `ReceiptDelivery.recipient`, `NotificationLog` and walk-in `Customer` rows with the same phone but no link (`end-customer-anonymization.service.ts:59-122`; `customer-linker.service.ts:107-118`). Export omits the profile PII, addresses, reviews and order copies (`end-customer-data-export.service.ts:52-78`). | Use the shared `eraseCustomerPii` + delete addresses + redact the order/delivery/receipt copies + match `Customer` by `phone_index` too; mirror the same set in the export (decrypted). | Spec. | A |
| BE-CUS-31 | **Deleting a coupon deletes its history and resets its limits.** `coupon.service.ts:147-151` deletes; `CouponRedemption.coupon onDelete: Cascade`; recreating the code resets the totals and orders keep a dangling `couponId`. | Archive when `redemption_count > 0` (409 `COUPON_IN_USE` on DELETE); RESTRICT FK (§6.6). | Spec. | B |
| BE-CUS-32 | **Promotions are stored but never applied.** The earn path ignores them (`loyalty.service.ts:215-233`; promotions `:977-1016`, using raw `new Date()` at `:978-1008`); the MCP description says they're applied (`loyalty.tools.ts:223`). | Apply active `multiplier`/`bonus_points` promotions in the earn transaction (window in the business tz; Decimal; the best single promotion, not stacked, D13); the ledger row description names the promotion. | Spec: ×2 promotion in window → double; outside → base. | B |
| BE-CUS-33 | **Loyalty settings that set point value have no bounds, and MCP bypasses the DTO.** `dto/loyalty-settings.dto.ts:66-74` (`redemptionRate` no max or precision; `minimumRedemption` not `IsInt`); `update-loyalty-settings` (`loyalty.tools.ts:285-349`) accepts any number. | Bounds: `pointsPerUnit` 0–10000 ≤ 4 dp, `redemptionRate` 0–100 ≤ 4 dp, `minimumRedemption` int ≥ 1, `maxPctOfBill` 1–100; the shared schema in `packages/validation`; MCP reuses the DTO. | DTO spec. | B |
| BE-CUS-34 | **No machine-readable error codes in customers, loyalty or coupons.** Every throw is message-only. | Codes from this table plus `COUPON_INVALID` (the single public code), `COUPON_EXPIRED`, `COUPON_NOT_STARTED`, `COUPON_LIMIT_REACHED`, `COUPON_ALREADY_USED`, `COUPON_FIRST_ORDER_ONLY`, `COUPON_DELIVERY_ONLY`, `COUPON_CHANGED`, `COUPON_ONE_PER_ORDER`, `COUPON_CODE_EXISTS`, `REFERRAL_ALREADY_USED`, `CUSTOMER_PHONE_EXISTS`, `CUSTOMER_NOT_FOUND`, `CUSTOMER_HAS_ORDERS`. | `error-codes.spec.ts`. | A (customers), B (loyalty/coupons), C (campaigns) |
| BE-CUS-35 | **Delete with campaign recipients or referrals 500s.** `CampaignRecipient.customer` (`prisma/schema.prisma:2783`) and `LoyaltyReferral.referrer` (`:1818`) have no `onDelete`, so the default Restrict raises P2003 (CAT-39). | Delete is only for customers with no orders, recipients or referrals; otherwise 409 `CUSTOMER_HAS_ACTIVITY` with "Erase instead". Recipients cascade/anonymise (§6.7). | Spec. | A |
| BE-CUS-36 | **Export isn't audited and stops silently at 10,000 rows; phones export as `'+91…`.** `customer.controller.ts:136-179`; `customer.service.ts:542-546`; the formula guard prefixes `+` (`lib/common/utils/csv.util.ts:11-16`). The export includes `notes`. | Audit row `customer.export` (filters, row count); stream, or 413 `EXPORT_TOO_LARGE` above the cap (as `FINANCE_EXPORT_MAX_ROWS`); exempt E.164 values from the formula guard; add consent state and `phone_last4`, and drop notes from the CSV (they're in the per-customer DSR export). | Spec. | A |
| BE-CUS-37 | **Insights are stale and gross.** `@HttpCacheTTL(60)` (`customer.controller.ts:125-126`) caches decrypted top-customer phones; lifetime value sums gross `pricing->>'total'` across currencies and ignores refunds (`customer.service.ts:450-463`), unlike `findWithOrders` (`:250-279`); start of month uses server time (`:412-414, 441-443`). | Remove the TTL or bust it per business on customer writes (BE-46); net-of-refunds spend from the Finance net-sales source; business-tz month; the top list without phone. | Spec. | A |
| BE-CUS-38 | **No per-row loyalty on the list, no expiring summary, and a GET writes.** The web would have to join the top-20 leaderboard (CUSTOMERS-MF-04); no "expire on D" summary exists (CRM-FR-17); `getAccount` upserts an account on a GET open to any role (`loyalty.service.ts:116-137`; controller `:71`). | The list returns `points`/`tierName` per row (join, loyalty on only); `GET …/loyalty/customers/:id` returns `{balance, tier, nextTier, expiring: {points, on}}` without creating; accounts are created on the first earn. | Spec. | A (list), B (summary) |
| BE-CUS-39 | **Loyalty reads have no roles.** Account, transactions, tiers, tier progress and promotions are open to every member, including ACCOUNTANT (`loyalty.controller.ts:71, 83, 184, 190, 262`). HTTP redeem allows STAFF while MCP needs `billing:process_payment` + destructive (`:107-113`; `loyalty.tools.ts:352, 380`); MCP `list-coupons` needs only `catalog:read`. | Roles per §3 on every route; MCP permissions per BE-CUS-16. | Role-matrix spec. | B |
| BE-CUS-40 | **Segment rules are unvalidated and evaluated in memory.** `rules` has `@IsObject` with no nested validation (`segmentation/dto/create-segment.dto.ts:10-27, 35-37`); evaluation loads every matching id (`segment.service.ts:46-67`); `minSpend` sums gross totals across currencies (`:102-104`); `lastVisitDays` uses server time (`:26-28, 111-113`); segments with no status rule include inactive customers (`campaign.service.ts:109-114`). | A typed nested DTO (CRM-FR-21 bounds; 400 with the field); one SQL that counts and pages; spend net of refunds; inactive, erased and merged always excluded. | Spec. | C |
| BE-CUS-41 | **Customer figures use server time and gross spend.** See BE-CUS-37; the list's Spend/Visits/Last visit columns don't exist server-side yet. | `GET …/customers` rows carry `spendNet`, `visits`, `lastVisitAt` from one aggregate (index `orders(restaurant_id, customer_id, status)`). | Spec. | A |
| BE-CUS-42 | **Scheduling never fires.** `scheduledAt` only sets `status: 'scheduled'` (`campaign.service.ts:46-47`); nothing consumes it; the DTO takes an ISO string with no timezone rule (`dto/create-campaign.dto.ts:33-35`). | Business-tz wall-clock input → UTC on write (`zonedWallClockToUtc`); BullMQ delayed job `campaign:<id>`; consent and caps evaluated at send; editing the time re-schedules the same job id. | Spec: the job fires twice → one email per recipient. | C |
| BE-CUS-43 | **Nav and registry disagree for loyalty.** `nav.ts:203-211` path `/loyalty`, route `loyalty/settings`; registry route `/settings/loyalty` (`feature-registry.ts:165`). | §2.1. | Capability parity test. | A |

### 7.4 P2

| ID | Gap (evidence) | Fix | Phase |
|---|---|---|---|
| BE-CUS-44 | Coupon money is `Float` and rounded with `Math.round(x*100)/100` (`prisma/schema.prisma:674-676, 705`; `coupon.service.ts:623`; `loyalty.service.ts:339-340`); the online preview compares an unrounded subtotal with the stored rounded one (`online-order.service.ts:780`; `coupon.service.ts:361, 381`), which can raise a false "coupon has changed". | Decimal (§6.6); round the subtotal before validating. | B |
| BE-CUS-45 | Coupon update/delete write by `id` alone after a scoped read (`coupon.service.ts:99-100, 149`); the segment preview's second query lacks `restaurantId` (`segment.service.ts:201-202`). | `updateMany`/`deleteMany` with `restaurantId`. | B / C |
| BE-CUS-46 | Coupon preview lets people discover valid codes: distinct messages ("expired", "not active yet", "usage limit"; `coupon.service.ts:263, 529-536`) at 20/min per IP (`online-order.controller.ts:101-114`). | One public `COUPON_INVALID`; specific codes for staff only. | B |
| BE-CUS-47 | Adjust has no idempotency, no `@Max` (Int32 overflow → 500) and no `reason` max length; positive adjusts raise `lifetimePoints` and therefore tier (`loyalty.service.ts:383-461`). | Key `adjust:<key>`; `|points| ≤ 1,000,000`; reason ≤ 200; adjust doesn't count toward lifetime (tier) unless flagged. | B |
| BE-CUS-48 | Referrals: no `settings.enabled` check, bonus hard-wired as `pointsPerUnit*100`, no qualifying purchase, credits with no expiry, and `generateReferralCode` reads then creates (two pending codes in a race) (`loyalty.service.ts:804-973`); `referralCode` is unique globally (`prisma/schema.prisma:1811`). | Settings `referral: {enabled, referrerPoints, referredPoints, requiresFirstOrder}`; award on the referred customer's first completed order; unique per tenant + upsert. | B |
| BE-CUS-49 | A failed decrypt returns the ciphertext (`lib/crypto/field-encryption.ts:82-99`); there's no key version in the envelope, so no rotation. | Count and log failures by row id; return `null` + `piiUnavailable: true` in production; `v1:` prefix and a key ring. | A (null) / Later (rotation) |
| BE-CUS-50 | Waitlist stores `customerPhone` in plaintext with no Customer link (`waitlist/waitlist.service.ts:71`; `prisma/schema.prisma:2529`); Reservation is encrypted (`reservation/reservation.service.ts:98-99`). | Encrypt like reservations; include both in erase/export by `phone_index`. | Later (tables domain) |
| BE-CUS-51 | Agent transcript text parts are plaintext with no retention, and `redactToolInput` doesn't treat `name`/`customerName` as PII (`agent/agent-message-parts.ts:14-35`; `agent/agent-tool-call.ts:71-86`). | Retention on `agent_messages` (90 days default) and add the name keys. | A |
| BE-CUS-52 | The end-customer retention cron re-anonymises the same accounts nightly (`customer-auth/end-customer-retention.service.ts:53-60`). | `anonymized_at` filter. | A |
| BE-CUS-53 | The global blind index links the same phone across tenants (`field-encryption.ts:105-110`). | A per-tenant HKDF subkey plus a reindex. | Later |

Counts: **P0 16** (BE-CUS-01..16) · **P1 27** (BE-CUS-17..43) · **P2 10** (BE-CUS-44..53).

---

## 8. Loyalty earn/redeem lifecycle

All rows are written inside the order's `withLockedOrder` transaction (or the refund-settled transaction) once BE-CUS-01/19/20/21 land. "Base" = `subtotal − coupon/manual discount − points redeemed`, pre-tax, excluding service charge, delivery and tip (V-06 plus D6: no points earned on points spent). Points are integers and are floored per order.

| Event (where) | Points effect | Ledger row (key) | Reversal / later |
|---|---|---|---|
| Customer attached to an open order | none | — | — |
| Points redeemed on the bill (POS, `loyaltyRedemption`) | − n (balance), lifetime unchanged | `redeem` (`redeem:<orderId>`), `orderId`, value at the rate in force | Released if removed, cancelled or refunded (rows below) |
| Redemption changed or removed before payment | + old n, − new n | `redeem_release` + new `redeem` | — |
| Order completed (`updateOrderStatus` → `completed`) | + floor(base × pointsPerUnit × tier multiplier × best active promotion); lifetime + the same; tier recomputed (up only) | `earn` (`earn:<orderId>`), `expiresAt` = now + `pointsExpiryDays` in the business tz (null = never) | — |
| Completed and loyalty off | none | — | No backfill when turned on |
| Customer attached **after** completion (POS "add customer") | + as above, in that write's transaction | `earn` | — |
| Order cancelled before completion | + redeemed back | `redeem_release` | — |
| Order cancelled after completion (manager) | − earned (up to the balance; shortfall recorded) and + redeemed back | `reverse` (`reverse:<orderId>:cancel`), `redeem_release` | — |
| Refund, partial or full (settled) | − earned × f, + redeemed × f, where f = refunded ÷ tax-inclusive total (max 1) | `reverse` (`reverse:<orderId>:refund:<cents>`, exists) + `redeem_release` (floor) | The cron stays as a backstop for async gateway refunds |
| Recall and re-complete | none (key exists) | — | — |
| Split / merge order | the earn follows each resulting order at completion; a redemption stays on the order it was applied to | — | — |
| Points expiry (02:00 cron, per earn row's `expiresAt`) | − remaining unspent of that earn, oldest first, never below 0 | `expire` (`expire:<txId>`) | Never reversed |
| Manual adjust (M+, reason) | ± n, never below 0; lifetime unchanged (D7) | `adjust` (`adjust:<key>`), `createdBy` | Another adjust |
| Referral completed | + referrer and referred points per settings, after the referred customer's first completed order | `earn` (source `referral`) | Reversed if that first order is refunded in full |
| Customers merged | duplicate − all, survivor + the same; earn rows keep their `expiresAt` | `merge_out` / `merge_in` (`merge:<mergeId>:…`) | Not reversible |
| Customer erased | − all | `erase` | — |
| Loyalty turned off | none; frozen (no expiry, no earn) | — | Reversals of earlier earns still post |

## 9. Coupon lifecycle

| Event | Effect | Rows | Reversal |
|---|---|---|---|
| Created (M+) | active from `validFrom` (business-tz start of day) to `validUntil` (end of day, inclusive) | `coupons` | — |
| Previewed (online/QR quote, POS apply) | validates window, minimum, channel, first-order, per-customer and the global cap; computes the discount on the server subtotal; **nothing reserved** | — | — |
| Applied to an order (POS create/apply, online/QR create) | `recordRedemption(tx)`: coupon row `FOR UPDATE`, re-check, conditional `redemption_count + 1 < limit`; discount priced before service charge and tax | `coupon_redemptions` (one live per order) | below |
| Order edited (items added/removed) | discount recomputed from the stored coupon terms; below the minimum → coupon dropped | `released_at`, reason `removed`; `redemption_count − 1` | — |
| Removed by staff before payment | released | as above | — |
| Manual discount attempted | refused, `COUPON_DISCOUNT_LOCKED` | — | — |
| Order split | the coupon stays on the source order and is recomputed on its lines | — | — |
| Order cancelled | released in the cancel transaction | reason `order_cancelled` | — |
| Order refunded in full | released (the use is given back) | reason `order_refunded` | — |
| Order refunded in part | kept (the discount was used) | — | — |
| Coupon edited after uses | value/limit edits apply to new redemptions only; existing orders keep their priced discount | — | — |
| Coupon archived | no new redemptions; history kept | `archived_at` | Unarchive (M+) |
| Delete with uses | refused, `COUPON_IN_USE` | — | — |
| Feature `coupons` turned off | no new redemptions on any channel; releases still post | — | — |

## 10. Consent and PII model

**Two identity domains, unchanged in principle.**
- **Per-business `Customer`** (encrypted):
  - Phone, email, GSTIN and address are AES-256-GCM.
  - `phone_index` and `email_index` are HMAC blind indexes over E.164 / lowercased values.
  - Name, tags and notes are plaintext (searchable); `phone_last4` (new) is plaintext for masking.
- **Global `EndCustomer`** (plaintext, customer-auth): linked through `Customer.endCustomerId`. Anything copied from one to the other is encrypted on the `Customer` side (the linker already does this).

**Lookups.**
- Equality only, through `resolveCustomerPhone` → `phone_index`, and lowercased email → `email_index`.
- Never `where: {phone}` or `where: {email}` on `Customer`, and no unique over ciphertext.
- Prefix search on phone or email is impossible by design, and the UI says so.

**Who sees what.**
| Data | M+ | STAFF | ACCT | Agent / MCP | Logs | Exports |
|---|---|---|---|---|---|---|
| Name | ✓ | ✓ | — | per the caller's role | id only | M+ CSV, DSR export |
| Phone / email | ✓ | masked in lists, full on an opened profile (audited) | — | per role; never in tool text parts after BE-CUS-51 | masked only | M+ CSV, DSR export |
| GSTIN, address | ✓ | on profile | — | per role | never | DSR export |
| Notes | ✓ | ✓ | — | per role | never | DSR export only |
| Consent state | ✓ (write) | read | — | read | state only | CSV column |
| Points, tier | ✓ | ✓ | figures only | per role | — | DSR export |

**Consent (DPDP Act 2023 §5–6, Rules 2025 r.3).**
- **Per business × channel × purpose** (`marketing`). Email is the only channel collected at launch; SMS and WhatsApp rows are accepted by the model but not by the API or UI until SMS returns.
- **States:** none (no row) → `granted` → `withdrawn` (staff) or `unsubscribed` (the customer, via the link). Only `granted` receives marketing. `unsubscribed` → `granted` needs a fresh attestation.
- **Affirmative and unbundled:**
  - An unticked box with the notice text in full: purpose ("offers and news from {business} by email"), how to withdraw (the link in every email, or ask staff), and the Data Protection Board complaint link.
  - Never pre-ticked, and never tied to placing an order.
- **Proof** (§6(10)): `customer_consent_events` records the exact notice version and hash, source, actor, time and an IP hash for public sources. Events are append-only.
- **Withdrawal as easy as giving:** one click in every email (RFC 8058 header + page), or one click by a manager. It takes effect before the next recipient is claimed (checked per recipient at send time).
- **Legacy data:** no implied consent. Existing customers have none until recorded (D4). A notice alone does not create consent.
- **Erasure** withdraws all consent and keeps the events (which no longer identify anyone).
- **Transactional messages** (receipts, order status, OTP) are not marketing and don't need marketing consent; they must not carry offers (Reelo/protectcomply note: an order update with an offer *is* marketing).
- **Send safety:** the business-tz send window (10:00–21:00 default, matching TRAI's stricter edge, for all marketing channels), a frequency cap (2 per 7 days), a daily cap (2,000), the required footer with a postal address, and from-name and reply-to validated.

**Data-subject requests (per business).**
- **Export:** M+, JSON, audited, `no-store`.
- **Erase:** M+, typed-name confirm, crypto-erase in place, orders and invoices kept with "Erased customer" for GST retention, audited with no PII.
- **End-customer self-service DSR** stays in customer-auth (PRD 06), with the BE-CUS-30 fixes.

**Dedupe and merge.**
- Uniqueness is `(restaurant_id, phone_index)` with E.164 normalisation everywhere. Email is non-unique and is a duplicate *hint*.
- Merge is manual (M+), previewed and irreversible: the most restrictive consent wins, points add, orders move, and the duplicate is anonymised and redirects.

---

## 11. Decisions (defaults used unless the user overrides)

| # | Decision | Recommended default |
|---|---|---|
| D1 | Scope vs PRD 10 | **Widen PRD 10** with coupons, POS redemption and customer merge (§1 header). **default — confirm** |
| D2 | Where segments and campaigns live | `/campaigns` and `/campaigns/segments` (the nav already has Campaigns); PRD 10's `/customers/segments` and `/customers/campaigns` 308. |
| D3 | Unsubscribe token | Stateless HMAC token (business, customer, channel, campaign; versioned key), no table; the effect is recorded as a consent event. |
| D4 | Legacy customers' consent | **None.** No backfill and no "re-permission" campaign to people without consent. Staff record consent as customers agree. **default — confirm** |
| D5 | Where points can be redeemed | **POS only at launch.** QR and online wait for verified phone OTP (BE-23), because a typed phone isn't identity. **default — confirm** |
| D6 | Redemption pricing and earn base | Redemption is a discount line after coupon/manual discount and before service charge and tax (so GST is on the reduced value). Earn base excludes points spent. A coupon and points can combine; a coupon and a manual discount can't. Cap 50 % of the bill by default. Refund reversal fraction = refunded ÷ tax-inclusive total (FIX-LOG 2026-10-05). **default — confirm** |
| D7 | Tier model | Custom `loyalty_tiers` only (Q6), seeded Silver 0 / Gold 2,000 / Platinum 5,000 lifetime points; recomputed at earn; **never down**; manual adjusts don't move tiers. |
| D8 | STAFF access to PII | STAFF keep customer access (they attach customers at the till) but see **masked** phone/email in lists (≤ 25 per page), full values only on an opened profile, which is audited; no export, erase, merge or consent writes. **default — confirm** |
| D9 | Search transport | Search by phone/email goes through `POST …/customers/search` (body), so PII never sits in a URL, access log or browser history; `GET …/customers` keeps filters and name-free paging. |
| D10 | Per-customer coupon limits | Count by attached `customerId` (POS) or signed-in end-customer (online). Coupons with per-customer or first-order limits **require** a known customer. |
| D11 | Erase vs delete | Hard delete only when the customer has no orders, recipients or referrals; otherwise **erase in place** (crypto-erase, orders kept). |
| D12 | Coupon feature default | New slug `coupons`, off by default, **switched on by migration for businesses that already have coupons**, so nothing changes for them. |
| D13 | Promotions | Bonus points or multiplier; the best single active promotion applies (no stacking); windows in the business tz; `free_item` hidden. |
| D14 | Send window and caps | 10:00–21:00 business time (adjustable within 08:00–22:00 for email); 2 marketing messages per customer per 7 days; 2,000 emails per business per day; a postal address required before the first send. **default — confirm** |
| D15 | Campaign recipient visibility | Counts by status and exclusion reason only; no per-recipient list in the UI (no PII screen to leak). |
| D16 | Merge | M+, manual, previewed, irreversible; most restrictive consent wins; points add; higher tier kept; refused with open orders on the duplicate. |
| D17 | Optionality | Loyalty, coupons and campaigns each opt-in (§2.4); off = no behaviour change anywhere, data kept, reversals and releases still post, unsubscribes always honoured. |
| D18 | Charts | evilcharts-sv `BarChart` (earned vs redeemed per week) and `BarList` (members by tier, campaign exclusions); no pie, donut or gauge. |
| D19 | Phasing | A (customers core + PII), B (loyalty + coupons), C (campaigns + segments), each API then a stacked web PR. **default — confirm** |

### 11.1 Amendments to write into PRD 10
1. Add a §5.10 Coupons section (from §5.5 and §9), §5.11 POS redemption (§5.3, §8) and §5.12 Merge (§5.2) (D1).
2. §2 role table per §3 here (STAFF masked lists, D8; loyalty reads not for ACCOUNTANT).
3. CRM-FR-04: the search moves to `POST …/customers/search` (D9).
4. CRM-FR-31: the send window and caps (D14).
5. Routes per D2.

---

## 12. Build phases, tests and screenshots

Each phase is one API PR on `feat/customers-api` (or a branch from it), then a **stacked** web PR. A web PR never lands before its API PR.

| Phase | API PR | Web PR (stacked) | Done when |
|---|---|---|---|
| **A. Customers core** | BE-CUS-06 (model, endpoints, profile), -09, -10, -11 (route, leaderboard, guard), -12, -13, -14, -15, -16, -17, -18 (strip + redact), -23, -29, -30, -34 (customers), -35, -36, -37, -38 (list), -41, -43, -49 (null), -51, -52; the `coupons`/`campaigns` slugs registered (gates in B/C); migration `customers_core` + the phone-index backfill script; `src/lib/crypto/customer-pii.ts` `resolveCustomerPhone`, `eraseCustomerPii` with specs | `/customers` (strip, search, filters, table, duplicates hint), profile sheet (Overview, Orders, Loyalty read-only, Consent with record/withdraw), new/edit dialog with consent checkbox, merge dialog, export CSV, DSR export and erase; client-core `customers` module (keys `customers.list|stats|detail|orders|consents|duplicates`) | A STAFF/M+/ACCT role matrix with no visible 403; search finds `9876543210` and `+91 98765 43210`; erase → not findable, orders intact; consent history round-trips; no envelope match in any fixture |
| **B. Loyalty and coupons** | BE-CUS-01, -02, -03, -04, -05, -19, -20, -21 (**after Inventory B merges**), -22, -24, -25, -27, -28, -31, -32, -33, -34 (loyalty, coupons), -38 (summary), -39, -44, -45, -46, -47, -48; migration `loyalty_coupons` | POS: points line, Redeem sheet, Coupon row; `/loyalty` (overview, tiers, promotions); Settings → Loyalty redemption caps; `/coupons` list, builder, detail with redemptions; profile Loyalty section with Adjust and Referral | §8 and §9 rows reproduce in specs; double-tap redeem → one row; split example → ₹800 total; cancel restores points and coupon use in the same transaction |
| **C. Campaigns and segments** | BE-CUS-06 (enforced at send), -07, -08, -26, -34 (campaigns), -40, -42, -45 (preview); migration `campaigns_dispatch`; Settings → Campaigns DTO | `/campaigns` list, composer (audience breakdown, message with footer preview, review & send with cost line), detail with polling; `/campaigns/segments`; `/unsubscribe/[token]` | PRD 10 §12 release criteria: 2 of 3 consented → 2 emails; double send + retry → 2 rows; unsubscribe → excluded next send; scheduled fires once |

### 12.1 Unit and component
- **API (pure, `src/lib/customers` and `src/lib/loyalty`):**
  - `resolveCustomerPhone`;
  - the redemption cap and value (Decimal);
  - `computeEarnPoints` with tier and promotion;
  - the reversal fraction;
  - consent transition rules;
  - send eligibility (window, frequency, daily cap) in the business tz;
  - the unsubscribe token sign/verify.
- **client-core:**
  - `formatPoints`, `maskPhone`, `maskEmail` and `isCiphertextEnvelope`.
  - `normalizeIndianPhone`, sharing test vectors with the API (the JSON fixture lives in `packages/domain`).
  - Query keys.
  - Invalidation rules:
    - customer write → `customers.*`;
    - consent write → `customers.detail`, `customers.stats`;
    - redemption → `orders.detail`, `customers.loyalty`;
    - coupon write → `coupons.*`.
- **ui:**
  - Reuse `FigureStrip`, `PeriodStepper`, `LedgerTable` and `StatusTimeline`.
  - Add `ConsentRow` (dot + word + source/date), `RuleSummary` (the words rail for coupons and promotions), `AudienceBreakdown` (a `BarList` of exclusions) and `PointsStepper` (48 px).
  - Each new component gets a story, a unit test and an axe test.
- **domain:**
  - Consent channels, states and sources;
  - loyalty transaction types;
  - coupon types and release reasons;
  - campaign statuses;
  - error codes;
  - permissions;
  - nav/feature routes.
  - A parity test that the API enums equal the domain's.
- **web lint/test:**
  - no `reduce(` over money or points;
  - no PII-named params in `goto`/`URLSearchParams` (`phone`, `email`, `search` in `routes/**/customers/**`);
  - no `isPending ||` chains across queries (grep test).

### 12.2 API
- Each BE-CUS row has its spec.
- Concurrency specs run on a real Postgres:
  - two redeems of the last points;
  - two campaign sends;
  - merge vs a new order on the duplicate;
  - erase of an owner with many customers.
- Every PII-path spec runs **with encryption on**, because most defects here are invisible with it off.
- Auditor passes per §7.

### 12.3 E2E (Playwright, seeded users per role)
- **Customers:**
  - STAFF list is masked; opening a profile shows the full phone; no Export/Erase/Merge.
  - M+ records consent and the history shows it.
  - Merge two duplicates; erase one customer.
- **POS (B):**
  - Attach a customer, redeem 500 pts, complete, refund half: the profile history shows redeem, earn, partial reverse and release.
  - Apply a coupon, then try a manual discount: refused.
- **Coupons (B):** builder summary rail; uses counter; archive.
- **Campaigns (C):**
  - Audience breakdown; send to 3 (2 consented); double click → 2 recipient rows.
  - The unsubscribe page works anonymously; the next send excludes that customer.
  - Schedule at 22:00 is refused.
- **Storage scan:** after a CRM session, nothing in localStorage, IndexedDB or Cache Storage contains a phone or email.
- **a11y:** axe is clean on every screen, sheet and dialog; compose and send work keyboard-only.

### 12.4 Screenshots: 375 × 812, 768 × 1024, 1024 × 768, 1280 × 800; light and dark each
Saved to `docs/frontend/design/screens/customers/` by `apps/web/tests/screens/customers.shots.ts` (the same harness as finance, inventory and settings).

| Shot | 375 | 768 | 1024 | 1280 |
|---|---|---|---|---|
| cu01 Customers list, manager: strip, filters, table, duplicates hint | ✓ | ✓ | ✓ | ✓ |
| cu02 Customers list, STAFF (masked contact, no Export) | ✓ | | ✓ | |
| cu03 Search: exact-match hint and no-match state | ✓ | | | ✓ |
| cu04 Profile sheet: Overview + Orders | ✓ | ✓ | ✓ | ✓ |
| cu05 Profile: Consent section with history; Record consent dialog with notice | ✓ | ✓ | | ✓ |
| cu06 New / edit customer dialog (consent checkbox M+, phone error, GSTIN) | ✓ | ✓ | | ✓ |
| cu07 Merge dialog: pick, compare (consent most-restrictive), confirm | ✓ | ✓ | | ✓ |
| cu08 Erase dialog (typed name) and erased-customer row | ✓ | | | ✓ |
| cu09 Profile: Loyalty section (points, tier progress, expiring, ledger, Adjust) | ✓ | ✓ | | ✓ |
| cu10 POS: customer on bill, Redeem sheet with cap, coupon row, locked-discount notice | | ✓ | ✓ | ✓ |
| cu11 Loyalty overview: strip, earned vs redeemed bars, members by tier | ✓ | ✓ | ✓ | ✓ |
| cu12 Loyalty tiers table + promotions list and create dialog | ✓ | ✓ | | ✓ |
| cu13 Settings → Loyalty with redemption caps | ✓ | | | ✓ |
| cu14 Coupons list with status tabs | ✓ | ✓ | ✓ | ✓ |
| cu15 Coupon builder with summary rail; detail with redemptions ledger | ✓ | ✓ | | ✓ |
| cu16 Segments list + builder sheet with live count and masked preview | ✓ | ✓ | | ✓ |
| cu17 Campaign composer: audience breakdown, message + footer preview | ✓ | ✓ | ✓ | ✓ |
| cu18 Campaign review & send: schedule in business tz, cost line, confirm | ✓ | ✓ | | ✓ |
| cu19 Campaign detail: sending (polling) and sent with failures | ✓ | | ✓ | ✓ |
| cu20 Unsubscribe page: confirm, done, already, invalid | ✓ | ✓ | | |
| cu21 States: loading, error, forbidden (ACCT), feature off (loyalty/coupons/campaigns), grace read-only, empty | ✓ | | | ✓ |

---

## 13. Sequencing with Inventory B (`feat/inventory-variance-api`, in progress)

Inventory phase B (counts, variance, wastage, **refund restock**) is changing these shared files now. Its diff vs `dev` touches `order/order.service.ts` (new `repointStockRows` near `:354`, calls in merge `:3359` and split `:3596`), `payment/payment.service.ts` (refund DTO `restock`, `refundFingerprint` `:143`, `processRefund` and refund settlement `:1051-1191`, `:1335-1432`, `:1662`), `notification/notification.module.ts` (inventory listener), `mcp/mcp-context.factory.ts`, `packages/domain/src/errors.ts`, the generated contract/validation/capabilities, `prisma/schema.prisma` and migration `20261015100000_inventory_counts`.

| Shared file / area | Inventory B | Customers | Rule |
|---|---|---|---|
| `payment/payment.service.ts` refund paths (`processRefund`, settlement) | restock planned and posted inside the refund tx | **B:** BE-CUS-21 pro-rata earn reversal + redemption release in the same refund-settled tx | **Customers B lands after Inventory B merges** and calls its reversal next to `postRestock`; one refund transaction, two side-effects. |
| `order/order.service.ts` split (`:3513-3528` / `:3596`) and merge (`:3359`) | `repointStockRows` in both | **B:** BE-CUS-04 split discount fix (a one-liner in the same function); coupon stays on the source | Rebase on Inventory B; if B slips, ship the BE-CUS-04 one-liner in A after Inventory B merges (it's adjacent, not overlapping). |
| `order/order.service.ts` `updateOrderStatus` (`:2428-2450`), cancel paths, `applyDiscount` (`:3685`), create/price | inventory reconcile calls already merged (phase A) | **B:** earn, reverse, coupon release in the status tx; redemption and coupon on create/apply | Low textual conflict; Customers B rebases on whatever is on `dev`. |
| `order/order.service.ts:619-632` (place of supply) | none | **A:** BE-CUS-09 decrypt | Independent; A can merge before or after Inventory B. |
| `prisma/schema.prisma` + `prisma/migrations/` | `20261015100000_inventory_counts` | A `customers_core`, B `loyalty_coupons`, C `campaigns_dispatch` | Stamp after the latest on `dev`; whoever merges second re-stamps and re-runs generate / `db execute` / `migrate resolve` locally. |
| `packages/domain/src/{errors,roles,feature-registry,nav}.ts`, `packages/contract`, `packages/validation`, capabilities JSON | new inventory codes, regenerated contract | new codes, permissions, `coupons`/`campaigns` slugs, nav features | Regenerate after rebasing; never hand-merge generated files. ACCOUNTANT array edits (Finance BE-FIN-17, Inventory) merge by hand with all parity tests passing. |
| `notification/notification.module.ts`, `mcp/mcp-context.factory.ts`, `mcp/mcp-scopes.ts` | inventory listener, context fields | A: log masking (BE-CUS-29); MCP permission checks and `SCOPE_FEATURES` (BE-CUS-16, -25) | Small, additive; rebase. |
| `apps/web/src/lib/orders/detail/RefundDialog.svelte` | "Return to stock" rows (Inventory B web) | B web: a "Points: −50 earned, +250 returned" preview line | After Inventory B web. |
| `packages/ui` (`FigureStrip`, `PeriodStepper`, `LedgerTable`, `StatusTimeline`, charts) | reused | reused + new `ConsentRow`, `RuleSummary`, `AudienceBreakdown`, `PointsStepper` | Additive. |

### 13.1 Blockers
- **BE-CUS-12, -13, -14** block phase A's web PR: search, dedupe and erase can't be shown working until the phone path is normalised and erasure commits.
- **BE-CUS-01, -05, -20** block the POS redemption and loyalty screens. **BE-CUS-21 waits for Inventory B.**
- **BE-CUS-07, -08** block the Send button. Until C, Campaigns stays hidden behind the `campaigns` feature (off), so no stub send is reachable (GAPS-40).
- **BE-CUS-09, -10, -16** are security and tax fixes and ship in A regardless of UI.

Sources: [DPDP Rules r.3](https://www.dpdpa.com/dpdparules/rule3.html) · [SCC Online on DPDP consent](https://www.scconline.com/blog/post/2026/04/10/consent-governance-dpdp-act-most-misread-obligation/) · [Consent for WhatsApp/SMS/email under DPDP](https://protectcomply.com/blog/dpdp-consent-whatsapp-sms-email-marketing/) · [Telerivet TRAI DLT/TCCCPR guide](https://www.telerivet.com/blog/india-sms-compliance-trai-dlt-registration-and-tcccpr-guide) · [Message Central India SMS rules](https://www.messagecentral.com/sms-guideline/india) · [Petpooja loyalty](https://www.petpooja.com/poss/restaurant-loyalty-program) · [Petpooja loyalty guide](https://blog.petpooja.com/industry-business-guides/restaurant-loyalty-program-guide-indian-owners/) · [Reelo product update](https://reelo.io/blog/product-update-new-features-to-boost-your-customer-engagement) · [Reelo points vs cashback](https://reelo.io/blog/points-vs-cashback-vs-tiered-loyalty-which-reward-works-best)
