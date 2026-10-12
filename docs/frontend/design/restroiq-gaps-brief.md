# Closing the RestroIQ gaps: WhatsApp daily summary, call waiter, Swiggy & Zomato (research and design brief)

- **Status:** plan, docs only. No app code changes in this PR. Date: 2026-10-12.
- **Why:** the user reviewed RestroIQ ([restroiq.com](https://restroiq.com)). RestroIQ sells:
  - Swiggy/Zomato orders inside the POS;
  - a WhatsApp daily sales report;
  - "Waiter Calls";
  - Windows, macOS, Android and iOS apps.

  The user's call (2026-10-12): **"Yes we need these things."** The apps are covered by `tauri-offline-brief.md` (branch `docs/tauri-offline-brief`) and `pwa-brief.md`. This brief covers the other three.
- **What RestroIQ actually sells** (from its site, 2026-10-12):
  - Its homepage FAQ says ₹499/mo. Its pricing page says "from ₹2,999/year", in three tiers:
    - **Lite ₹2,999/yr:** POS, KDS, QR ordering, WhatsApp billing.
    - **Growth ₹5,999/yr:** adds Zomato/Swiggy ("yearly plan only"), inventory and payment integrations.
    - **Pro ₹9,999/yr:** adds multi-outlet, WhatsApp promos and billing under your own brand name, low-stock alerts and a rider app.

    Sources: [restroiq.com](https://restroiq.com/), [restroiq.com/pricing](https://restroiq.com/pricing). The plan cards load client-side, so the tier prices come from the search index.
  - It claims "direct integration" with the aggregators but doesn't say whether that's native or through middleware.
  - The WhatsApp report is "yesterday's revenue and sales insights" every morning. Its contents and the provider aren't documented.
  - "Waiter Calls" is a line in its feature list. It isn't documented as coming from the guest QR.
  - No offline mode is mentioned. Its apps are on [restroiq.com/downloads](https://restroiq.com/downloads).
  - Don't confuse it with "RestroIQ AI" (restroiqai.com), a different company.
- **Our ladder** (plans v2, `pricing-v2-razorpay`): Free (300 bills/mo, 2 users, KOT) · Starter ₹299 · Growth ₹699 · Pro ₹1,199 · Enterprise, all +18% GST, with no bill caps on paid plans. Feature tiers come from `packages/domain/src/feature-registry.ts`: Starter has QR ordering; Growth has inventory, loyalty, KDS and delivery; Pro has campaigns and the assistant.
- **Rules that don't bend:**
  - STAFF never see money totals (`fix/staff-money-visibility`). Anything that carries sales, payment splits or cash variance goes to owners and managers only, and is checked on the server.
  - Tenant isolation: every query filters on `restaurantId`, and every new public route is keyed by slug plus table token, never by an id the client picked.
  - UI: `packages/ui` primitives only, Solar icons through `<Icon>`, semantic tokens, minimal cards (rows and dividers), and dialogs that become bottom drawers on tablets (#155).
  - Money comes from the server only. Aggregator orders are money-path changes, so they need unit tests, server-side totals, and side-effects inside the order transaction.
- **Read for this brief:** `CLAUDE.md`; `qr-ordering-simple-brief.md`; `pwa-brief.md` §3 B and §6 (push events E1–E5); `billing-razorpay-brief.md` §1.4 and D3 (s.9(5) exposure); `online-ordering-brief.md`; `wip/delivery-brief:docs/frontend/design/delivery-brief.md` (our own riders, which is different from aggregator riders, see §3.6).
- **Code read:**
  - API: `apps/api/src/modules/receipt/whatsapp/whatsapp.provider.ts`, `notification/**`, `customer-order/qr-order-guard.ts`, `customer-order.controller.ts`, `order/order.gateway.ts`, `analytics/sales-rollup.service.ts`, `lib/locks/distributed-lock.ts`.
  - Schema: `SalesDaily*`, `CashDrawerSession`, `NotificationLog`, `QrBlock`, `Table`, `CustomerConsent`.
  - Web: `apps/web/src/lib/orders/approvals.svelte.ts` and `ApprovalAlerts`, `routes/(store)/order/**`.

Sources are linked inline. Prices come from vendor pages where they could be fetched; otherwise from third-party audits, marked **(indicative)**. "Not documented" means nothing public turned up.

---

## 0. Summary

| Feature | Recommendation | Running cost to us | Tier | When |
|---|---|---|---|---|
| **1. WhatsApp daily summary** | **Meta WhatsApp Cloud API, direct**, from one platform-owned WhatsApp Business Account (WABA) with a verified "ocopus" sender. Utility templates only. MSG91 is the fallback if we don't want to run Meta ourselves. | ₹0.115 + GST per message → about **₹10–35 per business per month** (1–3 recipients × 30 days) | **Starter and up** (Free gets the same summary by email) | **Pre-launch** (phase A) |
| **2. Call waiter** | Our own service-request channel on the table QR: three buttons (Call waiter, Bring the bill, Water), one open request per type per table, a toast with a chime plus a bell on the table tile for staff, and **On my way → Done**. Web push joins when PWA phase B ships. | None | Wherever **QR ordering** is on (Starter and up) | **Pre-launch** (phase A); push in phase B |
| **3. Swiggy & Zomato** | **Through a middleware partner (UrbanPiper first)**, not direct. Phase A at launch is a **manual "aggregator order" entry** on the POS (source, aggregator order id, no GST on the food line under s.9(5)) plus reconciliation fields. Phase B is the UrbanPiper integration for order relay, accept, food ready, store on/off and stock sync. Direct Swiggy/Zomato APIs only after we're a listed partner. | UrbanPiper's per-outlet fee, **passed through** (indicative, see §3.3) | Phase A on every plan; phase B **Growth and up**, sold as a paid add-on | Phase A pre-launch; phase B post-launch (needs a partner agreement) |

Recommended order: **call waiter (A) → WhatsApp summary (A) → aggregator manual entry (A)** before launch; then push for calls, WhatsApp bills and pickup alerts, and the UrbanPiper integration after launch. See §4.

---

## 1. WhatsApp daily summary for owners

### 1.1 User value

The owner doesn't open the dashboard every morning, but does open WhatsApp. One message at 9 am says how yesterday went: sales, orders, the top dishes, how the money came in, whether the cash drawer was short, and what's running out. RestroIQ sells exactly this. Petpooja and others send day-end reports by SMS, email or WhatsApp too, so Indian owners expect it.

### 1.2 What exists today

| Piece | State | Where |
|---|---|---|
| WhatsApp send | **Twilio, free-form `body`.** Used only for "send receipt on WhatsApp". Business-initiated free-form messages fail outside the 24 h customer service window (Twilio error 63016), so this path can't send a daily summary. It works only in the Twilio sandbox, or right after the customer has messaged us. | `receipt/whatsapp/whatsapp.provider.ts`, `receipt-delivery.service.ts` |
| SMS | Twilio, queued (`sms` BullMQ queue) with a `notification_logs` row. Online-order status SMS is the only caller. **Sending to Indian numbers needs TRAI DLT registration (entity, header, templates).** Nothing in the repo shows we have it, so check before relying on it. | `notification/notification.service.ts`, `order-notification.listener.ts` |
| Daily figures | **The sales rollup already has them.** `SalesDaily` (per business day, currency and source: invoice count and value, tax, discounts, credit notes, orders placed and cancelled), `SalesDailyItem` (item quantity and value), and `SalesDailyDay` (which days are computed, on which timezone). A cron runs every 15 s, with a repair job every hour. | `analytics/sales-rollup.service.ts`, `schema.prisma` ~L1784 |
| Payment split | Not in the rollup. Read from `payments` for the business day. The analytics reports already do this. | analytics reports service |
| Cash variance | `CashDrawerSession.difference` on sessions closed that day | `cash-drawer` |
| Low stock | `catalog_stock_state.state` in `ok · low · out` | `@ocopus/domain` `CATALOG_STOCK_STATES` |
| Cron safety | `@CronLock` (Redis) so one instance runs a job | `lib/locks/distributed-lock.ts` |
| Consent | `CustomerConsent` is for marketing to end customers. Its channel column already allows `whatsapp`. It's not used for owners. | `schema.prisma` ~L739 |

### 1.3 Research: providers for India (October 2026)

#### 1.3.1 Meta's model

- **Pricing.** Since 1 July 2025 Meta charges **per delivered template message**, priced by category and by the recipient's country ([Meta pricing](https://developers.facebook.com/docs/whatsapp/pricing)).
  - India rates, ex-GST, from BSPs quoting Meta's INR rate card **(indicative)**: marketing about **₹0.86**, utility **₹0.115**, authentication **₹0.115** ([MyOperator](https://myoperator.com/blog/whatsapp-business-api-pricing-india-2026), [digitaltoolbox](https://digitaltoolbox.in/blog/whatsapp-business-api-pricing-india/)).
  - Utility and authentication get volume tiers at portfolio level from 25M messages a month, far above what we'll send.
  - Rates change only on the first day of a quarter, with a month's notice.
- **INR billing.** Live since 1 Jan 2026. Indian WABAs must move to INR by **31 Dec 2026**; non-INR WABAs stop delivering on 1 Jan 2027 ([Meta pricing](https://developers.facebook.com/docs/whatsapp/pricing)). A new WABA should start in INR.
- **The 24 h window (unresolved).** Meta's page still says utility templates are free inside an open customer service window. Several BSPs say Meta began charging for them on **1 Oct 2026** ([Wati](https://www.wati.io/en/blog/whatsapp-service-message-pricing/), [Zendesk](https://support.zendesk.com/hc/en-us/articles/11113277351322-Announcing-upcoming-changes-to-WhatsApp-Business-messaging-pricing)). The daily summary is sent outside any window, so it's always paid. **Budget every utility message as paid.**
- **Template categories.** Since 9 Apr 2025 Meta re-categorises at creation: a "utility" template that reads as promotional is approved as **marketing**, at 7.5× the price. After approval Meta can switch a template to marketing with one day's notice ([Meta categorization](https://developers.facebook.com/documentation/business-messaging/whatsapp/templates/template-categorization)). **The summary and bill templates must carry no upsell, offer or "upgrade" button.** Approval usually takes about 24 h; that comes from third parties, and there's no official SLA.
- **Opt-in.** The WhatsApp Business Messaging Policy requires the recipient's number plus an opt-in that says they'll get messages from you on WhatsApp. How you collect it is up to you, and opt-outs must be honoured whether they come on or off WhatsApp ([policy](https://whatsappbusiness.com/policy/)).
- **Messaging limits.** Since 7 Oct 2025 the limit is **per business portfolio**, not per number. The tiers count unique users per rolling 24 h: 250 → 2K → 10K → 100K → unlimited. A limit scales up after 7 days of using half of it, and quality drops no longer lower it ([8x8](https://cpaas.8x8.com/en/blog/important-update-whatsapp-messaging-limits-changing-october-7-2025/), [Gallabox](https://gallabox.com/whatsapp-business-pricing-october-2025-update)).
  - What this means for us: one platform sender at 5,000 businesses × 3 recipients is 15K unique users a day. That needs the 100K tier, which takes a few weeks of ramp. **Plan the rollout as a ramp** (§1.10 risk R1).
- **Throughput.** 80 messages per second per number by default. Separately, about **one message per 6 s to the same user** (error 131056) ([Meta throughput](https://developers.facebook.com/documentation/business-messaging/whatsapp/throughput)). That's irrelevant for a daily summary but rules WhatsApp out for KOT bursts (§1.9).
- **Per-business numbers.** A Tech Provider uses **Embedded Signup** so each business connects its own number and pays Meta itself. **v2 and v3 are deprecated on 15 Oct 2026, so build on v4** ([Meta Embedded Signup](https://developers.facebook.com/documentation/business-messaging/whatsapp/embedded-signup/overview/)). Only Solution Partners (BSPs) extend credit; a Tech Provider paired with a BSP can have the BSP bill its customers.

#### 1.3.2 Providers compared

| Route | India utility price per message (ex-GST) | Platform fee | Multi-tenant / ISV | Fit |
|---|---|---|---|---|
| **Meta Cloud API, direct** | **₹0.115** (Meta) | none | Embedded Signup v4 as a Tech Provider when we want per-business numbers | **Cheapest. We send templates only, and we already run queues, webhooks and logs.** |
| MSG91 | Meta price, **no markup** | ₹500 per number per month ([MSG91](https://msg91.com/guide/whatsapp-pricing-update-2026-and-save-with-msg91)) | API yes; ISV/Embedded Signup not documented | Good fallback for one platform number. Also our likely DLT SMS vendor (§1.9). |
| Gupshup | about ₹0.20 (Meta + about $0.001, charged both ways) **(indicative)** ([codingclave](https://codingclave.com/blog/gupshup-whatsapp-pricing-india-2026)) | self-serve none | **Best ISV tooling found**: partner portal, one app per customer, onboarding API with an embedded signup link; needs Tech Provider status plus a joint Solution ID ([partner docs](https://partner-docs.gupshup.io/docs/onboarding-apis)) | Pick this for phase C (per-business numbers) if we don't want to run Embedded Signup ourselves |
| AiSensy | ₹0.145 ([pricing](https://aisensy.com/pricing)) | ₹1,500–3,200/mo | Partner tiers, white-label, Direct API | Built for marketing teams |
| Interakt | about ₹0.15–0.16 **(indicative)** | about ₹2,799–3,799/mo | ISV dashboard; public partner API not documented | Inbox product, not an API backbone |
| Wati | about ₹0.15 **(indicative)** | ₹2,999+/mo | Built for single businesses | Inbox product |
| Twilio (today) | Meta + **$0.005** per message in and out, about ₹0.44, roughly 4× Meta; USD, reverse-charge GST ([Twilio](https://www.twilio.com/en-us/whatsapp/pricing)) | none | Strong Tech Provider tooling | Too expensive at our price points, and the current code path is free-form |

#### 1.3.3 Who pays

Owner summaries are **our service to our customer**, so they come **from our number, and we pay**. At ₹0.115 + 18% GST ≈ **₹0.136 per message**, 3 recipients × 30 days is ≈ **₹12 a month per business**. That fits inside Starter (₹299). For a fleet of 5,000 businesses that's about ₹52k + GST a month. Customer-facing messages (bills, pickup) are different; see §1.9.

#### 1.3.4 DPDP

- The Rules were notified on **13 Nov 2025**. The consent-manager framework starts on 13 Nov 2026, and the core duties (notice, consent, security, 72 h breach reporting, erasure) start on **13 May 2027** ([DPDP timeline](https://www.dpdpactindia.com/timeline.html)).
- **Owners and managers** are our users. They add their own number and turn the summary on, and we show a notice plus record an explicit opt-in. That covers both DPDP and Meta's policy.
- We're the data fiduciary for our users' own contact data. For customer data inside the summary, the restaurant is the fiduciary and we're its processor, which needs a DPA. **The summary carries no customer data at all**, so keep it that way.
- **CA/legal item:** confirm the notice text and that a per-recipient opt-in record with a notice version is enough (D-WA-9).

### 1.4 Recommendation

1. **Provider: Meta WhatsApp Cloud API, direct**, from one platform WABA in INR. One number, display name "ocopus", business verification done once by us.
2. Keep a **`WhatsappProvider` interface** (`sendTemplate(to, template, lang, params)`, plus a webhook parser) so MSG91 or Gupshup can be swapped in by config. **Retire the Twilio WhatsApp provider**: its free-form messages don't work for business-initiated sends.
3. **Utility templates only**, no buttons that sell. One URL button, "Open dashboard", to the app is fine as utility.
4. **Opt-in by verification.** The owner or manager adds a number and we send a WhatsApp **authentication** template with a 6-digit code. Entering the code proves ownership and records the opt-in. "Reply STOP to stop" goes in the footer, and inbound STOP is handled by the webhook.
5. **Email is the fallback channel.** The same builder renders an email for Free plans and for anyone who prefers it.

### 1.5 Scope

**In:**
- one summary per business per business day;
- recipients are members with role MANAGER and up, plus ACCOUNTANT if the owner adds them (no STAFF, by rule);
- send time per business (default 09:00 in the business timezone);
- a choice of sections;
- a preview and a "send a test now" button;
- delivery status per recipient;
- STOP handling;
- an email copy.

**Out (this pass):**
- weekly/monthly digests (Pro, later);
- outlet-group (franchise) roll-ups (later: one message across outlets);
- replies or a chat inbox;
- recipients who aren't members (a CA, a partner; D-WA-4);
- per-business sender numbers (phase C);
- any customer data.

### 1.6 The message

The template body is fixed, with variables. Meta forbids newlines inside a variable, so each line is its own variable and an empty section renders "—". Example for one business day:

```
*Apla Adda · Sat 11 Oct*
Net sales ₹48,250 (↑ 12% vs last Sat)
Orders 132 · Avg ₹366 · Cancelled 3
Top: Paneer Tikka ×38, Masala Chai ×61, Veg Biryani ×22
Paid: UPI ₹29,400 · Cash ₹14,100 · Card ₹4,750
Cash drawer: short ₹220 (closed by Ravi 11:42 pm)
Low stock: Paneer, Milk +2 more
[Open dashboard]
Reply STOP to stop these messages.
```

Rules:

- **Business day** is the business timezone's day, from `SalesDailyDay`. Send only when that day is computed after it closed. If the rollup is late (still pending at send time + 30 min), compute live with the same query the reports use.
- **Money** is in the business currency, `en-IN` grouping, net of credit notes, and matches Analytics › Sales for the same day. If there's more than one currency, show the primary one and add "+ other currencies in the app". Never sum across currencies (`currency-and-time` skill).
- **Comparison** is with the same weekday last week. It's hidden when that day had no sales.
- **Cash variance** sums `difference` over sessions closed that day. "Balanced" when 0. Name the closer only when a single session closed. Skipped when the business has no drawer sessions.
- **Low stock** needs the inventory feature (Growth). The section is hidden otherwise.
- A **quiet day** (0 orders) still sends a short "No sales recorded on Sat 11 Oct", unless the business marks that weekday as closed in opening hours, in which case nothing is sent.

Templates to register, each in `en` (`hi` later, D-WA-8):

| Name | Category | Purpose |
|---|---|---|
| `daily_summary_v1` | utility | the summary above |
| `recipient_verify_v1` | authentication | the 6-digit code |
| `summary_paused_v1` | utility | "Daily summaries for X are paused because the plan changed" (sent once) |

### 1.7 Data model and API sketch

Hand-authored migration, following the drift protocol.

```prisma
/// A WhatsApp (or email) recipient of business notifications. Phone is staff/owner
/// contact data (not the Customer domain), encrypted like push endpoints (D-B12).
model NotificationRecipient {
  id            String    @id @default(uuid())
  restaurantId  String    @map("restaurant_id")
  userId        String    @map("user_id")          // a member; role checked at send time
  channel       String                              // whatsapp | email
  addressEnc    String    @map("address_enc")       // E.164 or email, encryptField
  addressHash   String    @map("address_hash")      // SHA-256, for STOP lookups and dedupe
  status        String    @default("pending")       // pending | active | stopped | removed
  verifiedAt    DateTime? @map("verified_at")
  optInAt       DateTime? @map("opt_in_at")
  noticeVersion String?   @map("notice_version")
  stoppedAt     DateTime? @map("stopped_at")
  createdById   String    @map("created_by_id")
  createdAt     DateTime  @default(now()) @map("created_at")
  updatedAt     DateTime  @updatedAt @map("updated_at")
  @@unique([restaurantId, channel, addressHash])
  @@index([addressHash])
  @@map("notification_recipients")
}

/// One summary per business day per recipient: idempotency + delivery status.
model DailySummaryDelivery {
  id                String   @id @default(uuid())
  restaurantId      String   @map("restaurant_id")
  recipientId       String   @map("recipient_id")
  businessDay       DateTime @map("business_day") @db.Date
  status            String   @default("queued")   // queued | sent | delivered | read | failed | skipped
  providerMessageId String?  @map("provider_message_id")
  error             String?
  createdAt         DateTime @default(now()) @map("created_at")
  updatedAt         DateTime @updatedAt @map("updated_at")
  @@unique([recipientId, businessDay])
  @@index([providerMessageId])
  @@map("daily_summary_deliveries")
}
```

Settings live in `restaurants.settings.notifications.dailySummary`: `{ enabled, sendAt: "09:00", sections: ["sales","orders","top_items","payments","cash","low_stock"] }`, with `versions.notifications` bumped on save.

API (business-scoped, `@BusinessRoles(MANAGER)` floor, `@RequireBusinessFeature('daily-summary')`):

| Method | Route | Notes |
|---|---|---|
| GET/PUT | `business/:id/notifications/daily-summary` | settings |
| GET | `business/:id/notifications/recipients` | the address is masked (`+91 98•••• 3210`) |
| POST | `business/:id/notifications/recipients` | `{userId, channel, address}`. The member must be MANAGER+ or ACCOUNTANT (403 `RECIPIENT_ROLE_NOT_ALLOWED`). Sends a code. At most 5 pending, and a plan cap on active recipients (`RECIPIENT_LIMIT_REACHED`). |
| POST | `…/recipients/:rid/verify` | `{code}`. 5 tries, 10 min TTL (`RECIPIENT_CODE_INVALID`, `RECIPIENT_CODE_EXPIRED`) |
| POST | `…/recipients/:rid/resend` | throttled to 3 per hour |
| DELETE | `…/recipients/:rid` | |
| GET | `business/:id/notifications/daily-summary/preview?day=` | rendered text for a day (MANAGER+) |
| POST | `business/:id/notifications/daily-summary/test` | sends yesterday's summary to the caller's own verified number. 3 a day. |
| GET/POST | `webhook/whatsapp` | Meta verify challenge; `X-Hub-Signature-256` HMAC on the raw body (like the payment webhooks); dedupe on `WebhookEvent`; status updates → `DailySummaryDelivery`; inbound "STOP"/"UNSUBSCRIBE" → every recipient with that `addressHash` set to `stopped`, plus one reply ("You won't get daily summaries any more"), which is free inside the window the STOP opened |

Jobs:

- `DailySummaryScheduler`: `@Cron('*/5 * * * *')` + `@CronLock`. It picks businesses with `enabled`, a plan that grants `daily-summary`, and the local time at or past `sendAt` with no delivery yet for yesterday's business day.
- It enqueues one `whatsapp-send` job per active recipient (jobId `ds:<recipientId>:<day>`) after `DailySummaryBuilder` (pure, unit-tested) renders the params.
- The queue limiter is 50 per second.
- **At send time it re-checks** the member's role (still MANAGER+ or ACCOUNTANT, still a member), so a demoted or removed user stops getting money figures.

New `ERROR_CODES`: `RECIPIENT_ROLE_NOT_ALLOWED`, `RECIPIENT_LIMIT_REACHED`, `RECIPIENT_CODE_INVALID`, `RECIPIENT_CODE_EXPIRED`, `RECIPIENT_STOPPED`.

Feature registry: `daily-summary`, `planOnly`, `minimumTier: 'STARTER'`. Free gets the email digest through a separate `daily-summary-email` key (`minimumTier: 'FREE'`), or the same key with a channel check (D-WA-2).

### 1.8 UI touchpoints

**Settings › Notifications › Daily summary** (a new settings section; label/description columns with dividers, no cards):

- Row "Daily summary on WhatsApp": a `Switch`. The description reads "Yesterday's sales, orders and stock, every morning."
- Row "Send at": a `TimeInput` (15-minute steps), with the business timezone named under it.
- Row "Include": a `Checkbox` group for the sections. Low stock is disabled with "Needs Inventory (Growth)" when the plan lacks it.
- **Recipients**: plain rows, one per recipient, showing name, role, masked number, and a status badge in words (Waiting for code · Active · Stopped · Failed last time). Each row has an overflow menu (Resend code, Remove).
- "Add recipient" opens a `Sheet` (a bottom drawer on tablets) with these steps:
  - pick a member (a `Combobox` of MANAGER+ and ACCOUNTANT members only);
  - enter their number (`Input`, +91 default, prefilled from the account phone when there is one);
  - read the notice line ("We'll send daily business summaries to this number on WhatsApp. Reply STOP any time.");
  - "Send code";
  - a 6-digit code `Input`;
  - "Verify".
- Buttons "Preview" (opens a `Dialog` that renders the message in a phone-like plain block, with no WhatsApp branding) and "Send me a test".
- Plan gating: on Free the switch is replaced by an upgrade line ("WhatsApp summaries are on Starter and up. You get this summary by email."), plus an email toggle.
- Icons: `chat-round-dots` (WhatsApp row), `bell` (section), `user-plus`, `letter` (email). All are Solar, added to the registry if missing.
- STAFF never see this section (the server returns 403, and the nav entry is hidden by `can()`).

**Account › Notifications**: "Daily summaries you receive", one row per business with a Stop control (the same `stopped` state).

### 1.9 Reusing the channel later

| Use | Template | Recipient | Who pays | Notes |
|---|---|---|---|---|
| **Bill / e-receipt on WhatsApp** (phase B) | `bill_v1`, utility. Document header (PDF from `PdfService`) or URL button to a hosted bill. "Your bill from {{business}}: ₹{{amount}}". | Diner who gave a number at the POS / QR checkout and ticked "Send my bill on WhatsApp" | **Us, against a monthly allowance per plan** (e.g. Starter 200, Growth 1,000, Pro 3,000), then blocked or a top-up (D-WA-6) | Replaces the Twilio free-form path in `receipt-delivery.service.ts`. The opt-in tick is recorded as a `CustomerConsent` row with `channel: whatsapp, purpose: transactional`, encrypted per the `Customer` path (**don't** put a plaintext phone into logs; `NotificationLog.recipient` stays masked). The PDF URL is a short-lived signed link. **No offers in the template**, or it becomes marketing. |
| **Ready for pickup / order status** (phase B, the pending "ready-to-serve pickup" item) | `order_ready_v1`, utility: "Order #41 from {{business}} is ready at the counter." | Takeaway / online customer with a phone on the order | Us, same allowance | **Cheaper than SMS** (₹0.115 vs ₹0.15–0.25 per SMS plus DLT overhead). WhatsApp is first and SMS the fallback only when WhatsApp fails with "not a WhatsApp user". Move `OrderNotificationListener` onto a channel selector. |
| SMS fallback | DLT template | same | us | Needs **our own DLT entity registration** (about ₹5,900 incl. GST on Jio/Airtel/Vi), a header (`-T` suffix since May 2025), templates (24–72 h) and whitelisted URLs ([MessageCentral](https://www.messagecentral.com/sms-guideline/india)). Via MSG91 at about ₹0.15–0.25 per SMS **(indicative)**. **Legal item:** who is the DLT principal entity, us or each restaurant (D-WA-7). |
| **KOT / new-order alerts to staff** | — | — | — | **No.** The pair rate limit (one message per 6 s per user), the cost per alert and the noise are wrong for a busy service. This is web push (PWA phase B, E1–E3) plus the in-app toast. Only optional: a **"no one accepted the online order in 5 min"** WhatsApp to the owner (utility, at most 3 a day), post-launch. |
| **Per-business sender** (phase C) | same templates | — | **The business pays Meta** | Embedded Signup v4 as a Tech Provider (or Gupshup's partner onboarding) lets a business send bills from its own number with its own name, and pay Meta directly. Only when owners ask for it. |
| Marketing campaigns | marketing templates | opted-in customers | the business | Belongs to Campaigns (Pro), with its own consent (`purpose: marketing`). Out of scope here. |

### 1.10 Phased plan

| ID | Item | Size |
|---|---|---|
| **Phase A: owner summary (pre-launch)** | | |
| WA-01 | **Ops, not code:** Meta Business verification, WABA in INR, number and display name, register 3 templates. Do this first; verification time isn't documented. | S (calendar time) |
| WA-02 | `WhatsappProvider` interface + `MetaCloudWhatsappProvider` (`sendTemplate`, error mapping, zod env `WHATSAPP_PHONE_NUMBER_ID`, `WHATSAPP_ACCESS_TOKEN`, `WHATSAPP_APP_SECRET`, `WHATSAPP_VERIFY_TOKEN`); a fake provider for dev and e2e | S |
| WA-03 | Migration + models `NotificationRecipient`, `DailySummaryDelivery`; recipients API with verification, role checks, plan caps, masking; `ERROR_CODES` | M |
| WA-04 | `webhook/whatsapp`: raw body HMAC, verify challenge, `WebhookEvent` dedupe, status updates, STOP | S |
| WA-05 | `DailySummaryBuilder` (pure): rollup + payments + drawer + stock → params, per-currency, quiet-day and closed-day rules, a comparison line; unit tests including a STAFF-demoted recipient being skipped | M |
| WA-06 | Scheduler + `whatsapp-send` queue, idempotent per recipient/day, re-check role at send, email rendering via `MailService` for Free / email recipients | S |
| WA-07 | Feature registry `daily-summary` (Starter) and domain parity test; contract regen | XS |
| WA-08 | Web: Settings › Notifications › Daily summary (section, recipients sheet with code step, preview dialog, test), Account › Notifications stop rows; all states, light/dark, 375/768/1440 | M |
| WA-09 | Retire the Twilio WhatsApp provider (receipt send falls back to email until phase B) | XS |
| **Phase B: customer channel (post-launch)** | | |
| WA-10 | `bill_v1` + receipt send on WhatsApp via templates; "Send my bill on WhatsApp" opt-in at POS and QR checkout; transactional consent rows; signed bill links | M |
| WA-11 | `order_ready_v1` for takeaway/online "ready"; channel selector in `OrderNotificationListener`; SMS fallback via MSG91 + DLT | M |
| WA-12 | Monthly allowance per plan, usage meter on Settings › Billing, a hard stop at the cap with an owner notice | S |
| **Phase C: own number (on demand)** | | |
| WA-13 | Tech Provider + Embedded Signup v4 (or Gupshup partner onboarding); per-business WABA credentials encrypted; the sender chosen per business | L |

**Effort:** phase A is about 5–6 agent-days plus Meta's verification calendar time. Phase B is about 4 days and phase C about 4–5 days.

### 1.11 Risks

| # | Risk | Mitigation |
|---|---|---|
| R1 | **Portfolio messaging limit** starts at 250–2K unique users/day; a big launch day could exceed it | Verify early (WA-01). Enable businesses in waves. Overflow falls back to email for the day, and the delivery row is marked `skipped: limit`. |
| R2 | Template re-categorised as marketing (7.5× price) | No promotional words or buttons; keep `utility` wording plain; monitor the template status webhook and alert ops. |
| R3 | Business verification or display name rejected or slow | Start now; MSG91 as a fallback sender (it still needs a verified business). |
| R4 | Money figures reaching someone who shouldn't see them (a demoted manager, a removed member, a shared phone) | Re-check role and membership at send; verification code to the number; STOP; the owner sees every recipient. |
| R5 | Figures disagree with the dashboard | One builder reads the same rollup the reports read; a unit test asserts parity for a fixture day. |
| R6 | 24 h-window pricing change (Oct 2026) | Already budgeted as paid. |
| R7 | DPDP duties from May 2027 | Notice version and opt-in time per recipient; erasure removes recipients with the user. |
| R8 | Meta outage | The job retries 3× with backoff, then sends email that day. |

### 1.12 Decisions for the user

| # | Decision | Default |
|---|---|---|
| D-WA-1 | Provider | **Meta Cloud API direct**, one platform number; MSG91 as fallback. **default — confirm** |
| D-WA-2 | Tier | **Starter and up** for WhatsApp; Free gets the email digest. Recipient caps: Starter 2, Growth 5, Pro 10, Enterprise custom. **default — confirm (product)** |
| D-WA-3 | Who may receive | Members with role MANAGER and up, plus ACCOUNTANT; never STAFF. **default — confirm** |
| D-WA-4 | Non-member recipients (a CA, a partner) | **No** at launch; add them as ACCOUNTANT members instead. **default — confirm** |
| D-WA-5 | Default send time and sections | 09:00 local, all sections the plan has. **default — confirm** |
| D-WA-6 | Customer messages (bills, pickup): who pays | **We pay inside a monthly allowance per plan**, then stop (no wallet at launch). **default — confirm (product, pricing)** |
| D-WA-7 | SMS DLT principal entity | **ocopus** registers once and sends under one transactional header, with restaurant names in the variables. **confirm (legal)** |
| D-WA-8 | Languages | English first; Hindi template in phase B. **default — confirm** |
| D-WA-9 | Notice and consent wording, DPA with businesses for customer-facing sends | **CA/legal** to draft and approve before phase B; phase A carries only our users' own data. **legal** |
| D-WA-10 | GST on our WhatsApp costs | Meta bills us in INR with GST; we claim ITC. No separate charge to businesses inside the allowance. **confirm (CA)** |

---

## 2. Call waiter from the QR table page

### 2.1 User value

A guest at table 4 wants the bill, water, or someone to come over, and doesn't want to wave. One tap on the table QR page tells the floor. Staff see which table and what for, tap **On my way**, and the guest sees it's handled. RestroIQ sells this. Petpooja sells a hardware bell instead. Global products build it as a separate service-request channel (see §2.3). The owner gets response times.

### 2.2 How QR ordering works today (what we keep)

- **Guest:** `/order/:slug/:table?t=…` (`routes/(store)/order/[slug]/[table]`) → `GET public/order/:slug?table=&t=` checks the table token, pause, seated (when on) and PIN.
  - Place goes through `assertNotBlockedOrPaused` (`QrBlock` by device/phone hash, `Table.qrPausedAt`), `assertQrLimits` (2 pending per table, 6/h per device and per phone, in Redis) and `countQrOrder`.
  - The device id is the `x-device-id` header from `lib/store/customer.svelte.ts`.
  - The tracker is `/order/track/:token`.
- **Staff:** `order:created`/`order:updated` on the business socket room (`order.gateway.ts`); `ApprovalAlerts` in the tenant layout plays a chime and keeps the badge count (`lib/orders/approvals.svelte.ts`). STAFF+ accept QR dine-in orders (`canDecidePendingOrder`).
- **Push** is designed (PWA brief E1–E5) but not built.

A waiter call reuses all of the guest-side checks (token, blocklist, pause, device id) and the staff-side delivery (socket room → toast + chime). It adds **no phone or name step**: calling a waiter shouldn't need a form.

### 2.3 Research

| Product | Guest requests | Staff receive on | Acknowledge | Anti-spam | Analytics |
|---|---|---|---|---|---|
| **Petpooja Wireless Calling Device** ([petpooja.com/waiter-calling](https://petpooja.com/waiter-calling)) | **Hardware** table buttons: Water, Waiter, Bill, Cancel (labels can be customised) | A POS ticket with the table number that stays until cleared; a Captain app push; a wall TV with colour-coded tickets and live timers | Captain app: tap to accept, then tap for done | The manager can mute a table from the POS | Live timer only |
| Petpooja Scan & Order ([blog](https://blog.petpooja.com/industry-business-guides/what-is-scan-and-order-qr-ordering-indian-restaurants/)) | **No call or bill button documented** | — | — | — | — |
| **QrMenum** ([qrmenum.app/en/waiter-call](https://qrmenum.app/en/waiter-call)), the best-documented one | One "Waiter call" button, dine-in only | Phone, tablet and watch alerts, only to waiters marked active, with the operator console as the fallback | Accept, then resolve. The first to accept owns it; the others see "X accepted". | Repeat calls from a table **merge into one card**; a per-device cap; stale calls auto-close; one-tap mute of a table | **Average response time** live, by week and by shift |
| MENU TIGER "Hot Actions" ([blog](https://www.menutiger.com/blog/restaurant-waiter-call-button-system)) | A list the restaurant defines (ready to order, help, clean table…) | A dashboard notification with the table | Not documented | Not documented | Not documented |
| HeyWaiter ([features](https://heywaiter.app/en/features)) | Custom buttons (Call waiter, Bill cash, Bill card…) | A Telegram bot or browser notifications, routed per staff member, button and table | Not documented | Not documented | Clicks only, no response times |
| Retekess hardware ([product](https://www.retekess.com/products/wireless-calling-pager-system-td110-watch-t114-call-button)) | Call / Pay / Cancel keys | Wristwatch pagers | Cancel key on the button | — | — |
| Toast, Square, Lightspeed, Sunday, me&u, DotPe, Swiggy Dineout, TabSquare, Waiterio | **None found.** Toast's guide tells servers to keep checking QR tables ([Toast](https://support.toasttab.com/en/article/Staff-Training-Guide-Toast-Mobile-Order-and-Pay)); Sunday pitches paying without flagging a waiter down. | | | | |

What this says:

1. **The big platforms don't do it**, in India or abroad. Petpooja sells hardware buttons instead. So a soft button on the QR page we already have is a real difference, at no hardware cost.
2. **The same three requests recur everywhere: Waiter, Bill, Water.** Custom lists exist, but they're a power feature.
3. **The good pattern** (QrMenum plus Petpooja):
   - repeat calls merge into one;
   - the first to accept owns it, visible to everyone;
   - accept, then done;
   - stale calls expire;
   - a table can be muted in one tap;
   - a live timer;
   - average response time.
4. **No product publishes a cooldown.** We choose ours (§2.5).

### 2.4 Scope

**In:**
- Three request types: `waiter`, `bill`, `water`.
- The guest's open requests and their state on the QR page.
- Staff alerts: a toast with a chime, a bell on the table tile, and a "Calls" list.
- **On my way** (acknowledge) and **Done** (resolve).
- Expiry, a per-table mute, and analytics (counts, time to acknowledge).
- Web push (E6) once PWA phase B exists.

**Out:**
- Custom request types (later, D-WC-6) and free-text notes, which would need moderation.
- Calls from the online (non-table) store.
- KDS: the kitchen doesn't serve tables, so calls don't go there.
- Hardware buttons and smartwatch apps.
- Assigning tables to waiters (we have no section/station model). Everyone on the floor sees every call; the first to tap On my way owns it.

**When it's available:** wherever the table QR page loads, when `ordering.serviceRequestsEnabled` is on. Default **on** when table QR ordering is on (D-WC-1). It also works when self-ordering is off and the QR is menu-only, because calling for the bill doesn't need ordering.

### 2.5 Flow

**Guest** (`/order/:slug/:table`, and the same control on `/order/track/:token` for a table order):

```
Header: [bell] "Call staff"  →  bottom sheet (Sheet)
   ( Call waiter )  ( Bring the bill )  ( Water )     ← three large buttons, Solar icons
Tap → POST public/order/:slug/service-requests {table, t, type}
   → the sheet closes; a quiet strip under the header: "Waiter called · 0:12"
   → staff tap On my way → strip: "Someone's on the way"
   → Done (or 10 min after acknowledging) → strip disappears
Tap the same type again while open → "Already asked. Staff have been told." (no new request)
```

- No name, no phone and no PIN prompt. The table token, device id, blocklist and pause are the gate. **If the PIN or seated check is on for ordering, it applies to calls too** (same `assertTablePin` session state and `isTableSeated`); otherwise a call needs nothing.
- **Bring the bill:** if the table has accepted orders, the strip adds "Your bill is ₹X. You can also pay here." and links the tracker's pay section (UPI / online, unchanged). The amount comes from the server (`balanceDue`) and is shown **only to the guest at that table**, as on the tracker today. Staff get the call as usual.
- The guest page polls `GET …/service-requests?table=&t=` every 5 s while a request is open (the store pages have no socket), and stops when none are open or the tab is hidden.

**Staff:**

| # | Surface | Shows |
|---|---|---|
| S1 | **Toast** (tenant layout, next to `ApprovalAlerts`; for STAFF and up, not ACCOUNTANT) | "Table 4 · Bring the bill", age, and the action **On my way**. It uses the existing approval chime (a distinct tone, D-WC-4) and respects the mute control. One toast per table: a second call from the same table updates it. |
| S2 | **Tables floor** (`/tables`) | A bell badge on the table tile with the type icon and a live age; it turns warning at 2 min. Selecting the table opens `TableDetails` with the call on top: **On my way**, **Done**, and "Mute calls 30 min" (MANAGER+). |
| S3 | **POS** | The open-call count in the POS header as an `IconButton` with a badge. It opens a `Sheet` (a bottom drawer on tablets) listing open calls as rows: table, type, age, the acknowledger's name, and the actions. |
| S4 | **Orders › Calls** (optional, D-WC-5) | The same list as a page, for a floor manager's screen. |
| S5 | **Web push E6** (phase B) | "Table 4 · Bring the bill" goes to STAFF on shift (the PWA D-B5 rule) and to managers; tag `call:<tableId>`. If nobody acknowledges in 2 min, MANAGER+ get one escalation push. No amounts in the payload. |

**Lifecycle:** `open → acknowledged → resolved`.
- `open` or `acknowledged` → `cancelled` when the guest cancels.
- `open` → `expired` after 15 min with nobody acknowledging. The expiry is logged and shown in analytics as a missed call.
- `acknowledged` → `resolved` automatically after 10 min.
- Printing the bill for that table auto-resolves an open `bill` call.

**Anti-spam** (on top of BE-OO-27/29):

| Control | Value |
|---|---|
| Valid table QR token, table not paused, device not on the `QrBlock` list | always |
| **One open request per type per table** | a partial unique index; a repeat returns the existing request (200, `deduplicated: true`) |
| Cooldown after the same type is resolved or expired at that table | 60 s (`SERVICE_REQUEST_COOLDOWN`, 429 with `retryAfter`) |
| Per-device cap | 10 an hour (Redis, the same store as QR caps) |
| Per-table cap | 20 an hour |
| Staff mute a table | 30 min (MANAGER+); guests see "Please ask a staff member" |
| Spam → block | "Mark as prank" on a call (MANAGER+) adds the device to `QrBlock` for 30 days (the same rule as rejecting a QR order as spam) |
| Route throttle | `@Throttle` 10/min per IP on the public POST |

### 2.6 Data model and API sketch

```prisma
model ServiceRequest {
  id               String    @id @default(uuid())
  restaurantId     String    @map("restaurant_id")
  tableId          String    @map("table_id")
  type             String                          // waiter | bill | water
  status           String    @default("open")      // open | acknowledged | resolved | cancelled | expired
  source           String    @default("qr")
  deviceHash       String?   @map("device_hash")
  sessionId        String?   @map("session_id")     // Table.currentSession id when seated, for per-visit stats
  acknowledgedAt   DateTime? @map("acknowledged_at")
  acknowledgedById String?   @map("acknowledged_by_id")
  resolvedAt       DateTime? @map("resolved_at")
  resolvedById     String?   @map("resolved_by_id")
  createdAt        DateTime  @default(now()) @map("created_at")
  @@index([restaurantId, status, createdAt(sort: Desc)])
  @@index([restaurantId, tableId, createdAt(sort: Desc)])
  @@map("service_requests")
}
// SQL only: CREATE UNIQUE INDEX … ON service_requests (restaurant_id, table_id, type)
//           WHERE status IN ('open','acknowledged');
// Table gets `calls_muted_until timestamptz NULL`.
```

| Method | Route | Who | Notes |
|---|---|---|---|
| POST | `public/order/:slug/service-requests` | guest | `{table, t, type}` + `x-device-id`. Errors: 403 `QR_ORDERING_BLOCKED`, 409 `TABLE_QR_PAUSED`, 409 `SERVICE_REQUESTS_OFF`, 409 `TABLE_CALLS_MUTED`, 429 `SERVICE_REQUEST_COOLDOWN` / `SERVICE_REQUEST_LIMIT`. |
| GET | `public/order/:slug/service-requests?table=&t=` | guest | That table's open/acknowledged requests: type, status, age. No staff names and no other tables. |
| POST | `public/order/:slug/service-requests/:id/cancel` | guest | Only from the same device hash |
| GET | `business/:id/service-requests?status=open,acknowledged` | STAFF+ (not ACCOUNTANT) | For the toast, POS sheet and floor |
| POST | `business/:id/service-requests/:rid/acknowledge` | STAFF+ | Conditional on `status = open` (409 `SERVICE_REQUEST_ALREADY_TAKEN` names who took it) |
| POST | `business/:id/service-requests/:rid/resolve` | STAFF+ | |
| POST | `business/:id/service-requests/:rid/spam` | MANAGER+ | Resolves the call and blocks the device |
| POST | `business/:id/tables/:tableId/calls/mute` | MANAGER+ | `{minutes: 30}`; `DELETE` unmutes |
| GET | `business/:id/analytics/service-requests?from=&to=` | MANAGER+ | Counts by type, median and p90 time to acknowledge, missed (expired) calls, by hour and table, acknowledgements by staff member |

- Socket: `service:requested` and `service:updated` on the business room, emitted after commit, with `{id, tableId, tableLabel, type, status, ackByName?, createdAt}`. That's money-free and PII-free, so it's safe for every STAFF socket.
- Gating: `@RequireBusinessFeature('qr-ordering')` (Starter). No new registry slug.
- The expiry and auto-resolve sweep runs every minute under `@CronLock('service-requests:sweep')`.
- New `ERROR_CODES`: `SERVICE_REQUESTS_OFF`, `TABLE_CALLS_MUTED`, `SERVICE_REQUEST_COOLDOWN`, `SERVICE_REQUEST_LIMIT`, `SERVICE_REQUEST_ALREADY_TAKEN`.

The settings row lives under **Settings › Payments › Table QR ordering**: "Guests can call staff from the table QR", a `Switch`.

**Analytics** goes in Analytics › Service (MANAGER+) as a small section: four numbers in a `StatStrip` (calls, median time to acknowledge, missed, busiest hour), then a plain table by table, and a row per staff member with their acknowledgement count. No money, so the access rule is just MANAGER+ and up.

**Icons** to add if missing: `bell-bing` (call), `bill-list` (bill), `cup-hot` or `waterdrop` (water), `hand-shake` (On my way), `check-circle` (Done), `bell-off` (mute).

### 2.7 Phased plan

| ID | Item | Size |
|---|---|---|
| **Phase A (pre-launch)** | | |
| WC-01 | Migration (`service_requests`, partial unique index, `tables.calls_muted_until`); `service-request` module; public create/list/cancel with the guards reused from `qr-order-guard.ts`; caps and cooldown in Redis; `ERROR_CODES`; specs for dedupe, cooldown, the mute, a blocked device, a wrong token, and cross-tenant ids | M |
| WC-02 | Staff list/acknowledge/resolve/spam/mute routes, conditional updates, socket events after commit, the sweep cron; specs per role (ACCOUNTANT 403) | S |
| WC-03 | Guest UI: header "Call staff" `IconButton` → `Sheet` with three buttons, the status strip, polling, error copy, the bill link to the tracker pay section | S |
| WC-04 | Staff UI: `ServiceCallAlerts` in the tenant layout (toast + chime + mute), the bell badge on the floor tiles and the `TableDetails` block, the POS header sheet | M |
| WC-05 | Settings switch and contract regen; e2e: scan → call → staff On my way → guest strip updates → Done | S |
| **Phase B (with PWA push)** | | |
| WC-06 | Push E6 + a 2-min escalation to managers (PWA brief §6 table, new row) | S |
| WC-07 | Analytics › Service section | S |
| **Later** | | |
| WC-08 | Custom request types per business (max 6); a printed "tap to call" table tent | S |

**Effort:** phase A is about 4 agent-days; phase B about 1.5.

### 2.8 Risks

| # | Risk | Mitigation |
|---|---|---|
| R1 | Prank calls from a photographed QR | The table token, dedupe, caps, the mute, and prank → block. Calls cost nothing but a walk, and the PIN (when on) covers remote use. |
| R2 | Alert fatigue on a busy floor | One toast per table, merged repeats, a distinct chime, the mute. Expired calls show in analytics, so the owner sees missed service. |
| R3 | A guest on a stale tab sees "On the way" forever | Auto-resolve 10 min after acknowledging; the strip hides when the request closes. |
| R4 | No push until PWA phase B: a waiter with the app closed misses calls | Launch with toast + floor badge + POS badge on the devices that are open. Push follows. This is called out in the release notes. |
| R5 | The bill amount reaches someone else | It's shown only on that table's guest page (as the tracker already does) and never in the socket payload. |

### 2.9 Decisions for the user

| # | Decision | Default |
|---|---|---|
| D-WC-1 | On by default when table QR ordering is on | **Yes**, with a switch to turn it off. **default — confirm** |
| D-WC-2 | Request types at launch | **Call waiter, Bring the bill, Water.** **default — confirm** |
| D-WC-3 | Who can acknowledge | STAFF and up (not ACCOUNTANT); mute and prank need MANAGER+. **default — confirm** |
| D-WC-4 | Sound | A distinct short chime, separate from the new-order chime, sharing its mute. **default — confirm** |
| D-WC-5 | A separate Orders › Calls page | **No** at launch (toast + floor + POS sheet are enough). **default — confirm** |
| D-WC-6 | Custom request types | Later (WC-08). **default — confirm** |
| D-WC-7 | Timers | Cooldown 60 s; expire unacknowledged after 15 min; auto-resolve 10 min after On my way; the floor badge turns warning at 2 min. **default — confirm** |
| D-WC-8 | Tier | Wherever QR ordering is (Starter+). **default — confirm (product)** |

---

## 3. Swiggy & Zomato orders into the POS

### 3.1 User value

Most Indian restaurants take 30–60% of orders through Swiggy and Zomato. Without integration, a cashier re-keys every aggregator order into the POS, or (more often) runs two tablets and loses those sales from stock, KOT and reports. Integration means:

- the order lands on the POS and prints a KOT;
- Accept / Food ready happen from one screen;
- the menu and "out of stock" are set once;
- reports show sales per channel, including the commission.

**This is the most-asked integration in Indian restaurant POS, and every serious competitor gates it to a paid tier.**

### 3.2 Research: the real situation in 2026

#### 3.2.1 Direct platform APIs

**Zomato** has a documented POS integration API ([developer docs](https://www.zomato.com/developer/integration/docs/overview/)), launched with a sandbox around Sep 2024; integrated POS vendors are listed on its "Restaurant Services Hub" ([Inc42](https://inc42.com/buzz/zomatos-experimental-spree-continues-launches-developer-platform-for-pos-partners/)).

- **Access is gated:** NDA, IP whitelisting, and credentials from a Zomato point of contact ([SDK notes](https://packagist.org/packages/tims/zomato-pos-php-sdk)).
- **A mandatory feature checklist** works as certification: category/sub-category timings, category-level and variant-level out-of-stock ([critical features](https://www.zomato.com/developer/integration/docs/getting-started/critical-feature-list/)).
- **Coverage:**
  - menu push (`/v3/menu/add`, with moderation webhooks; names ≤ 45 chars; time slots in 30-min multiples) ([menu](https://www.zomato.com/developer/integration/docs/api-documentation/menu-management/));
  - item stock on/off with an auto turn-on time ([stock](https://www.zomato.com/developer/integration/docs/getting-started/development-for-integration/menu-integration-flow/item-stock-update/));
  - order relay webhook, confirm/reject, ratings, cancellations ([orders](https://www.zomato.com/developer/integration/docs/api-documentation/order-management/));
  - mark ready, plus rider assigned and picked up on Zomato logistics ([live order flow](https://www.zomato.com/developer/integration/docs/getting-started/development-for-integration/live-order-flow/restaurant-confirms-order/zomato-logistics/));
  - outlet timings and the delivery on/off toggle ([outlet](https://www.zomato.com/developer/integration/docs/api-documentation/outlet-management/)).
- **Settlement or payout data through the API: not documented.**

**Swiggy** has **no public developer portal**.

- A former Swiggy PM describes one generic third-party POS API with staging accounts and support, plus a "cloud menu" sync of about 2 s ([Substack](https://asadabrar.substack.com/p/2-building-the-3rd-party-order-management)).
- Access goes through partner or account-manager onboarding. Scope is assumed similar to Zomato's but **unverified**.
- **No official list of integrated POS partners was found for either platform.**

No 2025–26 news was found of either platform widening POS vendor access.

#### 3.2.2 Middleware

| Middleware | What it gives a POS vendor | Cost | Notes |
|---|---|---|---|
| **UrbanPiper** (Atlas / Prime) | **An explicit POS-partner programme:** sandbox → the webhooks you expose → auth → end-to-end tests → **UrbanPiper certification** ([downstream API docs](https://api-docs.urbanpiper.com/downstream/)). It covers stores, menu, item/option stock, store open/close, order relay, two-way status, and rider updates ([API catalogue](https://github.com/api-evangelist/urbanpiper)). Odoo POS integrates this way (API key from Atlas › Settings › API Access) ([Odoo docs](https://www.odoo.com/documentation/19.0/applications/sales/point_of_sale/restaurant/urban_piper.html)). | **Quote only.** One third-party estimate: ₹15–30k setup and ₹3,500–6,500 per outlet per month plus channel fees **(indicative, unverified)** ([Forkcast](https://www.forkcast.in/blog/petpooja-vs-urbanpiper-vs-posist)). **The restaurant usually contracts and pays UrbanPiper**, not the POS vendor. | One integration covers Swiggy, Zomato, and others UrbanPiper adds (Magicpin, ONDC seller apps, own website). |
| LimeTray Merge, Werafoods Merge | Order and menu aggregation into their own dashboards; POS-vendor API access not documented ([LimeTray](https://limetray.com/blog/zomato-swiggy-api-online-ordering-integrations-guide/), [Wera](https://www.werafoods.com/merge.php)) | quote | They compete with UrbanPiper; ask them too. |
| Dyno APIs ([dynoapis.com](https://www.dynoapis.com/)) | **Unofficial** automation of the partner apps (accept, mark ready, stock) | — | **Don't.** Brittle, against the platforms' terms, and it holds restaurant credentials. |
| Deliverect | No native Swiggy/Zomato in India found ([forum](https://developers.deliverect.com/discuss/65e5b432f0bd6d0066e2472f)) | — | Not an option in India. |

#### 3.2.3 Competitors

| Product | How | Price placement |
|---|---|---|
| **Petpooja** | Claims **direct** integration: edit the menu once, push to both, orders in seconds. 200+ integrations, and UrbanPiper is also a partner ([blog](https://blog.petpooja.com/industry-business-guides/sync-menu-across-swiggy-zomato-and-pos/), [integrations](https://www.petpooja.com/poss/restaurant-integrations)) | Paid add-on |
| **Rista (DotPe)** | "Direct and deep" two-way: orders, menu, stock, time-of-day availability; ONDC too ([Razorpay app store](https://razorpay.com/app-store/rista/)) | Paid |
| **eZee Optimus (Yanolja)** | Set up manually by eZee with the restaurant's Swiggy credentials and a Zomato OTP; ≥ 7 days; priced per integration ([support](https://yanoljacloudsolution.freshdesk.com/en/support/solutions/articles/9000235614-process-to-integrate-ezee-optimus-with-online-food-aggregators-zomato-swiggy-)) | Per integration |
| Posist / Restroworks | Listed; direct vs middleware not confirmed | Enterprise |
| **RestroIQ** | Claims direct; **Growth tier, yearly only** ([pricing](https://restroiq.com/pricing)) | Growth (₹5,999/yr) |

**The pattern:** the incumbents got direct access years ago through volume. A new vendor starts with middleware or a gated relationship. Everyone puts it on a paid tier or sells it as an add-on.

#### 3.2.4 Commissions and settlement

- **Commission ranges** (indicative): Swiggy 15–30% (metro 20–25%), Zomato 18–28% (metro 22–26%). On top come 18% GST on the commission, 2–3% payment gateway fees, and the customer platform fee (Zomato about ₹14.90 + GST). Exclusivity lowers the rate 2–5 points ([Petpooja calculator](https://blog.petpooja.com/free-tools/swiggy-zomato-commission-calculator-free/), [menuhelper](https://www.menuhelper.in/blog/zomato-vs-swiggy-payouts-2026)).
- **Payouts are weekly.** The Zomato weekly settlement report has these tabs: payout breakup, order level, additions/deductions. Its order-level columns are commission, GST paid by Zomato, TCS, TDS 194-O, settlement status, bank UTR and unsettled amount ([sample report](https://www.scribd.com/document/914859609/Zomato-Settlement-Report-22029785-04-Aug-2025-10-Aug-2025-1)).
- In one worked example the net credit was about 65% of gross ([Terra](https://www.terra-insight.com/insights/zomato-restaurant-settlement-reconciliation/)).
- **No settlement API was found:** reconciliation means uploading the portal file.

#### 3.2.5 GST and TDS (CA to confirm every line)

- **Section 9(5) CGST Act** (notified for restaurant services from **1 Jan 2022**): the e-commerce operator (Swiggy/Zomato) pays the **5% GST** on restaurant food supplied through it. The restaurant **charges no GST on those sales** and claims no ITC on them ([TaxClue](https://taxclue.in/guide/gst-on-food-delivery)). TCS doesn't apply to 9(5) supplies (Circular 167/23/2021).
- **GSTR-1 (since Jan 2024):** the restaurant reports aggregator sales in **Table 14(b)**, per operator GSTIN, **not** in Table 7 / B2C. They auto-fill GSTR-3B 3.1.1(ii). Amendments go in 14A ([Ginesys](https://www.ginesys.in/blog/table-14-and-15-added-in-gstr-1-for-ecommerce-operators)).
- **56th GST Council (3 Sep 2025, effective 22 Sep 2025)** ([PIB](https://gstcouncil.gov.in/sites/default/files/2025-09/press_release_press_information_bureau.pdf), [KPMG](https://www.in.kpmg.com/taxflashnews/KPMG-Flash-News-Recommendations-of-56th-GST-Council-meeting.pdf)):
  - local delivery through an operator also moved under 9(5) at 18%, so the platform pays GST on delivery fees;
  - a stand-alone restaurant can no longer opt into "specified premises" 18% with ITC;
  - the 5% food rate is unchanged.
- **TDS 194-O:** the operator deducts **0.1%** of gross (cut from 1% on 1 Oct 2024) ([ClearTax](https://cleartax.in/s/section-194o)). The new Income-tax Act 2025 took effect Apr 2026; the section numbering is **to be checked**.
- **What this means for our POS:**
  - An aggregator order is **a sale with no GST charged by the restaurant**. Its invoice/bill must not print GST as collected. It still counts in stock, KOT and sales, but in a separate tax bucket ("9(5) — tax paid by operator").
  - Our **GST export (Finance › GST)** must put it in Table 14(b) per operator GSTIN, and keep it out of B2C/HSN tax totals.
  - The commission (and the 18% GST on it) is an **expense** with input tax credit for the restaurant, from the settlement file.
  - **This is the core reason phase A (manual entry with a source) matters before any API work:** without a channel and the 9(5) flag, every aggregator sale entered on our POS today is taxed wrongly in our GST export.

#### 3.2.6 ONDC and others

ONDC is weakening:
- Ola paused food delivery on ONDC in Dec 2025 ([Medianama](https://www.medianama.com/2025/12/223-ola-food-delivery-business-accountability-ondc/)).
- magicpin fulfils most ONDC food orders ([Business Standard](https://www.business-standard.com/companies/start-ups/magicpin-largest-food-delivery-app-on-ondc-logs-150-000-orders-daily-124100800892_1.html)).
- Rapido's zero-commission "Ownly" (Bengaluru, Mar 2026) is a vendor-blog report, so lower confidence.

POS vendors reach ONDC through seller apps (Petpooja, uEngage). **Not worth a direct build now.** UrbanPiper's channel list is the cheap way to pick these up later.

### 3.3 Recommendation

**Middleware first, direct later, manual entry now.**

1. **Phase A (pre-launch, no partner needed): "aggregator order" on the POS.**
   - The cashier picks a source (Swiggy / Zomato / Other app), enters the aggregator order id, and rings up the items as a delivery order.
   - The order is stamped `orderSource: 'aggregator'` and `channel: 'swiggy' | 'zomato'`, and the tax rule is **9(5): no GST charged**, which the server derives from the source, not the client.
   - Payment method "Paid to aggregator" (a settlement receivable, not cash), so the drawer and the payment split stay right.
   - The KOT shows "SWIGGY #1234".
   - Reports and the GST export get it right.
   - This is what most small restaurants do today on a second tablet anyway; we just make the books correct. Petpooja and others also support it.
2. **Phase B (post-launch): the UrbanPiper POS-partner integration.**
   - Become a certified UrbanPiper POS partner. The restaurant brings its own UrbanPiper subscription (they contract and pay UrbanPiper); we connect via its API key.
   - Orders arrive in our POS, and we push status, menu, stock and store on/off.
   - One build gives Swiggy, Zomato and UrbanPiper's other channels.
   - **Needs a partner agreement with UrbanPiper** (and their certification).
3. **Phase C (when volume justifies it): direct Zomato, then Swiggy**, behind the same adapter interface. This removes the middleware fee for our customers. **Needs partner agreements**: Zomato (NDA, whitelist, the critical-feature checklist) and Swiggy (relationship). Start the conversations once we have 200+ restaurants on paid plans, so we have volume to show.
4. **Settlement reconciliation (phase B2):** upload the weekly Swiggy/Zomato settlement file (CSV/XLSX). We match orders by aggregator order id, and show commission, platform fees, TDS, net payout, unmatched rows and the bank UTR. It works the same whichever way the orders arrived.

**Cost to us:** phase A nothing. Phase B: UrbanPiper's partner terms (to negotiate; usually free to the POS vendor, with the restaurant paying UrbanPiper). **Price to the restaurant:** phase A on every plan (books correctness shouldn't be paywalled). Phase B integration on **Growth and up**, as RestroIQ does. The UrbanPiper fee stays the restaurant's own contract, which we mention plainly on the settings page (D-AG-3).

### 3.4 Scope

**Phase A, in:**
- the POS source picker;
- aggregator order id (unique per business and channel);
- the server-derived 9(5) tax treatment;
- "Paid to aggregator";
- the KOT label;
- a channel column in Orders, Analytics and Exports;
- GSTR-1 Table 14(b) rows in the GST export;
- an optional commission % per channel, for estimated net in reports, clearly marked "estimate".

**Phase B, in:**
- connecting an UrbanPiper account;
- store mapping;
- inbound order webhook → order created inside one transaction with items matched by mapped id;
- accept/reject, food ready and cancellation both ways;
- the rider name and ETA shown on the order;
- store open/close;
- item and option stock sync from our stock state;
- menu push (manual "Publish to aggregators" button);
- the settlement file upload.

**Out:**
- Own-delivery integration with the aggregators' riders: their riders are theirs. This is **not** the `delivery` module (our own drivers; `wip/delivery-brief`). Aggregator orders never appear on our dispatch board; they show the aggregator's rider status on the order.
- Aggregator ads, discounts setup, and ratings replies.
- Automatic menu sync on every catalogue edit (phase B uses an explicit publish).
- Price differences per channel (later; many restaurants price higher on apps, D-AG-6).
- ONDC direct, and unofficial scraping.

### 3.5 Data model and API sketch

```prisma
// Order: new columns (one migration, phase A)
//   order_source  += 'aggregator'                      (ORDER_SOURCES in @ocopus/domain)
//   channel        String?   -- swiggy | zomato | other (null for non-aggregator)
//   external_order_id String? -- the aggregator's order id
//   tax_regime     String  @default("regular")  -- regular | ecom_9_5
//   @@unique([restaurantId, channel, externalOrderId])
// Payment method: 'aggregator' added to ORDER_PAYMENT_METHODS (settles via payout, not the drawer)

/// Phase B: one connection per business per provider.
model AggregatorConnection {
  id           String   @id @default(uuid())
  restaurantId String   @map("restaurant_id")
  provider     String                     // urbanpiper | zomato | swiggy
  status       String   @default("pending") // pending | active | error | disconnected
  credentialsEnc String @map("credentials_enc") // encryptField
  externalStoreId String? @map("external_store_id")
  channels     String[]                   // ['swiggy','zomato']
  storeOpen    Boolean  @default(true) @map("store_open")
  lastSyncAt   DateTime? @map("last_sync_at")
  lastError    String?  @map("last_error")
  createdAt    DateTime @default(now()) @map("created_at")
  updatedAt    DateTime @updatedAt @map("updated_at")
  @@unique([restaurantId, provider])
  @@map("aggregator_connections")
}

/// Our item/option id ↔ the provider's id (menu push writes these).
model AggregatorItemMap { restaurantId; connectionId; kind /* item|option|category */; localId; externalId; @@unique([connectionId, kind, localId]) @@unique([connectionId, kind, externalId]) }

/// Raw inbound events (idempotency + audit), like WebhookEvent.
model AggregatorEvent { id; restaurantId; connectionId; externalId; type; payload Json; processedAt?; error?; @@unique([connectionId, type, externalId]) }

/// Phase B2: an uploaded settlement file and its lines.
model AggregatorSettlement { id; restaurantId; channel; periodFrom; periodTo; fileName; uploadedById; totals Json; createdAt }
model AggregatorSettlementLine { id; settlementId; restaurantId; externalOrderId; orderId?; gross Decimal; commission Decimal; commissionGst Decimal; platformFee Decimal; tds Decimal; net Decimal; utr String?; status /* matched|unmatched|mismatch */ }
```

**Server rules (money path, unit-tested):**

- `tax_regime = 'ecom_9_5'` is set **by the server** when `orderSource = 'aggregator'` and the channel is an operator under 9(5). The pricing engine then computes **no output GST** on food lines (and on packaging if the CA confirms it's part of the same supply).
- The bill prints "GST payable by Swiggy (e-commerce operator) under section 9(5)". The wording is a CA item.
- **Prices:**
  - In phase A they come from our menu, as for any POS order.
  - In phase B the aggregator's order total is what the customer paid. We store their line prices as the order lines (the platform is the price authority for its own orders) and **flag any line whose mapped item is missing or inactive** rather than rejecting the order.
  - This is the one place "server reprices" means "the server takes the aggregator's signed payload, not the client's": the webhook is authenticated, and no client sends amounts.
- **Inbound order (phase B):** verify the webhook signature or API key → insert the `AggregatorEvent` (unique, so a duplicate is a no-op) → in one transaction: create the order (`pending_approval` unless the business has auto-accept on), KOT and stock reservations, and the `SalesDailyEvent` → emit `order:created` after commit.
  - The accept, reject and ready calls back to the provider go through an outbox (`OutboxEvent`, already polled every 5 s), with retries, so a provider outage never blocks the till.
- **Stock sync:** a change in `catalog_stock_state` → out/low → an outbox job pushes the item out of stock (debounced 30 s). Store open/close comes from a POS toggle and from business hours.
- **Payments:** an aggregator order is paid with method `aggregator` at creation. It isn't cash, and it isn't counted in the drawer. The settlement upload later reconciles it.

**API:**

| Method | Route | Who | Phase |
|---|---|---|---|
| POST | `business/:id/orders` with `{orderSource:'aggregator', channel, externalOrderId}` | STAFF+ (existing POS create, extended) | A |
| GET | `business/:id/analytics/channels?from=&to=` | MANAGER+ | A |
| GET | `business/:id/gst/gstr1?…` gets Table 14(b) rows | MANAGER+ / ACCOUNTANT | A |
| PUT | `business/:id/settings/aggregators` `{channels:[{channel, enabled, commissionPct?, operatorGstin}]}` | MANAGER+ | A |
| POST/DELETE | `business/:id/aggregators/connections` `{provider:'urbanpiper', apiKey, username}` | BUSINESS_OWNER | B |
| POST | `business/:id/aggregators/connections/:cid/store-status` `{open}` | MANAGER+ (STAFF? D-AG-5) | B |
| POST | `business/:id/aggregators/connections/:cid/publish-menu` | MANAGER+ | B |
| POST | `webhook/urbanpiper` | provider | B |
| POST | `business/:id/aggregators/settlements` (multipart file) | MANAGER+ / ACCOUNTANT | B2 |
| GET | `business/:id/aggregators/settlements/:sid` | MANAGER+ / ACCOUNTANT | B2 |

Feature registry: `aggregators` (`minimumTier: 'GROWTH'`) for phase B and B2. Phase A uses no gate.

New `ERROR_CODES`: `AGGREGATOR_ORDER_DUPLICATE`, `AGGREGATOR_CHANNEL_DISABLED`, `AGGREGATOR_CONNECTION_FAILED`, `AGGREGATOR_ITEM_UNMAPPED`, `AGGREGATOR_SETTLEMENT_INVALID`.

### 3.6 UI touchpoints

- **POS order type row (phase A):** next to Dine in / Takeaway / Delivery, an "Online app" choice. It opens a small `Sheet` (a drawer on tablets): channel as radio cards (Swiggy, Zomato, Other; discrete and selectable, so cards are allowed) plus "App order ID" (`Input`, required). The bill panel shows "Tax paid by Swiggy (9(5))" instead of the GST lines, with the server's quote. Charge becomes **"Mark paid to Swiggy"**.
  - **Brand colours:** Swiggy orange and Zomato red would be raw hex. Use the channel name as text, plus a categorical accent from `chart-*` with dark pairs. No logos unless a partner agreement allows it (D-AG-7).
- **Orders list and order detail:** a channel chip ("Swiggy #4521"); in phase B, the rider row ("Ravi · arriving in 6 min", from the provider) and the provider status in words.
- **KOT and KDS:** a "SWIGGY" header line and the app order id; the KDS ticket gets the same channel chip.
- **Settings › Online apps** (rows with dividers):
  - per channel: enabled `Switch`, operator GSTIN (prefilled with Swiggy's and Zomato's state GSTINs as a hint the CA confirms), and an optional commission % for estimates;
  - phase B: the "Connect UrbanPiper" block (status, store id, last sync, Disconnect), "Publish menu", and the store open/close `Switch` mirrored on the POS header.
- **POS header (phase B):** an "Apps: Open" status with a toggle (MANAGER+, D-AG-5). An inbound order uses the existing approval toast and chime, labelled "Swiggy order".
- **Analytics › Sales by channel:** gross, orders, average, an estimated commission (marked "estimate" until a settlement is uploaded), and net. MANAGER+ only; STAFF never see totals.
- **Finance › Aggregator payouts (B2):** upload a file → a summary (gross, commission, GST on commission, platform fees, TDS, net, UTR), then rows with matched / unmatched / mismatch filters. Mismatch rows link to the order. An export for the CA. Inside the `Section`, loading uses skeleton rows.

### 3.7 Phased plan

| ID | Item | Size | Needs partner? |
|---|---|---|---|
| **Phase A (pre-launch)** | | | |
| AG-01 | Domain: `ORDER_SOURCES += 'aggregator'`, `AGGREGATOR_CHANNELS`, payment method `aggregator`, `TAX_REGIMES`; parity tests | XS | no |
| AG-02 | Migration (order `channel`, `external_order_id`, `tax_regime`, the unique key); POS create/quote accepts aggregator source; the server derives `ecom_9_5` and zero output GST; `aggregator` payment excluded from the drawer; **money-path unit tests** (tax, duplicate id, drawer, rollup by source) + `money-path-reviewer` | M | no |
| AG-03 | KOT/KDS/bill labels; the 9(5) bill line (wording from the CA) | S | no |
| AG-04 | GST export: Table 14(b) per operator GSTIN, excluded from B2C/HSN output tax; Analytics by channel; Settings › Online apps (channels, GSTIN, commission %) | M | no |
| AG-05 | Web: POS "Online app" sheet, the bill panel 9(5) state, channel chips in Orders and KDS, the settings section | M | no |
| **Phase B (post-launch)** | | | |
| AG-10 | **Business, not code:** UrbanPiper POS-partner agreement, sandbox, certification plan | — | **UrbanPiper** |
| AG-11 | `aggregator` module: `AggregatorProvider` interface; `UrbanPiperProvider`; connection CRUD with encrypted credentials; webhook auth + `AggregatorEvent` idempotency | M | UrbanPiper |
| AG-12 | Inbound order → transactional order creation, item mapping, unmapped flags, auto-accept option; outbound accept/reject/ready/cancel via the outbox; rider updates on the order | L | UrbanPiper |
| AG-13 | Menu publish + `AggregatorItemMap`; stock sync from `catalog_stock_state`; store open/close + business hours | M | UrbanPiper |
| AG-14 | Web: connect flow, publish, store toggle on the POS header, rider row, inbound toast | M | — |
| AG-15 | UrbanPiper certification run (their test cases), fixes | S | UrbanPiper |
| **Phase B2 (post-launch)** | | | |
| AG-20 | Settlement upload (Zomato weekly report format first, Swiggy next), parser, matching, Finance › Aggregator payouts screen, the CA export | M | no (file formats only) |
| **Phase C (later)** | | | |
| AG-30 | `ZomatoDirectProvider` against the Zomato POS API, critical-feature checklist, sandbox | L | **Zomato** (NDA, whitelist) |
| AG-31 | `SwiggyDirectProvider` | L | **Swiggy** |

**Effort:**
- **Phase A:** about 4–5 agent-days.
- **Phase B:** about 8–10 agent-days, plus partner calendar time.
- **Phase B2:** about 2 days.
- **Phase C:** about 5 days per platform once access exists.

### 3.8 Risks

| # | Risk | Mitigation |
|---|---|---|
| R1 | **Wrong GST** on aggregator sales today (charged and exported as if the restaurant collected it) | Phase A before launch; CA sign-off on the tax treatment and the bill wording. |
| R2 | UrbanPiper terms or price make it unattractive to small restaurants | The restaurant contracts UrbanPiper directly; we stay neutral. Ask LimeTray/Werafoods for POS-partner terms as alternatives; phase C removes the middleman later. |
| R3 | Direct access is denied or slow | Phase B doesn't depend on it. |
| R4 | Menu sync breaks listings (45-char names, 30-min slots, moderation) | Explicit "Publish" with validation before sending; show moderation results; never auto-push on every edit. |
| R5 | Order relay outage → missed orders, platform penalties for slow acceptance | Idempotent events; the outbox with retries; the inbound toast + chime; an optional auto-accept; health status on Settings with the last event time. Keep the partner tablet as a fallback for the first weeks. |
| R6 | Item mismatch (a renamed dish, an unmapped option) | Accept the order with a flagged line, show "unmapped item" on the KOT, and fix the mapping from the order. |
| R7 | Credential custody | Store only API keys (encrypted), never the restaurant's Swiggy/Zomato passwords. |
| R8 | Settlement file formats change | Versioned parsers; unmatched rows surfaced rather than dropped. |
| R9 | Trademark use of Swiggy/Zomato names and logos | Names in text only until a partner agreement allows logos. |

### 3.9 Decisions for the user

| # | Decision | Default |
|---|---|---|
| D-AG-1 | Path | **Manual entry now (A), UrbanPiper next (B), direct later (C).** **default — confirm** |
| D-AG-2 | Phase A tier | **Every plan**, including Free (it's about correct books). **default — confirm (product)** |
| D-AG-3 | Phase B tier and money | **Growth and up**. The restaurant pays UrbanPiper directly; no ocopus surcharge at launch. **default — confirm (product, pricing)** |
| D-AG-4 | Tax treatment of aggregator orders | No output GST charged by the restaurant (s.9(5)); report in GSTR-1 Table 14(b); packaging charge treatment; bill wording. **CA must confirm** |
| D-AG-5 | Who can switch the store open/closed on the apps | MANAGER+ (STAFF can't). **default — confirm** |
| D-AG-6 | Separate app prices per channel | **Not in A or B**; use the aggregator's price on inbound orders (phase B). **default — confirm** |
| D-AG-7 | Logos and brand colours | Names only, `chart-*` accents, until a partner agreement allows logos. **legal** |
| D-AG-8 | Auto-accept for app orders | **Off** by default; owners can turn it on (the platforms penalise slow acceptance). **default — confirm** |
| D-AG-9 | Start the UrbanPiper partner conversation now | **Yes**, in parallel with launch; Zomato/Swiggy after 200 paid restaurants. **confirm (business)** |
| D-AG-10 | TDS 194-O and the commission's GST as entries in our books (expense + ITC) | Report-only in B2 (no auto journal); the CA books it. **CA** |

### 3.10 Phase A as built (AG-01..AG-05)

Built with every §3.9 default. The decisions the build had to make:

- **Order tax regime.** `ORDER_TAX_REGIMES = ['regular', 'ecom_9_5']` in `@ocopus/domain` (named apart from `TAX_REGIMES`, which are the country regimes). The server stamps `orders.tax_regime` from `orderTaxRegimeFor(orderSource, channel)`; all three channels (Swiggy, Zomato, Other app) are treated as operators liable under s.9(5). A 9(5) order has no output GST on any price or re-price, no service charge and no zone delivery fee, and never gets a dispatch row.
- **Paid to the app.** The `aggregator` payment is written inside the order-create transaction for the full total. Staff can never record that method, and no other tender (cash, split, Razorpay, Stripe) is taken on an app order, even if it reopens. The payment can't be deleted, and it is refunded only back to the app (method `aggregator`). It never reaches a cash drawer. Tally posts it to an "Online Apps Receivable" ledger.
- **Tax invoice numbers and credit notes.** Under s.9(5) the operator is the deemed supplier and issues the tax invoice to the customer. So an app order **does not take a number from the restaurant's tax-invoice series** (`packages/domain/src/invoice-number.ts`, FY from settings). This holds on every path: till, gateway settlement and Dodo. Its `invoicedAt` is still stamped as the supply date. Because it has no invoice number, a refund of it **gets no GST credit-note number**. The GST return keeps such refunds out of its credit notes and nets them in Table 14(b) instead. A refund caused by a cancelled line (an overpayment, `creditNoteAmount` 0) is not subtracted twice. **CA to confirm.**
- **Locked after placing.** Add items, quantity, remove item, discount, coupon, points, merge, split and transfer refuse an app order (409 `AGGREGATOR_ORDER_LOCKED`). Cancelling a line or the order goes through the refund path. A manual discount *at create* is allowed, for restaurant-funded app offers. It lowers the Table 14(b) value. **CA to see.**
- **GST export.** Table 14(b) has one row per channel, against the operator GSTIN from Settings › Online apps, with supply value, returns in the period and net value. There are no tax columns, and the row flags "GSTIN missing". App orders are left out of the invoices, B2B/B2C, rate slabs, HSN and net liability. 14A amendments are not produced.
- **Analytics.** `GET …/analytics/channels` gives each app its own row beside the in-house sources, with commission and payout as an estimate from the owner's %. Sales figures (rollup, register) still count app orders and their refunds as sales.
- **Accents.** App chips use `chart-1` (Swiggy), `chart-4` (Zomato) and `chart-3` (Other), chosen away from the platforms' orange and red. Operator GSTINs are not prefilled: we could not verify the per-state GSTINs, so the owner or CA fills them in.

---

## 4. Recommended order, and pre- vs post-launch

| # | Item | Why this order | Launch | Effort |
|---|---|---|---|---|
| 1 | **WA-01: start Meta business verification and template approval** (ops, today) | Calendar time we can't compress; it costs nothing to start | pre | — |
| 2 | **Call waiter, phase A** (WC-01..05) | Smallest, no third party, reuses QR guards and the toast; a visible difference on day one | **pre** | about 4 days |
| 3 | **Aggregator manual entry, phase A** (AG-01..05) | Fixes GST correctness for every restaurant that takes app orders; no partner needed | **pre** | about 4–5 days |
| 4 | **WhatsApp daily summary, phase A** (WA-02..09) | Needs verification done (item 1); then a contained build on the existing rollup | **pre** (or launch week, if verification is slow; email digest ships regardless) | about 5–6 days |
| 5 | PWA push phase B, then **WC-06/07** (call push + analytics) | Push is already planned; calls become one more event | post | about 1.5 days on top of push |
| 6 | **WhatsApp phase B**: bill on WhatsApp, ready-for-pickup (WA-10..12) | Closes the pending ready-to-serve pickup item more cheaply than SMS | post | about 4 days |
| 7 | **UrbanPiper integration** (AG-10..15), then **settlement upload** (AG-20) | Needs a partner agreement and certification; the biggest build | post | about 10–12 days + partner time |
| 8 | WhatsApp own number (WA-13), direct Zomato/Swiggy (AG-30/31) | Only with demand and volume | later | about 4–5 days each |

**Pre-launch total:** about 13–15 agent-days for the three phase-A sets, plus Meta's verification calendar.

### 4.1 All decisions in one list

**Product / defaults:** D-WA-1..6, D-WA-8; D-WC-1..8; D-AG-1..3, D-AG-5, D-AG-6, D-AG-8, D-AG-9.

**CA / legal:**
- **D-WA-7** (DLT principal entity);
- **D-WA-9** (notice, consent and DPA for customer messages);
- **D-WA-10** (GST on our WhatsApp costs);
- **D-AG-4** (9(5) treatment, Table 14(b), bill wording, packaging);
- **D-AG-7** (trademark use);
- **D-AG-10** (194-O and commission ITC).

**Partner agreements needed:**
- Meta (business verification only; no agreement beyond the platform terms);
- **UrbanPiper** (POS partner and certification) for phase B;
- **Zomato** (NDA, IP whitelist, critical-feature checklist) and **Swiggy** (partner onboarding) for phase C;
- Gupshup or Meta Tech Provider status only for WhatsApp phase C.

