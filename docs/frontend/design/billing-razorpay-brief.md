# Subscription billing on Razorpay: design and research brief

- **Status:** proposal, 2026-10-11. This is the build spec for moving ocopus's own subscription billing (what a business pays ocopus for its plan) from **Dodo Payments** to **Razorpay**. Nothing here is built yet.
  - **The core change:** Dodo is a merchant of record. It sells the plan to the business, charges GST and issues the invoice. Razorpay is a payment aggregator. **ocopus becomes the seller of record**: we charge GST, issue tax invoices and credit notes, file GSTR-1/3B, and own the refund and dispute obligations. Half of this brief is therefore not about Razorpay at all but about our own GST invoicing (§8).
  - The user chose Razorpay (2026-10-11). The reason is cost: Dodo takes about 7–10% of a charge at our prices. Razorpay takes about 2–2.9% plus GST on the fee, and that GST is recoverable as input tax credit (§1.6, [pricing-research/RECOMMENDATION.md](../../../../pricing-research/RECOMMENDATION.md) §2 and §4.7, [cost-inputs.md](../../../../pricing-research/cost-inputs.md) §1.2–1.3).
  - Where this disagrees with [platform-admin-brief.md](platform-admin-brief.md) §3.3, §3.7, §4 or §5, this brief wins for the Razorpay path. Those sections still describe the Dodo path while it runs alongside (§9).
  - Places that need a PRD or API change are marked **[PRD]** or **[API]** and collected in §12 (BE-RZP-NN, BE-INV-NN) and §15.
- **Builds on:**
  - [platform-admin-brief.md](platform-admin-brief.md) §3 (per-business billing, trial and comp), §4 (state machine), §5 (webhook handling), §7 (MRR), §17 (phases);
  - [finance-brief.md](finance-brief.md) (the restaurant GST return and credit notes we partly reuse);
  - [ai-assistant-api-keys-brief.md](ai-assistant-api-keys-brief.md) (format; the fake-provider pattern for tests).
- **Evidence:**
  - An audit of `apps/api/src/modules/subscription/**`, `src/lib/billing/**`, `src/modules/tax/**`, `src/modules/payment/razorpay/**`, `src/lib/common/services/pdf.service.ts`, `src/lib/auth/auth.config.ts`, `main.ts`, `src/lib/common/utils/global-prefix.ts`, `prisma/schema.prisma`, `packages/domain/src/billing.ts` and `apps/web/src/lib/{billing,admin}` on `dev` @ `cc6430b2`.
  - Paths are relative to `apps/api/` unless they start with `packages/` or `apps/web`.
  - Razorpay's public docs, the RBI 2026 e-mandate framework and Indian GST/income-tax sources, read 2026-10-11 (§16). **No Razorpay or Dodo API was called.**
- **Rules that don't bend:**
  - **The gateway is the source of truth for money; our invoice is the source of truth for tax.**
    - The database mirrors Razorpay's state and never claims a charge Razorpay hasn't confirmed.
    - Every captured charge gets exactly one tax invoice from us, and every refund gets a credit note.
  - **No double charge, ever.** At most one Razorpay subscription per business can charge for any given period. The two places this could go wrong are a plan switch (§5) and the Dodo cut-over (§9); both are designed around it and unit-tested.
  - **Amounts and plans are server-side only.** The client sends a plan slug. The server chooses the Razorpay plan, the upfront amount and the notes, and never trusts a client amount (CLAUDE.md money-path rule).
  - **Webhook verification fails closed** and uses the raw body (§10).
  - **The billing Razorpay account is not the tenants' payment account.** Platform billing uses its own keys, its own webhook secret and its own route. It never shares the `RAZORPAY_*` env that restaurants' order payments fall back to (§10, D3).
  - **Test mode only behind an explicit flag.** CI and e2e use the fake gateway. Razorpay test mode is opt-in, and live keys are refused outside production (§11).
  - **Money is integer paise.** Months and FY boundaries are Asia/Kolkata. Tax figures are `Decimal` until they are rounded once, per invoice line.

Billing has to be boring for the owner and exact for the CA. The owner wants one approval in their UPI app and a GST invoice in their inbox. Our CA wants a gapless invoice series, the right tax head on each invoice, and a GSTR-1 export that ties to the paisa with what Razorpay settled.

---

## 1. Research

### 1.1 Razorpay Subscriptions: the model

- **Plans** (`plan_…`) are a fixed amount per `period` (daily/weekly/monthly/yearly) × `interval`.
  - Plans **cannot be updated or deleted**. This matches our versioned plans (platform-admin D22): one Razorpay plan per (plan version × billing interval).
- **Subscriptions** (`sub_…`) link a plan to a customer and are created through the API with these fields:
  - `total_count` (or `end_at`);
  - `quantity`;
  - `start_at` (a future start; "if not passed, the Subscription starts immediately after the authorisation payment");
  - `expire_by` (the deadline for the authorisation payment);
  - `customer_notify`;
  - `addons` (an **upfront amount** collected in the authorisation transaction);
  - `offer_id`;
  - `notes` (at most 15 key–value pairs, echoed back in every webhook).
  - The response carries a `short_url`: a hosted page where the customer authorises the payment.
- **States:**

  | State | Meaning |
  |---|---|
  | `created` | Created, not yet authorised |
  | `authenticated` | Mandate approved; the start date is in the future |
  | `active` | Billing cycle running |
  | `pending` | "An auto-charge on a payment is unsuccessful". Razorpay keeps retrying |
  | `halted` | "All retries are exhausted". Invoices keep being generated but no charge is attempted |
  | `paused` | Only an `active` subscription can be paused; pausing an `authenticated` one **cancels** it |
  | `cancelled` | Terminal: "cannot be restarted" |
  | `completed` | `total_count` reached |
  | `expired` | Not authorised by `start_at`/`expire_by` |

- **Getting out of `halted`:** either the customer authenticates a new card that is charged, or an older unpaid invoice is charged. In both cases "previous charges are not re-attempted".
- **Cancel:** `POST /subscriptions/:id/cancel` with `cancel_at_cycle_end: true|false`.
  - Allowed only in `active` or `authenticated`, and only once per subscription.
  - A cycle-end cancel can't be placed in the last cycle.
  - **Undoing a scheduled cancel is not documented** (ask, §1.7).
  - Customers can cancel a UPI subscription from their UPI app, and a card mandate through their bank.
- **Update (plan change):** `PATCH /subscriptions/:id` with `plan_id`/`quantity`/`remaining_count` and `schedule_change_at: now | cycle_end`.
  - There are also "fetch pending update" and "cancel an update" endpoints.
  - An immediate upgrade raises an invoice and "charges the customer the difference amount", prorated per day. "If the charge fails, the Subscription is not updated."
  - A downgrade refunds through a **credit note** that Razorpay issues against the total of the customer's payments.
  - **Restrictions, and these break our current design:**
    - "You can only update a Subscription authorised using cards and not via UPI and Emandate"; "Emandate subscriptions are immutable post-authentication" (FAQ and API reference).
    - The update guide also says "for Subscriptions created using domestic cards, you can update only the offer". **The docs contradict each other on domestic cards** (ask, §1.7).
    - Updates are allowed only in `authenticated`/`active`.
    - An immediate change must have a difference of at least 50 paise.
- **Checkout options:**
  - **Standard Checkout (Checkout.js)** with `subscription_id`. A modal on our page; the handler returns `razorpay_payment_id`, `razorpay_subscription_id` and `razorpay_signature` (HMAC-SHA256 of `payment_id|subscription_id` with the key secret).
  - **The hosted `short_url`.** A Razorpay page we can redirect to or email.
  - **Payment Links** are one-off payments, not mandates. Not used for recurring billing.
- **Payment methods** for recurring payments: cards (Visa/Mastercard/RuPay, tokenised), **UPI AutoPay** and **eMandate/NACH**.
  - UPI is offered at checkout only when the plan or authorisation amount plus the upfront amount is under ₹15,000. Cards are always offered.
  - "Initial or subsequent debits greater than 15,000 INR are not allowed for RuPay card recurring transactions."
- **`customer_notify`:** `true` means Razorpay emails and texts the customer (including the change-card mail on failure); `false` means we do.
- **Not relevant to us:**
  - **Smart Collect** (virtual bank accounts for NEFT/RTGS). A possible later option for Enterprise customers who pay by bank transfer; not in scope.
  - **Route** (splitting a payment to linked accounts, the marketplace model). Our subscription money is entirely ours. Route must not be used for tenant order money without legal sign-off (D3).

### 1.2 Webhooks

- **Subscription events:**
  - `subscription.authenticated` (the first payment is made on the subscription);
  - `.activated` (moves to `active` from `authenticated`, `pending` or `halted`);
  - `.charged` ("every time a successful charge is made", with the payment entity);
  - `.pending`, `.halted`, `.cancelled`, `.paused`, `.resumed`;
  - `.completed`;
  - `.updated` (an update was applied; "no state change").
- **Payment events:** `payment.authorized`, `payment.captured`, `payment.failed`.
- **Refund events:** `refund.created`, `refund.processed`, `refund.failed`.
- **Dispute events:** `payment.dispute.{created,won,lost,closed,under_review,action_required}`.
- **Invoice events:** `invoice.paid`, `invoice.expired` (Razorpay's own billing-cycle invoice entity; not a GST invoice for our purposes).
- **Signature:** `X-Razorpay-Signature` = HMAC-SHA256 of the **raw body** with the webhook secret. "Do not parse or cast the webhook request body".
  - When retrying older events after rotating the secret, use the old secret.
  - **No timestamp is signed**, so a captured payload can be replayed (§10).
- **Idempotency:** duplicates are "expected behaviour"; `x-razorpay-event-id` is "unique per event".
- **Ordering is not guaranteed.**
- **Delivery:** a 2xx response is required **within 5 seconds**; anything else, or a timeout, is a failure.
  - Retries use exponential backoff for 24 h from the event's creation.
  - **A webhook that keeps failing for 24 h is disabled** and has to be re-enabled from the dashboard. Support can replay events up to 15 days old.
  - This is the opposite of Dodo's contract, which our controller uses on purpose: 409 or 500 to ask for a retry (`subscription/dodo/dodo-webhook.controller.ts:79-104`). For Razorpay we must **store and acknowledge within 5 s**, then process on our side (§6).
- **Test mode:** test-mode transactions trigger the same payloads.
  - Webhook URLs can't be localhost or the usual tunnelling hosts (ngrok, webhook.site and others are blocked).
  - Test-mode card tokens are valid for 3 days only, so a subsequent debit can only be tested within 3 days.

### 1.3 RBI e-mandate rules (Digital Payments: E-Mandate Framework, 2026)

RBI circular `RBI/CO.DPSS.POLC.No.S56/02.14.003/2026-27` (21 Apr 2026) brought the earlier circulars from 2019–2024 into one framework. It covers cards, PPIs and UPI.

| Rule | Who does it |
|---|---|
| AFA (OTP/PIN) on registration, modification, withdrawal and the first debit | Razorpay, issuer, NPCI |
| Later debits **≤ ₹15,000** need no AFA. Only insurance, mutual funds and credit-card bills go up to ₹1 lakh, so a SaaS MCC doesn't qualify | Issuer; Razorpay applies the limit |
| A debit above ₹15,000 needs AFA every time. Razorpay sends an AFA link that is valid for 72 h | Razorpay. **We** must warn the owner (Pro yearly at ₹14,148.20 stays under the limit) |
| A pre-debit notification **at least 24 h before** the debit (merchant, amount, date, mandate reference, reason) | The issuer/Razorpay. Razorpay's FAQ says it initiates 24 h ahead in one answer and 36 h in another (ask) |
| The customer can opt out of one debit or withdraw the mandate | Customer, issuer, UPI app. **We** handle the `subscription.cancelled`/`paused` that follows |
| A debit can't exceed the mandate's maximum amount | Razorpay sets the maximum. **We** never try to charge more: a plan change means a new mandate (§5) |
| Registering a mandate is free; grievance redressal | Razorpay and the issuer |

What **we** must do:
- show the recurring amount, frequency and first-debit date before the customer authorises;
- never debit more than the mandate's maximum amount;
- treat a mandate withdrawn from the customer's app as a cancellation (entitlement runs to the end of the paid period);
- email a receipt and the tax invoice after each debit;
- keep the price under ₹15,000 including GST wherever we can.

### 1.4 Seller-of-record obligations in India (B2B SaaS)

**Pending the CA (chartered accountant) on every line.**

- **GST registration:** ocopus's GSTIN in its principal-place state, and filing GSTR-1 and GSTR-3B. If turnover is ≤ ₹5 crore we may opt into QRMP and file quarterly; IFF still lets us upload B2B invoices monthly, so business customers get ITC on time (D12).
- **Classification:** online SaaS is an OIDAR service. That matters for supplies to *overseas* customers; for domestic B2B and B2C it is a normal taxable service at **18%**. The SAC code is disputed:
  - **998314** (IT design and development) is the most common in practice;
  - **998315** (hosting and IT infrastructure provisioning) has the strongest case for multi-tenant "application service provisioning" SaaS;
  - **997331** (licence to use software) fits on-premise licences better;
  - all three are 18%;
  - a business with AATO > ₹5 crore must print the full 6-digit SAC; below that, 4 digits are allowed.
  - **Default 998315, CA to confirm (D10).**
- **Place of supply** (IGST Act s.12(2), a service to a person in India with no special rule):
  - **B2B** (the customer has a GSTIN): the customer's registered location, i.e. the GSTIN's state;
  - **B2C:** the customer's address on record, or our own location if there is none.
  - The place-of-supply state equal to ours means **CGST 9% + SGST/UTGST 9%**; a different state means **IGST 18%**.
  - **This is not the restaurant rule.** `modules/tax/utils/place-of-supply.ts:86` puts restaurant services at the supplier's location. We need a separate pure function (BE-INV-03).
- **Tax invoice contents** (CGST Rule 46):
  - our name, address and GSTIN;
  - a **consecutive serial number of at most 16 characters, unique per financial year** (letters, digits, `-` and `/`);
  - the date;
  - the buyer's name and address, and their GSTIN for B2B;
  - for B2C, the buyer's name, address and state when the value is ≥ ₹50,000 (none of our plans reach this);
  - the SAC and a description;
  - the taxable value, rate and the tax amount per head;
  - the place of supply with the state name;
  - "reverse charge: No";
  - a signature or digital signature (an electronically generated invoice can be signed with a DSC or carry a statement).
- **Time of supply and invoice timing:** for services, invoice within 30 days of the supply. We issue the invoice when the payment is captured (§8.3).
- **Credit notes** (CGST s.34): for refunds and downward revisions; they must reference the original invoice. **Deadline: 30 November after the end of the FY**, or the annual return date if earlier. Reported in GSTR-1 table 9B (CDNR for registered buyers, CDNUR for unregistered).
- **E-invoicing (IRN):**
  - mandatory for B2B invoices, B2B credit notes and exports once **aggregate turnover at PAN level exceeds ₹5 crore** in any FY since 2017-18. There is no exit if turnover falls later.
  - With AATO ≥ ₹10 crore, documents must be reported to the IRP **within 30 days** of their date (since 1 Apr 2025); later ones are rejected and the buyer loses ITC.
  - B2C dynamic QR applies only to AATO > ₹500 crore.
  - **We're below ₹5 crore at launch, but must be IRN-ready** (§8.6). AATO counts *every* supply under the PAN, not only SaaS revenue (CA to confirm the figure).
- **GSTR-1 tables we'll fill:**
  - 4A (B2B);
  - 7 (B2CS: intra-state, or inter-state ≤ ₹1 lakh);
  - 5 (B2CL: inter-state B2C > ₹1 lakh; practically never);
  - 9B (credit notes);
  - 12 (HSN/SAC summary, split B2B/B2C);
  - 13 (documents issued: series, from, to, cancelled).
- **GSTR-3B:** the output tax, net of ITC (including the ITC on Razorpay's fees). Prepared by the CA from our export.
- **TDS (income tax):** from 1 Apr 2026, the Income-tax Act 2025's **s.393(1)** replaces s.194J.
  - The rates are 2% for technical services and 10% for professional services, above the ₹50,000-a-year threshold.
  - Whether a business customer must deduct TDS on a SaaS subscription (as fees for technical services, as royalty, or not at all) is unsettled.
  - At our prices (≤ ₹16,972 a year incl. GST for Pro monthly) no single business crosses ₹50,000, but an Enterprise or franchise group might.
  - An auto-debit can't be short-paid. A customer who deducts would pay us gross and ask us for a Form 16A refund adjustment. **Out of scope at launch: Enterprise is invoiced manually (CA to confirm, D14).**
- **194-O (TDS by e-commerce operators) and GST s.9(5) (the e-commerce operator pays the GST on restaurant services):** neither applies to our subscriptions.
  - **But see D3:** `payment/razorpay/razorpay.service.ts:44-60,68-72` falls back to *platform-level* `RAZORPAY_KEY_*` credentials for **restaurants' customer orders**. If ocopus's own Razorpay account collects money for restaurant food orders, ocopus may be acting as an e-commerce operator. That would bring in s.9(5) GST on the restaurant service (as for Swiggy and Zomato since Jan 2022), TCS/TDS, and payment-aggregator rules. **Legal and CA must clear this before go-live.** Our recommendation is to remove the fallback.
- **Fees:** Razorpay invoices its fee plus 18% GST each month, under Razorpay's GSTIN. **That GST is input tax credit for us.**
  - Each payment entity carries `fee` and `tax` (the GST on the fee). We store both, so the ledger can show net revenue and the CA can tie it to Razorpay's fee invoice.
- **What changes from Dodo for the books:** while Dodo was merchant of record, our supply was to Dodo, which resold to the business. How the Dodo-era revenue was reported (export of services under LUT, or domestic) is a CA question about the past, not a build item. **D16.**

### 1.5 Razorpay KYC and website

- **Entity:** a private limited company. Usual documents:
  - company PAN;
  - Certificate of Incorporation;
  - MoA and AoA;
  - GST certificate;
  - a board resolution authorising the signatory (signed by two directors, stamped);
  - the signatory's PAN and Aadhaar;
  - a **current account** in the company's name (a cancelled cheque or a bank letter). A savings account is a common reason for rejection.
  - Razorpay's CKYC auto-fetch from the business PAN can pre-fill this.
- **Website** (Razorpay's compliance team opens these pages):
  - About;
  - Contact, with a physical address;
  - **Pricing** (static and crawlable, not rendered only in JavaScript);
  - Terms;
  - Privacy;
  - **Cancellation and refunds** (with a specific processing time such as "5–7 business days");
  - Shipping (state "digital service, no shipping").
  - The business name on the site must match PAN and GST.
  - The marketing rebuild (`apps/marketing`, in progress) must ship these, prerendered, before KYC is submitted (blocker B2).
- **Live mode** needs KYC to be verified: 24–48 h by the docs, 2–4 working days in practice. **Subscriptions is a separately enabled product.** UPI, NACH and eMandate subscription pricing is "on request". Ask for Subscriptions and the method set at onboarding.
- Common rejection reasons: a name mismatch across PAN, bank and GST; missing refund or contact pages; an unsigned board resolution; a site that isn't live.

### 1.6 Fees and settlement (2026), and what's in conflict

| Source | Says |
|---|---|
| razorpay.com/pricing (May 2026) | Standard: "2% per successful transaction" (all domestic methods; UPI "Zero MDR — 2% platform fee applies"). **Subscriptions, cards: "0.9% + Platform fees per transaction"** → 2.9%. **Subscriptions, UPI/NACH/eMandate: "Pricing available on request".** No setup fee or AMC. 18% GST on the fee |
| cost-inputs.md §1.3 | Used 2.9% for cards; UPI AutoPay unknown |
| Third-party guides | Some describe Subscriptions as having no add-on beyond 2%, or quote 0.5–0.99% |
| Settlement | Razorpay docs: "standard settlement cycle is T+2 working days" (domestic); the pricing page and blog say "T+1 or instant". Risk reviews mention rolling reserves on volume spikes |

Worked example at Growth ₹699 + GST = ₹824.82 charged:
- at 2.9%, the fee is ₹23.92 + ₹4.31 GST, so ₹23.92 net of ITC (3.4% of the ex-GST price);
- at 2%, it is ₹16.50.

Dodo at the same price: about 7.2%.

### 1.7 What to ask Razorpay in writing (before phase B ships)

1. **Fees:**
   - the Subscriptions rate per method (card, UPI AutoPay, eMandate/NACH): is it 2% + 0.9% on every recurring debit, or a flat rate?
   - is there a fee on the authorisation transaction and the upfront add-on?
   - is the fee charged on the GST-inclusive amount?
   - are refunds free?
   - is there an enterprise rate above ₹5 lakh a month?
2. Can `plan_id` be updated for **domestic-card** subscriptions? The docs conflict.
3. Can a `cancel_at_cycle_end` cancel be reversed before the cycle ends?
4. **UPI AutoPay mandate maximum:**
   - is it set to the plan amount, or to ₹15,000?
   - can we set it per subscription?
   - what is the mandate validity, and the largest `total_count` for UPI and for cards?
5. **Retries:** how many, and at what interval, before `pending` becomes `halted`, per method?
6. **Pre-debit notification:** 24 h or 36 h ahead? Is it still sent when `customer_notify: false`?
7. **The authorisation charge** when `start_at` is in the future: how much, per method, and when is it refunded?
8. Our **MCC** and the matching AFA limit.
9. **Settlement:** our cycle (T+1 or T+2), any rolling reserve, and the instant settlement fee.
10. **Webhooks:** the retry schedule, and the source IPs if they are published.
11. **Test mode:**
    - can renewals and failures be simulated without waiting a billing period?
    - can a subscription be advanced?
12. Will we get **one monthly GST tax invoice for the fees** under our GSTIN, for ITC?
13. Can one PAN hold **two Razorpay accounts or sub-merchants** (platform billing, and any tenant-payments use)? Or should tenant payments only ever use each restaurant's own account (D3)?

---

## 2. Current state (Dodo)

### 2.1 What exists on `dev` @ `cc6430b2`

- **The gateway seam:**
  - `subscription/billing-gateway.ts:7-81` defines `BILLING_GATEWAY` and `BillingGateway { kind: 'dodo'|'fake'; createSubscriptionCheckout; changePlan(immediately|next_billing_date); cancelScheduledChange; setCancelAtPeriodEnd; cancelNow; describeProduct; updateBillingDetails; updateMetadata; getSubscription; createPortalSession }`.
  - It is shaped by Dodo: in-place plan changes, a hosted portal, a reversible scheduled cancel.
  - `subscription.module.ts:40-56` chooses between `FakeBillingGateway` and `DodoService` and refuses the fake under `NODE_ENV=production`.
- **Config:** `src/lib/billing/billing-config.ts`:
  - `BILLING_GATEWAY` (`dodo`, or `fake` for e2e);
  - `DODO_PER_SUBSCRIPTION_TAX_ID` (default true);
  - `DODO_MERCHANT_OF_RECORD` (default true; false means `ownInvoicesRequired`, `business-billing.service.ts:252`);
  - `BILLING_PRICES_TAX_EXCLUSIVE` (default false);
  - `BILLING_GST_RATE_PERCENT` (18);
  - `BILLING_PAST_DUE_GRACE_DAYS` (7);
  - `BILLING_TRIAL_DAYS` (14), `BILLING_TRIAL_PLAN_SLUG` (`pro`);
  - `BILLING_FEATURE_GRACE_DAYS` (7);
  - the notice caps.
  - Other Dodo env: `DODO_API_KEY`, `DODO_WEBHOOK_SECRET`, `DODO_TEST_MODE`, `DODO_ORDER_PRODUCT_ID`, `DODO_PAYMENTS_API_KEY` (Better Auth plugin).
- **The Dodo client:** `subscription/dodo/dodo.service.ts` (checkout `:62`, change plan `:113`, scheduled cancel `:138`, portal `:226`, products `:164`). **Customer-order checkout through Dodo** is `:297` plus `dodo/dodo-order-settlement.ts`. That is not platform billing and is out of scope here, but it ties the Dodo account's lifetime to it (§9.4).
- **Better Auth Dodo plugin:** `src/lib/auth/auth.config.ts:164-185` creates a Dodo customer on sign-up (`User.dodoCustomerId`, `schema.prisma:145`). It goes away at the Dodo sunset.
- **The webhook:**
  - `POST /webhook/dodo` (`dodo/dodo-webhook.controller.ts`): Standard Webhooks verification (`webhook-id` / `-signature` / `-timestamp`, raw body); an atomic claim (`billing-webhook.service.ts:191`, `INSERT … ON CONFLICT`); `process` `:266`; dispatch on real event names `:788-882`; 409 when in flight and 500 when transient so that Dodo retries.
  - The retry job runs every minute (`dodo/dodo-webhook-retry.service.ts:23`).
  - Raw-body capture is set up in `main.ts:225-227`; the global-prefix exclusions are in `src/lib/common/utils/global-prefix.ts`.
- **The business billing service** (`business-billing.service.ts`):
  - checkout `:424` (business lock, `ALREADY_SUBSCRIBED`, a 30-minute pending-checkout hold, metadata `{restaurant_id, billing_user_id, plan_slug, env}`, billing details sent to Dodo);
  - `changePlan`/`applyPlanChange` `:594/:624` (upgrade = Dodo prorated immediately and the local plan moves on `plan_changed`; downgrade = `next_billing_date` and `pendingPlanId`; refused while `past_due`/`on_hold` or with a cancel scheduled);
  - cancel/resume `:758/:781` (Dodo `cancel_at_next_billing_date`);
  - portal `:814`;
  - admin cancel, change plan, extend trial and comp `:941-1258`;
  - `movePlan` `:1363`.
- **Data** (`prisma/schema.prisma`):
  - `SubscriptionPlan` `:2254` (`dodoProductId` UNIQUE, `priceMonthly`/`priceYearly`, versioning);
  - `Subscription` `:2300`: one live row per business; `source` (`free|trial|dodo|comp|admin`); `pastDueEndsAt`; `pendingPlanId`; `lastEventAt`; `recurringAmountPaise`; encrypted `taxId`/`billingLegalName` (`lib/billing/billing-identity.ts`); `billingStateCode`/`Pincode`; `dodoSubscriptionId` UNIQUE; `dodoCustomerId`;
  - `TrialGrant` `:2406` (one per owner, plus `gstinKey` UNIQUE);
  - `SubscriptionPayment` `:2428` (`dodoPaymentId` UNIQUE, `invoiceUrl` from Dodo);
  - `SubscriptionRefund` `:2459`;
  - `SubscriptionMrrEvent` `:2480`;
  - `BillingDrift` `:2533`;
  - `WebhookEvent` `:2576` (`provider` already allows `razorpay`; `eventId` is **globally** UNIQUE).
- **Entitlement:** `src/lib/billing/entitlement.ts:124,292`. `paid` requires `source === 'dodo'` and a Dodo id; the grace window uses `pastDueEndsAt`.
- **MRR ledger:** `src/lib/billing/mrr.ts:32`. `mrrOfRow` counts only `source === 'dodo'` rows.
- **Reconcile:** `billing-reconcile.service.ts`.
  - It runs daily at 03:30 IST (`:181`, `CronLock billing:reconcile`).
  - It reads each live (or recently ended) Dodo row back and diffs `DRIFT_FIELDS` (`:35`): status (with an `AGREEING_STATUS` map `:69`), plan, amount, cancel-at-period-end, period end, scheduled change, ledger MRR, missing at Dodo.
  - Findings go into open `billing_drifts`. **It never auto-fixes.**
- **The tenants' Razorpay** (not billing):
  - `payment/razorpay/*` serves restaurants' customer orders;
  - `POST /webhook/razorpay` (platform secret) and `POST /webhook/razorpay/:businessId` (per-business secret) (`razorpay.controller.ts:206,232`);
  - **platform-level fallback credentials** `RAZORPAY_KEY_ID/SECRET/WEBHOOK_SECRET` (`razorpay.service.ts:44-60`);
  - signature checks are timing-safe (`:148`).
- **Restaurant GST code we can reuse** (`modules/tax`):
  - `utils/invoice-number.ts`: `financialYearFor(startMonth, now, tz)` `:22` and `formatInvoiceNumber` `:45` are pure and reusable. `assignInvoiceNumberInTx` `:58` is keyed by `restaurantId` through `invoice_counters` (`schema.prisma:2030`), so it is **not reusable as is**; we copy its pattern.
  - `utils/tax-validators.ts:114`: GSTIN format and checksum.
  - `utils/place-of-supply.ts:51`: `deriveStateCodeFromGstin` is reusable. `resolvePlaceOfSupply` `:86` uses the restaurant rule and must **not** be reused.
  - `utils/credit-notes.ts:61`: pro-rata credit-note maths (the idea; it is order-shaped).
  - `utils/gst-return.ts:201`: `buildGstReturn`, an order-shaped pure fold. We write a platform twin.
  - `utils/regime-config.ts`: `INDIAN_STATES` (state codes and names).
  - `einvoice/irn-generator.ts:14`: hash derivation only; there is no IRP integration. The status vocabulary `simulated|registered` in `einvoice.service.ts` is reusable.
  - `src/lib/common/services/pdf.service.ts:255`: `generateInvoice` (pdfmake, branded) is a template we extend.
- **Web:**
  - `apps/web/src/lib/billing/{PlanCards,PlanSummary,InvoiceList,BillingDetailsForm,EMandateNotice,BillingBanner,MovePlanDialog}.svelte` and `copy.ts`;
  - `routes/(protected)/[business]/[slug]/settings/billing/+page.svelte` (pa22);
  - `/dashboard/subscriptions/{result,success,cancelled}`;
  - admin `lib/admin/{PlanEditor,SubscriptionDrawer,BillingDrifts}.svelte`, `routes/(protected)/admin/{plans,revenue,webhooks}`.
  - `packages/domain/src/billing.ts:25-29`: `E_MANDATE_LIMIT_PAISE = 1_500_000` and `needsMandateApproval`.

### 2.2 What breaks when the gateway is Razorpay

| # | Assumption today | Razorpay reality |
|---|---|---|
| G1 | The plan is changed in place (`changePlan`) | UPI and eMandate subscriptions are immutable, and possibly domestic cards too. A plan change is a **new subscription and a new mandate** (§5) |
| G2 | The scheduled cancel is reversible (`setCancelAtPeriodEnd(false)`) | Undo isn't documented. Cancel is **deferred on our side** (§4.2) |
| G3 | A hosted customer portal (`createPortalSession`) | None. "Change payment method" becomes a same-plan switch (§5.4) |
| G4 | Dodo gives `past_due_ends_at` | There's no grace end; `pending` → `halted` on Razorpay's retry schedule. Grace is app-side (§4.3) |
| G5 | Dodo invoices (merchant of record) | **We invoice** (§8) |
| G6 | The webhook asks for retries with 409/500 | A 5-s acknowledgement, and the webhook is **disabled after 24 h of failures**. Store, acknowledge, process (§6) |
| G7 | Signed timestamp, ±5 min | No signed timestamp; replay is possible. Idempotency by event id plus fetch-on-process (§10) |
| G8 | `metadata` is editable on a live subscription (`updateMetadata`, used by `movePlan`) | `notes` are set at creation. `movePlan` keys on our row, not on the notes (§3.3) |
| G9 | `source === 'dodo'` means paid (entitlement, MRR, admin) | A new source, `razorpay`, and a single helper `isGatewayBilled(row)` (BE-RZP-03) |
| G10 | `/webhook/razorpay` is free | **It's taken** by the tenants' webhook, and `/webhook/razorpay/:businessId` would swallow `/webhook/razorpay/billing`. A new route, `/webhook/rzp-billing` (BE-RZP-08) |
| G11 | `RAZORPAY_*` env | Used by the tenants' fallback. Billing uses `RZP_BILLING_*` (§11) |
| G12 | `webhook_events.event_id` is globally unique | Composite unique `(provider, event_id)` (BE-RZP-07) |

---

## 3. Capability map: our behaviours on Razorpay

| Behaviour (platform-admin §3–§4) | Razorpay mechanism | Fit | Our design |
|---|---|---|---|
| **One subscription per business**, one customer per payer | `customers.create` (`fail_existing: 0`) per payer; one `sub_…` per business, notes `{restaurant_id, billing_user_id, plan_slug, plan_version, env, kind}` | ✔ | As today. The Razorpay customer id is stored per payer (`razorpay_customer_id` on `subscriptions`, copied as `dodoCustomerId` is today) |
| **Trial** (14-day Pro, app-side, no card; one per owner via `trial_grants` + `gstin_key`) | Not needed. Optional: `start_at` = trial end on the conversion checkout | ✔ | The trial stays app-side and unchanged. **Conversion during a trial:** create the subscription with `start_at = trial_end` (if ≥ 24 h remain), so the owner authorises now and is first charged when the trial ends (D5). The trial row stays the entitlement until `subscription.activated` |
| **Checkout from Free** | `subscriptions.create` (no `start_at`) → Checkout.js / `short_url` | ✔ | §5.1 |
| **Upgrade now, prorated** | PATCH works for card-only subscriptions (if at all for domestic cards). **Not available on UPI or eMandate** | ✘ for UPI | **Switch:** a new subscription on the target plan with `start_at` = the old period end, **plus an upfront add-on = the prorated difference + GST**. The old subscription is cancelled at once when the new one is authenticated. Entitlement moves up immediately (§5.2) |
| **Downgrade at renewal** | PATCH `cycle_end` (card only) | ✘ for UPI | **Switch:** a new subscription on the lower plan, `start_at` = period end, no add-on. The old one gets a deferred cancel. `pendingPlanId` as today (§5.3) |
| **"Keep Pro"** (undo a scheduled downgrade) | — | ✔ (our side) | Cancel the new, still-`authenticated` subscription. The old one's deferred cancel is cleared (it hasn't been executed yet, §4.2) |
| **Cancel at period end / resume** | `cancel` with `cancel_at_cycle_end` (no documented undo) | ~ | **Deferred cancel:** the flag is set locally; a job cancels at Razorpay `RZP_CANCEL_LEAD_HOURS` (72) before `charge_at`, ahead of the pre-debit notification. Resume before then just clears the flag. After that, "Resume" offers a new subscription starting at the period end (§4.2) |
| **Grace** (`BILLING_PAST_DUE_GRACE_DAYS`) | `pending` while Razorpay retries, then `halted` | ~ | On the first `subscription.pending`: `past_due`, `pastDueEndsAt = now + grace` (never extended by a repeat `pending`). Grace over while still pending → `on_hold` locally (§4.3) |
| **On hold** | `halted` (or `paused` by the customer) | ✔ | `on_hold`, as today. Entitlement falls to Free with the 7-day read-only grace |
| **Reactivation / recovery** | From `halted`: a new card authenticated, or an old invoice charged → `activated`. Not possible for UPI | ~ | "Fix payment": a switch to the same plan (new mandate) starting **now**, with the unpaid period collected as the first charge. The halted subscription is cancelled. Or, for card subscriptions only, Razorpay's invoice-payment link if Razorpay confirms it (§5.4) |
| **Customer cancels from the UPI app or bank** | `subscription.cancelled` / `.paused` | ✔ | Treated as a cancel at period end: entitled until `currentPeriodEnd`, owner email, banner |
| **One trial per owner** | n/a | ✔ | Unchanged (`trial_grants`) |
| **Yearly billing** | A yearly plan | ✔ | One Razorpay plan per interval. Pro yearly at ₹14,148.20 incl. GST stays under ₹15,000. Starter and Growth yearly too |
| **Admin: cancel now, change plan, extend trial, comp** | `cancel` (immediate); a switch needs the owner's mandate | ~ | **Admin change plan:** an admin can't approve a mandate on the owner's behalf. A downgrade by an admin = comp/price change on our side until the owner re-authorises; an upgrade by an admin = comp (`source = admin`) plus an email to the owner with a checkout link (D8) |
| **Move the plan to another business** (`movePlan`) | Notes can't be edited | ~ | It keys on our row. The Razorpay notes keep the original `restaurant_id`, and webhook matching uses `razorpay_subscription_id` first (§6.3) |
| **GST details** (GSTIN, legal name, state, pincode) | Not needed at Razorpay | ✔ | They only affect **our** invoice; there's nothing to PATCH at the gateway. Address line 1 and city are added (§8.2) |
| **Tax-exclusive prices** ("₹699 + 18% GST") | The plan amount is what's charged | ✔ | Razorpay plan amount = price × 1.18 (₹824.82). `BILLING_PRICES_TAX_EXCLUSIVE=true`; the invoice splits the tax (§8.4) |
| **Refunds** | `payments.refund(id, amount)`; `refund.*` webhooks | ✔ | Admin-only, with a reason. Every refund issues **our credit note** (§8.5) |
| **Disputes** | `payment.dispute.*` | ✔ | Recorded and an admin alert, as with Dodo's `dispute.*` |

---

## 4. Gaps and workarounds

### 4.1 Plan changes = switching subscriptions

Razorpay can't change the amount of a UPI or eMandate subscription, and maybe not of a domestic-card one either. So **every plan change, for every payment method, is one flow: a "switch"** (§5). We don't build the card-only PATCH path. It would give two behaviours depending on how the owner paid, and Razorpay's proration (per day, "days used = change day − 1", a Razorpay credit note on downgrade) would compete with our own invoices.

Proration differences we accept:

| | Dodo (today) | Razorpay switch (ours) |
|---|---|---|
| Upgrade charge | Dodo `prorated_immediately`, computed by Dodo | **We compute** `diff = round((newPrice − oldPrice) × remainingSeconds / periodSeconds)` ex-GST, plus GST. It is collected as the new subscription's upfront add-on and invoiced by us as a separate line ("Upgrade Growth → Pro, 12 Oct – 1 Nov") |
| Downgrade | Scheduled at Dodo, no refund | Scheduled on our side, no refund, **no credit note** (nothing was refunded) |
| Billing date | Kept | Kept: the new subscription's `start_at` = the old `current_end` |
| Mandate | Unchanged | **A new mandate.** The owner approves once more in their UPI app or card OTP. This is the UX cost (§13 web copy) |
| Minimum | — | A difference under ₹1 is waived (no add-on). Razorpay's minimum is ₹0.50 |

### 4.2 Deferred cancel (our side)

- `cancel` sets `cancelAtPeriodEnd = true` and `cancelRequestedAt`. **No Razorpay call yet.**
- The hourly job `billing:rzp-deferred-cancel` cancels at Razorpay (`cancel_at_cycle_end: false`, i.e. immediately) every row where:
  - `cancelAtPeriodEnd` is set, and
  - `now ≥ charge_at − RZP_CANCEL_LEAD_HOURS` (default 72 h, which is before Razorpay's 24–36 h pre-debit window).
  - Cancelling immediately at Razorpay **doesn't refund the paid period**. Our entitlement runs to `currentPeriodEnd` (resolver, unchanged).
- **Resume** before the job ran: clear the flag, and that's all. Afterwards: "Your plan ends on <date>. Continue on <plan>?" → a switch with `start_at = currentPeriodEnd`.
- **Belt and braces:** a `subscription.charged` on a row whose cancel or switch should already have happened is a **double charge**. We issue the invoice (the charge happened), immediately refund it in full with a credit note, park a `needs_attention` item and alert the admins (BE-RZP-15). Tested.
- If Razorpay confirms that a cycle-end cancel can be undone (§1.7 Q3), the job may instead call `cancel_at_cycle_end: true` at once. Same UX (D7).

### 4.3 Grace without `past_due_ends_at`

- `subscription.pending` sets `past_due`, with `pastDueEndsAt = first pending + BILLING_PAST_DUE_GRACE_DAYS` (default 7).
- A later `pending` keeps the date.
- `halted` → `on_hold` straight away.
- Grace expires while Razorpay is still retrying → the job sets `on_hold` locally, and reconcile accepts that (`on_hold` agrees with `pending|halted`).
- A later `charged` + `activated` → `active` and the grace is cleared (recovery).

### 4.4 No hosted portal

The billing page (pa22) does the portal's job:
- invoices (ours);
- the payment method (masked: `UPI · r***@okhdfc`, `Visa ·· 4242`, from the payment entity);
- "Change payment method" (a same-plan switch);
- cancel and resume.

The `portal` endpoint returns `410 ENDPOINT_RETIRED` for Razorpay rows **[API]**.

### 4.5 Customer-side control

- A UPI user can pause or cancel the mandate in their UPI app, and a card holder through their bank.
- `paused` → `on_hold` (with the copy "Payments for <business> are paused in your UPI app").
- `cancelled` → a cancel at period end.
- Neither is ever treated as fraud.

---

## 5. Flows

All flows run under the business lock (`business-billing.service.ts:178`), with the 30-minute pending-checkout hold. Everything sent to Razorpay is server-chosen.

### 5.1 New subscription (from Free or trial)

1. `POST …/billing/checkout {planSlug, interval}` → refused with `ALREADY_SUBSCRIBED` if the business has a live gateway row.
2. Ensure there's a Razorpay customer for the payer.
3. `subscriptions.create`:
   - `{plan_id: plan.rzpPlanId[interval], total_count: RZP_TOTAL_COUNT_MONTHLY (120) | _YEARLY (10), customer_notify: false (D9), start_at?: trialEnd, expire_by: now + 30 min, notes: {restaurant_id, billing_user_id, plan_slug, plan_version, env, kind: 'new'}}`.
   - Store `pendingCheckout {subscriptionId, at}`.
4. Return `{gateway: 'razorpay', keyId, subscriptionId, prefill: {name, email, contact?}, shortUrl}` **[API]**. The web opens Checkout.js (fallback: redirect to `shortUrl`).
5. The Checkout handler posts `{razorpay_payment_id, razorpay_subscription_id, razorpay_signature}` to `…/billing/checkout/confirm`.
   - The server verifies the HMAC (timing-safe) and records the payment as `pending`, **for the UX only**: "Confirming your payment…".
   - State changes only from the webhook or a server GET.
6. `subscription.authenticated` (+ `activated` + `charged`, or only `authenticated` for a future start) → §6.
7. **An abandoned checkout:** `expire_by` lapses → `expired` at Razorpay; reconcile closes the pending checkout.

### 5.2 Upgrade

1. Refuse when:
   - `past_due`/`on_hold` (`PAYMENT_PAST_DUE`);
   - `cancelAtPeriodEnd` (`CANCEL_SCHEDULED`);
   - the same plan;
   - **inside the freeze window**: `charge_at − now < RZP_SWITCH_FREEZE_HOURS` (48) → `409 RENEWAL_IN_PROGRESS`, "Plan changes open again after your renewal on <date>" **[API]**.
2. Compute `diffPaise` (§4.1) and its GST, using the same place of supply as the next invoice.
3. `subscriptions.create`:
   - `{plan_id: target, start_at: old.current_end, addons: [{item: {name: 'Upgrade proration', amount: diff + gst, currency: 'INR'}}], notes: {…, kind: 'switch_up', replaces: old_sub_id}}`;
   - **UPI is offered only if** the authorisation amount + add-on < ₹15,000 (Razorpay's rule; always true at our prices).
4. `subscription.authenticated` (with the add-on payment captured), in one transaction:
   - the old row is closed and a new row opened on the target plan, `active`, with the period copied from the old one;
   - `subscription_payments` + **a tax invoice** for the add-on;
   - an MRR `expansion`;
   - `old_rzp_subscription_id` queued for an **immediate cancel** (outbox, retried until it succeeds).
5. Old cancelled → `subscription.cancelled` for the old id is expected and `ignored` (matched by `superseded_by`).
6. At `start_at`: `activated` + `charged` on the new subscription → a normal renewal invoice.

### 5.3 Downgrade

1. The same refusals.
2. `subscriptions.create {plan_id: lower, start_at: old.current_end, notes: {kind: 'switch_down', replaces}}`.
3. `authenticated`:
   - `pendingPlanId`/`pendingPlanEffectiveAt` are set;
   - the old row gets a **deferred cancel** (§4.2);
   - the new subscription id is stored as `pending_rzp_subscription_id`.
4. "Keep <plan>": cancel the pending new subscription (it is `authenticated`, so that's allowed) and clear the pending plan and the deferred cancel.
5. At `start_at`: the deferred cancel has already run; `activated`/`charged` on the new id → the row moves to the lower plan; extras over the plan go into grace (as today).

### 5.4 Change payment method, and recovery from `halted`

- **Change method** (active): the same as a downgrade, but on the **same plan** (`kind: 'switch_method'`, `start_at = current_end`).
- **Recovery** (`past_due`/`on_hold`): `kind: 'recover'`, **no `start_at`**. The first charge is collected now and starts a new period from today; the billing date moves.
  - The old subscription (`pending`/`halted`) is cancelled when the new one is authenticated. If Razorpay refuses to cancel a halted subscription, it's left to Razorpay (it won't charge) and reconcile tracks it (`switch_incomplete`).
  - **We never charge the missed period separately.** The owner lost access while `on_hold` (D6).

### 5.5 Double-charge invariants (unit-tested, BE-RZP-15)

1. At most one Razorpay subscription per business is `active`/`pending` *and* not superseded.
2. A row's old and new subscriptions never both have a `charge_at` inside the same period.
3. A switch is refused inside the freeze window.
4. A deferred cancel runs before the pre-debit window, and the job alerts if it is late.
5. A `charged` event on a superseded or cancel-due subscription → automatic full refund + credit note + `needs_attention`.
6. Reconcile flags `switch_incomplete` (two non-terminal subscriptions for one business older than 1 h).

---

## 6. Webhook handling and event mapping

### 6.1 Endpoint

`POST /webhook/rzp-billing` (a new controller in `subscription/razorpay/`).
- Raw-body capture is registered in `main.ts` and the route added to the `GLOBAL_PREFIX_OPTIONS.exclude` list. Both are needed: Express prefix matching doesn't cover a sibling path, and `/webhook/razorpay/billing` would collide with `razorpay/:businessId`.
- `@AllowAnonymous()`, `@SkipThrottle()`, a body limit of 1 MB.

### 6.2 Pipeline (Razorpay's 5-second, disable-after-24-h contract)

1. **Verify:** HMAC-SHA256 of the raw body with `RZP_BILLING_WEBHOOK_SECRET` (and `_PREVIOUS` during a rotation), timing-safe. Fail → 401. A missing `x-razorpay-event-id` → 400.
2. **Store:** `INSERT webhook_events (provider='razorpay_billing', event_id, event_type, payload, status='pending', event_timestamp = to_timestamp(payload.created_at)) ON CONFLICT (provider, event_id) DO NOTHING`.
3. **Acknowledge 200** at once, whether the row was new or a duplicate. Never 409 or 500 for a stored event: a non-2xx counts towards disabling the webhook. Only a DB failure while storing returns 500.
4. **Process** right after the response (same process, `setImmediate`) and again from the retry job (`billing:rzp-webhook-retry`, every minute, the existing claim/reclaim semantics from `billing-webhook.service.ts:191-264`, `MAX_WEBHOOK_ATTEMPTS = 8`, then `needs_attention`).
5. **Fetch-on-process:** for `subscription.*`, the handler GETs the subscription from Razorpay and applies **that** state. The webhook is a hint. This makes order (not guaranteed by Razorpay) and replays harmless.
   - The event's own entity is used only when the GET fails transiently, and then only if `event_timestamp ≥ last_event_at`.
   - Ties within the same second are broken by state rank: `cancelled/completed > halted > pending > active > authenticated`.
6. **One transaction** per event: the state change, `subscription_payments`, **the invoice** (§8), the MRR event, `last_event_at`, and status `processed`. Cache invalidation follows the commit.

### 6.3 Matching

1. `razorpay_subscription_id`;
2. else the `pending_rzp_subscription_id` of a switch;
3. else `notes.restaurant_id` **and** `notes.env == current env`. A `kind` with no matching pending checkout or switch → `needs_attention`, never a row created out of thin air.

An event for another environment (test-mode payloads reaching prod) → `ignored`.

### 6.4 Mapping

| Razorpay event (state after GET) | Context | Our transition (platform-admin §4) |
|---|---|---|
| `subscription.authenticated` | `kind: new`, start now | Usually followed by `activated` + `charged`. Records the mandate method; no state change |
| `subscription.authenticated` | `kind: new` with `start_at` (trial conversion) | Trial row stays; `pending_rzp_subscription_id` set; banner "Pro starts on <trialEnd>" |
| `subscription.authenticated` | `switch_up` | §5.2 step 4: plan up now, add-on invoice, old cancel queued |
| `subscription.authenticated` | `switch_down` / `switch_method` / Dodo migration | §5.3 step 3, §9 |
| `subscription.authenticated` | `recover` | Followed by `charged`; old subscription cancel queued |
| `subscription.activated` | from `authenticated` | Close Free/trial/old row, open `active` (`source = razorpay`), period from `current_start/current_end`; MRR `new`/`reactivation` |
| `subscription.activated` | from `pending`/`halted` | `active`, `pastDueEndsAt = null`, grace cleared (step 7) |
| `subscription.charged` | | Advance the period; `subscription_payments` (payment id UNIQUE, amount, fee, fee tax, method); **issue the tax invoice**; email. Superseded or cancel-due → §5.5 (5) |
| `subscription.pending` | | `past_due`, `pastDueEndsAt` (§4.3); notice "Payment failed" |
| `subscription.halted` | | `on_hold`; MRR `churn`; notice |
| `subscription.paused` | customer or admin | `on_hold` (cause `paused`) |
| `subscription.resumed` | | `active` |
| `subscription.cancelled` | by our job or a switch | Expected: `ignored` (already applied) |
| `subscription.cancelled` | unexpected (customer's UPI app or bank, Razorpay dashboard) | `cancelAtPeriodEnd = true`, `canceledAt`; entitled to `currentPeriodEnd`, then Free (step 9); owner email |
| `subscription.completed` | `total_count` reached | `expired` → Free row (step 10); alert (shouldn't happen within 10 years) |
| `subscription.updated` | We never PATCH | `ignored` + admin alert (someone changed it in the dashboard) |
| `payment.captured` | subscription payment | Upsert `subscription_payments` (idempotent with `charged`) |
| `payment.failed` | | Recorded (`status = failed`, error code) for the support view; no state change |
| `payment.authorized` | | `ignored` (subscription payments are auto-captured) |
| `refund.created` / `.processed` / `.failed` | | `subscription_refunds` upsert; the credit note is issued when **we** create the refund (§8.5). `failed` → `needs_attention` |
| `payment.dispute.*` | | `billing_disputes` row + admin alert (as for Dodo) |
| `invoice.paid` / `.expired` | Razorpay's cycle invoice | `ignored` (`expired` → logged) |
| anything else | | `ignored` |

The Dodo pipeline stays as it is while Dodo rows exist (§9).

---

## 7. Reconcile job changes

`billing-reconcile.service.ts` becomes gateway-aware. Each row is read from **its own** gateway (`row.source`). The cron (03:30 IST), the lock, the "never auto-fix" rule and `billing_drifts` stay.

- **Gateway adapter:** `GatewaySubscriptionSnapshot` gains:
  - `gateway`;
  - `chargeAt`;
  - `paidCount` / `remainingCount`;
  - `planId`;
  - `amountInclTaxPaise`;
  - `method`.
- **Status agreement** for Razorpay:

  | Our status | Agrees with |
  |---|---|
  | `active` | `active`, `authenticated` (future start only) |
  | `past_due` | `pending`, `active` |
  | `on_hold` | `halted`, `paused`, `pending` (grace over) |
  | `canceled` | `cancelled` |
  | `expired` | `completed`, `expired` |

- **New drift fields** (added to `DRIFT_FIELDS`):
  - `cancel_not_executed`: `cancelAtPeriodEnd` is set, `now > charge_at − lead/2`, and Razorpay is still `active`. **Paged as urgent**;
  - `switch_incomplete`: a superseded subscription is still non-terminal at Razorpay an hour after the switch;
  - `orphan_at_gateway`: a Razorpay subscription (from paging `GET /subscriptions`) with our env's notes but no row of ours;
  - `invoice_missing`: a captured subscription payment with no `platform_invoices` row;
  - `invoice_amount`: the invoice total ≠ the payment amount, or the tax split doesn't add up;
  - `refund_without_credit_note`;
  - `plan`: the Razorpay `plan_id` ≠ the plan version's Razorpay id for the interval;
  - `amount`: Razorpay's plan amount ≠ `round(price × (1 + rate))`.
- **Ledger:** `compareLedger` (`:361`) unchanged, with `isGatewayBilled` replacing `source === 'dodo'`.
- **Settlement (P2):** a weekly pull of Razorpay settlements (`GET /settlements`, `/settlements/recon/combined`) to tie the fees and the GST on fees to `subscription_payments` (`settlement_id`, `fee_paise`, `fee_tax_paise`). An optional admin "Fees and settlements" table for the CA.
- Rate: Razorpay's API rate limits aren't published per endpoint. Batches of 10 with a 200 ms pause, as now.

---

## 8. Our GST invoicing design (BE-INV)

Applies to every Razorpay charge from day one. It is gateway-agnostic, so it could also cover a non-merchant-of-record Dodo (`DODO_MERCHANT_OF_RECORD=false`).

### 8.1 Seller identity

`PLATFORM_SELLER_*` env, **snapshotted onto every invoice** (an env change never rewrites a past invoice):
- legal name;
- trade name;
- GSTIN (validated at boot: format, checksum, state code = `PLATFORM_GST_STATE_CODE`);
- the full address;
- PAN (derived from the GSTIN);
- CIN;
- the email shown on invoices;
- the signatory name.

Boot refuses `BILLING_GATEWAY=razorpay` in production without them.

### 8.2 Buyer identity

From the business's billing details (pa22, prefilled from tax settings and the address):
- the legal name;
- the GSTIN (optional, format + checksum);
- **the state (required)**;
- address line 1 (required for B2B);
- city;
- pincode.

The GSTIN's state code must equal the chosen state, otherwise `400 BILLING_DETAILS_INVALID`: "Your GSTIN is registered in Karnataka; choose Karnataka". The GSTIN and legal name stay encrypted (`billing-identity.ts`). The buyer snapshot on the invoice is encrypted the same way (CLAUDE.md: anything copying this data elsewhere encrypts it too).

### 8.3 When an invoice is issued

- **One invoice per captured charge:** a renewal (`subscription.charged`), the first charge, an upgrade add-on (`authenticated` with an add-on), a recovery charge.
- It's issued inside the webhook transaction that records the payment, so a failed transaction never uses up a number.
- The date = the payment's `captured_at` in IST (that decides the FY).
- The supply period is printed (`current_start` – `current_end`).
- No invoice for a ₹0 authorisation or for the refundable authorisation amount.

### 8.4 Amounts and tax

- **The plan price is ex-GST** (`priceMonthly` = ₹699.00). The Razorpay plan amount = `round(69900 × 1.18)` = 82482 paise.
- **The charged amount is the source of truth.** `taxable = round(charged / 1.18)` and `tax = charged − taxable`, so the invoice always adds up to the paisa to what Razorpay took.
- **Intra-state** (place-of-supply state = ours): `CGST = round(tax / 2)`, `SGST/UTGST = tax − CGST`.
- **Inter-state:** `IGST = tax`.
- The rate is snapshotted (`BILLING_GST_RATE_PERCENT`). A GST rate change needs new Razorpay plans **and new mandates** for UPI subscriptions (§14 R6).

### 8.5 Numbering and credit notes

- **Series** (≤ 16 characters, consecutive, unique per FY, reset each 1 April IST):
  - invoices: `PLATFORM_INVOICE_PREFIX/FY/NNNNNN`, e.g. `OC/26-27/000123` (15 characters);
  - credit notes: a separate series, `OCCN/26-27/00012`.
- Allocated through `platform_invoice_counters (series, financial_year, last_number)` with `UPDATE … SET last_number = last_number + 1 RETURNING` inside the issuing transaction. This copies `assignInvoiceNumberInTx`'s pattern (`tax/utils/invoice-number.ts:58`) and reuses `financialYearFor` / `formatInvoiceNumber` (`:22`, `:45`), with a 6-digit pad.
- **Gapless by construction.** An invoice is never deleted or edited. A mistake is corrected with a credit note and a new invoice.
- **Credit notes:**
  - created when **we** create a refund: an admin refund with a reason, or the double-charge guard;
  - pro-rata to the original invoice (taxable and each tax head);
  - linked to `original_invoice_id`.
  - Refused after **30 November of the following FY**: `409 CREDIT_NOTE_WINDOW_CLOSED`, which means a refund without a GST credit note and is shown to the admin as "talk to the CA" (D11).
  - Proration on a switch needs **no** credit note (we never refund on a switch).

### 8.6 IRN readiness (e-invoicing)

- `platform_invoices` has these columns:
  - `einvoice_status` (`not_required` | `pending` | `registered` | `failed` | `cancelled`);
  - `irn`, `ack_no`, `ack_date`;
  - `signed_qr` (text);
  - `signed_invoice` (jsonb).
- An `EinvoiceProvider` interface (`register(doc) → {irn, ackNo, ackDate, signedQr}`) with **no implementation** at launch. `PLATFORM_EINVOICE_ENABLED=false` → `not_required`.
- When enabled (AATO > ₹5 crore, D13):
  - B2B invoices and credit notes are queued `pending` and registered through a GSP;
  - the PDF is rendered only after registration and carries the signed QR and IRN;
  - an alert at 25 days if not registered (the 30-day rule once AATO ≥ ₹10 crore).
  - B2C is never e-invoiced.
- The data needed for INV-01 (the e-invoice schema) is captured from day one: the seller and buyer state codes, the pincode, SAC, unit `OTH`, quantity 1, and the per-head amounts.

### 8.7 PDF and email

- **PDF:** `PdfService.generateTaxInvoice` (new, next to `generateInvoice` `:255`, pdfmake, platform brand). It shows:
  - the title "Tax Invoice" (or "Credit Note");
  - the seller block;
  - the buyer block;
  - the invoice number and date;
  - the place of supply "29 – Karnataka";
  - one line: "ocopus Growth plan, monthly, 12 Oct – 11 Nov 2026", SAC, taxable value;
  - CGST/SGST or IGST with rates;
  - the total in figures and **words** (en-IN);
  - "Tax payable on reverse charge: No";
  - the payment reference (Razorpay payment id, method);
  - the signatory line ("This is a computer-generated invoice"; DSC signing later, D15).
- Rendered on first request and cached in object storage, keyed by invoice id. Re-rendering always gives the same content because it is built from the snapshot.
- **Owner download:** `GET /business/:id/billing/invoices/:invoiceId/pdf` (BUSINESS_OWNER/FRANCHISE_OWNER, plus ACCOUNTANT read; tenant-scoped).
- **Admin download:** `GET /admin/billing/invoices/:id/pdf` (SUPER_ADMIN, audited).
- **Email:** to the billing user (and the billing email if one is set), with the PDF attached and a link to pa22, through `MailModule`, respecting `MAIL_DELIVERY`. One per invoice (`notice_deliveries` key `invoice:<id>`).

### 8.8 GST return export (for the CA)

- `buildPlatformGstReturn(invoices, creditNotes, period)` is pure and works in `Decimal`. It is the platform twin of `tax/utils/gst-return.ts:201`.
- **Output:**
  - B2B (4A) by buyer GSTIN;
  - B2CS (7) by place-of-supply state and rate;
  - B2CL (5);
  - CDNR/CDNUR (9B);
  - HSN/SAC (12, split B2B/B2C);
  - documents issued (13: per series, first and last number, total, cancelled = 0);
  - totals per head;
  - net of credit notes.
- **Admin page** "Platform GST" (`/admin/gst`): pick a month or quarter, see the figures, export CSV and JSON (the GSTR-1 offline-tool JSON in P2). Every export is audited.
- GSTR-3B: totals only (outward taxable, per-head tax). ITC is the CA's.

### 8.9 Data model (one migration in phase A)

- **`platform_invoices`:**
  - id, `kind` (`invoice` | `credit_note`), `number` UNIQUE, `series`, `financial_year`;
  - `original_invoice_id`;
  - `restaurant_id`, `subscription_id`, `payment_id` (UNIQUE per kind for invoices), `refund_id`;
  - `issued_at`, `supply_from`, `supply_to`;
  - `seller` jsonb, `buyer` jsonb (encrypted fields inside), `buyer_gstin_state`;
  - `place_of_supply_state`, `supply_type` (`intra` | `inter`), `b2b` bool, `sac`, `description`;
  - `taxable_paise`, `cgst_paise`, `sgst_paise`, `igst_paise`, `total_paise`, `rate_bp`, `currency`;
  - the e-invoice columns (§8.6);
  - `pdf_key`, `emailed_at`, `created_at`.
  - CHECK that `taxable + cgst + sgst + igst = total`, and that `intra` has no IGST.
- **`platform_invoice_counters`:** `(series, financial_year)` PK, `last_number`.
- **`subscription_payments` +:** `gateway` (`dodo` | `razorpay`), `gateway_payment_id` (UNIQUE with `gateway`; `dodo_payment_id` kept and backfilled), `method`, `fee_paise`, `fee_tax_paise`, `settlement_id`.
- **Retention:** invoices and credit notes are kept **8 years** (CGST s.36: 72 months from the annual return's due date, plus margin). A business deletion or DSR erases the buyer contact details but **not** the tax-required fields (legal name, GSTIN, address on the invoice), and the privacy policy must say so (D17, legal).

---

## 9. Migrating existing Dodo subscribers

Principles:
- **No double charge.**
- **No forced early renewal.**
- **No silent downgrade.**

Dodo can't move a mandate to Razorpay, so each payer approves once more.

### 9.1 Dual-run

- `BILLING_GATEWAY=razorpay` sends **every new checkout** to Razorpay from the cut-over date.
- The Dodo client, webhook, retry job and reconcile **keep running** for rows with `source = 'dodo'` (`BILLING_DODO_LEGACY=true`).
- Gateway choice is per row, never global, for: changes, cancel, reconcile and the admin.
- **Plan changes on Dodo rows** after cut-over aren't made at Dodo. A Dodo subscriber who changes plan does the migration switch onto the target plan (§9.2).

### 9.2 Cut-over at renewal

For each live Dodo row (`active`, not cancel-scheduled):
1. **T-14 and T-3 days** before Dodo's `next_billing_date`: an email and a pa22 banner, "Approve your <plan> payments for <business> on our new payment partner. You won't be charged until <date>", with a link to a Razorpay checkout made for this row.
   - The checkout: `subscriptions.create {plan_id: same plan version (or target), start_at: dodo.next_billing_date, notes: {kind: 'migrate', replaces_dodo: dodo_sub_id}}`. Authorisation only.
2. `subscription.authenticated` (`kind: migrate`), in one transaction:
   - store `pending_rzp_subscription_id`;
   - call Dodo `PATCH cancel_at_next_billing_date: true` (queued and retried until it succeeds; Dodo confirms through `subscription.updated`);
   - audit.
   - Dodo stops at the period end and Razorpay starts at that same instant, so there is **one charge per period**.
3. At the period end:
   - Dodo `subscription.cancelled` → the Dodo row closes;
   - Razorpay `activated` + `charged` → a new `active` row with `source = razorpay` and **our** first invoice;
   - the MRR event is `migration` (a new kind that doesn't count as new or churn, so MRR is continuous).
4. **Guard:** if Dodo didn't confirm the cancel by `next_billing_date − 24 h`:
   - cancel the Razorpay subscription (still `authenticated`, so nothing is lost);
   - let Dodo renew one more cycle;
   - restart at the next renewal;
   - admin alert.
   - Never both.
5. **Owner does nothing:**
   - Dodo keeps renewing until `DODO_SUNSET_AT` (default: the cut-over + 3 billing cycles, D18), with reminders at each renewal.
   - At the sunset, Dodo `cancel_at_next_billing_date` is set by the script and the business keeps its plan to the period end, then `comp` for `BILLING_FEATURE_GRACE_DAYS`, then Free.
   - No surprise charge; two emails before.
6. **Dodo subscribers in `past_due`/`on_hold`** at the cut-over: they get the recovery switch (§5.4) on Razorpay. The Dodo subscription is cancelled now.
7. **Invoices:** Dodo-era payments keep Dodo's `invoice_url` (Dodo was merchant of record). Our invoices start with the first Razorpay charge. pa22 lists both, labelled "Issued by Dodo Payments" and "Issued by ocopus".

### 9.3 Script and observability

- `scripts/migrate-dodo-to-razorpay.ts`: idempotent, dry-run first. It prepares the rows, sends the T-14 emails in batches and reports.
- The admin overview gets a "Migration" figure: Dodo live, approved on Razorpay, cut over, sunset pending.
- Reconcile reads both gateways during the dual-run.

### 9.4 Sunset

After the last Dodo row ends, plus a **180-day** dispute and refund tail:
- remove the Better Auth `dodopayments` plugin (`auth.config.ts:164-185`) and the `DODO_*` env;
- archive the Dodo code paths.
- **Not before** customer-order checkout through Dodo (`dodo.service.ts:297`, `DodoOrderSettlement`) has moved to the tenants' own gateways, or is explicitly kept (D19).

---

## 10. Security

- **Webhook:**
  - HMAC-SHA256 of the raw body, compared with `timingSafeEqual` on equal-length buffers (the pattern in `razorpay.service.ts:148`);
  - fail closed if the secret is missing (boot refuses `BILLING_GATEWAY=razorpay` without it in production);
  - both current and previous secrets are accepted during a rotation (`RZP_BILLING_WEBHOOK_SECRET_PREVIOUS`, removed after 24 h);
  - unsigned replays are harmless: idempotent by event id **and** fetch-on-process. A replayed old payload can't move state backwards;
  - the 1 MB body cap;
  - **no** IP allowlist as a control (Razorpay doesn't commit to IPs).
- **Checkout callback:** the signature is verified, but the callback **never** changes billing state. A forged success shows "Confirming…" until the webhook or GET says otherwise.
- **Separation:**
  - `RZP_BILLING_KEY_ID/SECRET` are not the tenants' `RAZORPAY_*`. The billing client is a separate instance in `subscription/razorpay/`, and the tenant `RazorpayService` can't reach it, or the reverse.
  - **A separate Razorpay account or sub-merchant for platform billing** (D3). The tenants' platform-level fallback should be removed (BE-RZP-20).
- **Secrets:**
  - only on the API (env or secret manager);
  - never logged (the logger redacts `key_secret`, `webhook_secret` and authorisation headers);
  - never sent to the web except `key_id`;
  - `.env.example` gets placeholders only.
- **Keys and mode:**
  - `rzp_live_` keys are refused unless `NODE_ENV=production`;
  - `rzp_test_` keys are refused in production unless `RZP_BILLING_ALLOW_TEST_KEYS=true`, which in turn is refused when `NODE_ENV=production`, so in practice never;
  - the boot log states the mode, never the key.
- **Notes:**
  - only server-written values (ids, slugs, env);
  - no PII in notes, because Razorpay echoes them;
  - the email and phone go in `prefill` only.
- **Tenant isolation:**
  - every billing query is scoped by `restaurantId`;
  - invoice PDFs by business + role;
  - an admin read of an invoice writes a platform audit row (BE-PA-01 rule).
- **PII:**
  - the buyer GSTIN and legal name are encrypted at rest on both `subscriptions` and `platform_invoices`;
  - the CA exports carry them in clear and are audited;
  - an export is a download, never an emailed attachment.

---

## 11. Env and config

| Env | Default | Meaning |
|---|---|---|
| `BILLING_GATEWAY` | `dodo` → **`razorpay`** at cut-over | Gateway for **new** checkouts: `razorpay` \| `dodo` \| `fake` (e2e; refused in production) |
| `BILLING_DODO_LEGACY` | `true` during dual-run | Keep the Dodo webhook, retry and reconcile alive for Dodo rows |
| `RZP_BILLING_KEY_ID` / `RZP_BILLING_KEY_SECRET` | — | Platform billing account (not `RAZORPAY_*`) |
| `RZP_BILLING_WEBHOOK_SECRET` (+ `_PREVIOUS`) | — | Webhook HMAC secret(s) |
| `RZP_BILLING_ALLOW_TEST_KEYS` | `false` | Allows `rzp_test_` keys outside production (staging and the opt-in e2e) |
| `RZP_BILLING_E2E_LIVE_TEST_MODE` | `false` | Opt-in suite against Razorpay **test mode** (§13.3) |
| `RZP_CANCEL_LEAD_HOURS` | `72` | Deferred cancel runs this long before `charge_at` |
| `RZP_SWITCH_FREEZE_HOURS` | `48` | No plan switch this close to a renewal |
| `RZP_TOTAL_COUNT_MONTHLY` / `_YEARLY` | `120` / `10` | Subscription length (confirm the UPI maximum, §1.7 Q4) |
| `RZP_CUSTOMER_NOTIFY` | `false` | We send the receipts and invoices; Razorpay's mandatory mandate notices are unaffected (confirm, Q6) |
| `BILLING_PRICES_TAX_EXCLUSIVE` | **`true`** with Razorpay | Plan cards say "+ 18% GST"; the plan amount = price × 1.18 |
| `BILLING_GST_RATE_PERCENT` | `18` | Snapshotted per invoice |
| `BILLING_PAST_DUE_GRACE_DAYS` | `7` | App-side grace from the first `pending` |
| `DODO_MERCHANT_OF_RECORD` | `true` | Dodo rows only. Razorpay rows always use our invoices |
| `DODO_PER_SUBSCRIPTION_TAX_ID` | `true` | Dodo rows only; irrelevant to Razorpay |
| `DODO_SUNSET_AT` | cut-over + 3 cycles | §9.2 step 5 |
| `PLATFORM_SELLER_LEGAL_NAME`, `_TRADE_NAME`, `_GSTIN`, `_ADDRESS`, `_STATE_CODE`, `_CIN`, `_INVOICE_EMAIL`, `_SIGNATORY` | — | Invoice seller block (§8.1); required with `razorpay` in production |
| `PLATFORM_SAC_CODE` | `998315` | **CA to confirm** (D10) |
| `PLATFORM_INVOICE_PREFIX` / `PLATFORM_CREDIT_NOTE_PREFIX` | `OC` / `OCCN` | ≤ 16 characters in total with the FY and the sequence |
| `PLATFORM_EINVOICE_ENABLED` | `false` | IRN registration (no provider at launch) |

`billing-config.ts` grows to cover these: one plain function, safe defaults, read on each call (tests set the env). Its header table is updated so it no longer says "the open Dodo questions".

**Plans:** `subscription_plans` gains `rzp_plan_id_monthly` and `rzp_plan_id_yearly` (UNIQUE when not null). The admin plan editor (pa-plans) validates them through `GET /plans/:id` (amount = `round(price × 1.18)`, INR, period). They are frozen once anyone is subscribed, as `dodoProductId` is today.

---

## 12. Backend items

Paths are relative to `apps/api/`. At most one migration per phase, hand-authored and applied with `db execute` + `migrate resolve`. **Not applied to staging or prod from here.** Money path: **every item below ships with unit tests.**

### 12.1 P0

| ID | Item | Phase |
|---|---|---|
| BE-INV-01 | **Tables:** `platform_invoices`, `platform_invoice_counters`, `subscription_payments` + `gateway`/`gateway_payment_id`/`method`/`fee_paise`/`fee_tax_paise`/`settlement_id` (backfill `gateway='dodo'`). CHECK constraints per §8.9 | A |
| BE-INV-02 | **Seller config** (`PLATFORM_SELLER_*`), validated at boot (GSTIN checksum via `tax-validators.ts:114`, state = GSTIN prefix); a snapshot builder | A |
| BE-INV-03 | **`platformPlaceOfSupply({buyerGstin, buyerStateCode, sellerStateCode})`** in `src/lib/billing/` (pure): B2B → GSTIN state; B2C → billing state; else seller. Spec: same state, other state, GSTIN/state mismatch refused, UT codes (UTGST label) | A |
| BE-INV-04 | **Tax split from the charged amount** (§8.4): `Decimal`, one rounding; CGST/SGST odd-paisa rule; spec over every plan price × intra/inter × 0/1/odd paise | A |
| BE-INV-05 | **Number allocation** `allocatePlatformNumber(tx, series, issuedAt)`: FY via `financialYearFor(4, at, 'Asia/Kolkata')`, ≤ 16 characters, conditional increment. Specs: 50 parallel allocations give 50 distinct consecutive numbers; 31 Mar 23:59 vs 1 Apr 00:10 IST; rollback leaves no gap | A |
| BE-INV-06 | **`issueInvoiceForPayment(tx, paymentId)`:** idempotent (UNIQUE `payment_id`), called inside the payment transaction; buyer snapshot encrypted; refuses an incomplete seller config | A |
| BE-INV-07 | **Credit notes** `issueCreditNoteForRefund(tx, refundId)`: pro-rata per head; linked; refused after 30 Nov FY+1 (`CREDIT_NOTE_WINDOW_CLOSED`) | A |
| BE-INV-08 | **PDF** `PdfService.generateTaxInvoice` (invoice and credit note, amount in words en-IN, place of supply with state name); deterministic from the snapshot; cached in object storage | A |
| BE-INV-09 | **Endpoints:** `GET /business/:id/billing/invoices` (ours + Dodo's, labelled), `GET …/invoices/:invoiceId/pdf`; admin `GET /admin/billing/invoices`, `…/:id/pdf` (audited) **[API]** | A |
| BE-RZP-01 | **Razorpay billing client** `subscription/razorpay/razorpay-billing.client.ts` (SDK `razorpay` ^2.9, a separate instance from `RZP_BILLING_*`; typed wrappers: customers, plans.fetch, subscriptions create/fetch/cancel/all, payments.fetch/refund, settlements); key/mode guard (§10) | B |
| BE-RZP-02 | **Gateway interface v2** (`billing-gateway.ts`): `createSubscription({planRef, startAt?, upfrontPaise?, notes, customer})`, `cancel(subId, {atCycleEnd})`, `getSubscription`, `listSubscriptions(cursor)`, `getPayment`, `refund(paymentId, paise, notes)`, `describePlan`, plus capability flags `{inPlaceChange, reversibleScheduledCancel, hostedPortal}`. `DodoService` is adapted (Dodo keeps its in-place paths behind the flags); `FakeBillingGateway` → `FakeRazorpayGateway` (BE-RZP-17) | B |
| BE-RZP-03 | **`source = 'razorpay'`**, `razorpay_subscription_id` UNIQUE, `razorpay_customer_id`, `pending_rzp_subscription_id`, `superseded_by`, `cancel_requested_at`, `mandate_method`, `mandate_masked`; one helper `isGatewayBilled(row)` used by `entitlement.ts`, `mrr.ts:32`, admin metrics and DTOs instead of `source === 'dodo'` / `dodoSubscriptionId` (≈115 sites, `grep`) | B |
| BE-RZP-04 | **Plans:** `rzp_plan_id_monthly/yearly` on `subscription_plans`; the plan editor validates through `describePlan`; frozen when subscribed **[API]** | B |
| BE-RZP-05 | **Checkout** (§5.1): returns `{gateway, keyId, subscriptionId, shortUrl, prefill}`; trial conversion with `start_at = trialEnd`; `expire_by`; the pending-checkout hold reused **[API]** | B |
| BE-RZP-06 | **Checkout confirm** `POST …/billing/checkout/confirm` (signature verified, UX state only) **[API]** | B |
| BE-RZP-07 | **`webhook_events`:** UNIQUE `(provider, event_id)` replacing the global UNIQUE `event_id`; `gateway_subscription_id` column (rename of `dodo_subscription_id`, kept as a view-compatible alias for one release) | B |
| BE-RZP-08 | **`POST /webhook/rzp-billing`:** raw body in `main.ts`, prefix exclusion in `global-prefix.ts`, verify, store, 200, async process (§6.2); spec: bad signature 401, duplicate 200 without reprocessing, a DB error while storing 500, never 409 | B |
| BE-RZP-09 | **Event handlers** per §6.4 with fetch-on-process, a state-rank tiebreak, `needs_attention` for unmatched; the retry job `billing:rzp-webhook-retry` | B |
| BE-RZP-10 | **Invoice on charge:** the `charged`/add-on paths call BE-INV-06 in the same transaction; the email via `MailModule` (`invoice:<id>` key) | B |
| BE-RZP-11 | **Switch engine** (§5.2–5.4): proration maths (spec: start, middle, last day, yearly, ₹1 waiver), freeze window (`RENEWAL_IN_PROGRESS`), `switch_up/down/method/recover`, the outbox-retried old-subscription cancel **[API]** | C |
| BE-RZP-12 | **Deferred cancel** (§4.2): `cancel`/`resume` local; the hourly `billing:rzp-deferred-cancel` with a CronLock; late-run alert | C |
| BE-RZP-13 | **App-side grace** (§4.3) in the handlers and the hourly job | C |
| BE-RZP-14 | **Admin actions on Razorpay rows:** cancel now (gateway cancel), refund with credit note (reason required, audited), change plan = comp + owner link (D8), extend trial unchanged | C |
| BE-RZP-15 | **Double-charge guard** (§5.5): invariant specs; auto refund + credit note + `needs_attention` on a superseded or cancel-due charge | C |
| BE-RZP-16 | **Reconcile v2** (§7): per-row gateway, the Razorpay agreement map, new drift fields, `orphan_at_gateway` via paged list, `cancel_not_executed` paged as urgent | D |
| BE-RZP-17 | **`FakeRazorpayGateway`** (§13.1): network-free, emits **HMAC-signed** Razorpay-shaped events to `/webhook/rzp-billing` through HTTP (the real verify path), time travel, failure scripts | B |
| BE-RZP-18 | **Dodo → Razorpay migration** (§9): `kind: migrate` checkout, Dodo scheduled cancel on authenticated, the 24-h guard, sunset handling, `migration` MRR kind, T-14/T-3/T0 notices, `scripts/migrate-dodo-to-razorpay.ts` (dry-run) | E |
| BE-RZP-20 | **Remove the tenants' platform-level Razorpay fallback** (`razorpay.service.ts:44-60,68-72`), or put it behind an explicit `RAZORPAY_PLATFORM_FALLBACK=false` default, pending D3 (legal/CA). Spec: a business without credentials gets `PAYMENT_GATEWAY_NOT_CONFIGURED` | B |

### 12.2 P1

| ID | Item | Phase |
|---|---|---|
| BE-INV-10 | **`buildPlatformGstReturn`** (§8.8) + `GET /admin/gst?from&to` + CSV/JSON export (audited) | D |
| BE-INV-11 | **E-invoice seam:** `EinvoiceProvider` interface, columns, `PLATFORM_EINVOICE_ENABLED`; no provider; spec: enabled + no provider = boot refuses | A |
| BE-INV-12 | **Billing details:** state required, address line 1 + city, GSTIN–state match (`BILLING_DETAILS_INVALID`), "applies to future invoices" **[API]** | A |
| BE-RZP-19 | **Notices:** payment failed, on hold, mandate paused or cancelled by the customer, migration reminders, invoice issued; copy with the date in IST and the amount incl. GST | C |
| BE-RZP-21 | **`portal` → 410** for Razorpay rows; `GET …/billing/payment-method` (masked) **[API]** | C |
| BE-RZP-22 | **`billing-config.ts`:** the new env, boot checks, header table rewritten | B |
| BE-RZP-23 | **Platform metrics:** collected revenue and MRR read `subscription_payments.gateway` either way; net of `fee_paise` as a separate figure ("Gateway fees") | D |

### 12.3 P2

| ID | Item | Phase |
|---|---|---|
| BE-RZP-24 | Settlement pull and fee reconciliation (§7) | D |
| BE-INV-13 | GSTR-1 offline-tool JSON export; documents-issued table | D |
| BE-INV-14 | DSC-signed PDFs (D15) | later |
| BE-INV-15 | GSP integration for IRN once D13 triggers | later |
| BE-RZP-25 | Native card PATCH for upgrades if Razorpay confirms it and we ever want a no-re-mandate path for card payers | later |

---

## 13. Web items and tests

### 13.1 Web (stacked web PR per phase; `packages/ui` primitives, tokens only)

| ID | Item | Phase |
|---|---|---|
| WEB-RZP-01 | **Checkout:** load `checkout.razorpay.com/v1/checkout.js` on demand (CSP `script-src`, `frame-src`, `connect-src` for `*.razorpay.com`); open with `{key, subscription_id, prefill, theme: --primary}`; handler → confirm → result page polls until webhook-confirmed; fallback to `shortUrl` | B |
| WEB-RZP-02 | **Mandate copy** before opening (replaces the yearly-only `EMandateNotice`): "You'll approve AutoPay of ₹824.82 a month (₹699 + 18% GST). Your bank or UPI app notifies you before each debit. Cancel any time." For a future start: "First debit on 1 Nov" | B |
| WEB-RZP-03 | **PlanCards / PlanSummary:** "+ 18% GST" (tax-exclusive on); total incl. GST on the confirm step | B |
| WEB-RZP-04 | **InvoiceList:** our invoices and credit notes (number, date, period, amount incl. GST, PDF), Dodo-era rows labelled "Issued by Dodo Payments" | A |
| WEB-RZP-05 | **BillingDetailsForm:** state required, address, GSTIN–state mismatch error inline (`Field.Error`), "Changes apply to future invoices" | A |
| WEB-RZP-06 | **Plan change UX:** upgrade shows "₹X now (prorated, incl. GST), then ₹Y a month from <date>. You'll approve a new AutoPay"; downgrade shows "From <date>"; "Keep <plan>"; freeze-window message; past due → "Fix payment" (recover) | C |
| WEB-RZP-07 | **Payment method row** (masked) + "Change payment method"; the "Manage in portal" button removed for Razorpay rows | C |
| WEB-RZP-08 | **Cancel/resume:** "Ends on <date>"; resume available until the lead time, then "Continue on <plan> from <date>" | C |
| WEB-RZP-09 | **Banners:** payment failed (grace end date), on hold, paused in the UPI app, migration "Approve your payments by <date>" | C/E |
| WEB-RZP-10 | **Admin:** PlanEditor Razorpay plan ids (monthly/yearly) with server validation; SubscriptionDrawer gateway, Razorpay ids, mandate method, switch chain; refund with credit note; drifts list shows the new fields with copy; webhooks page provider filter | C/D |
| WEB-RZP-11 | **Admin "Platform GST"** page: period stepper, `FigureStrip` per head, tables B2B/B2CS/CDN/SAC, export | D |
| WEB-RZP-12 | **Admin migration** figure and list (Dodo live / approved / cut over / sunset) | E |

### 13.2 Tests

- **API unit (mandatory, money path):**
  - BE-INV-03/04/05/07 (POS, splits, numbering under concurrency and at the FY boundary, credit-note window);
  - BE-RZP-08 (signature, duplicate, storage failure, never non-2xx for a stored event);
  - BE-RZP-09 (each §6.4 row, out-of-order pairs: `charged` before `activated`, `cancelled` before `charged`, a replayed old `activated` after `halted`);
  - BE-RZP-11 (proration table, freeze);
  - BE-RZP-12 (lead-time job, resume before and after);
  - BE-RZP-15 (every invariant);
  - BE-RZP-18 (Dodo cancel confirmed, not confirmed, owner does nothing, sunset).
- **Contract:** `pnpm contract:generate` after each API phase; client-core tests for the new checkout shape and the invoice list.
- **Web unit/component:** mandate copy amounts (paise → ₹ incl. GST); plan change states; billing details validation; Checkout.js loader (mocked `window.Razorpay`).
- **E2E (Playwright, `BILLING_GATEWAY=fake`):**
  - Free → Growth checkout → invoice PDF downloadable → number `OC/26-27/000001`;
  - trial conversion with a future start;
  - upgrade with add-on invoice;
  - downgrade + "Keep";
  - cancel + resume before and after the lead time;
  - renewal failure → grace → on hold → recover;
  - a customer-cancelled mandate;
  - the Dodo migration happy path;
  - a forged checkout callback doesn't activate;
  - ACCOUNTANT can download invoices but can't change the plan.
- **a11y:** axe on pa22, the checkout confirm and the admin GST page.

### 13.3 Fake gateway and Razorpay test mode

- **`FakeRazorpayGateway`** (BE-RZP-17) is the only gateway in CI and in the agents' e2e. `BILLING_GATEWAY=fake` is refused under production as today.
  - It keeps subscriptions in memory, with Razorpay-shaped entities (`sub_fake…`, `pay_fake…`).
  - It **signs** each event with the configured webhook secret and POSTs it to `/webhook/rzp-billing`, so the e2e exercises verify, store and process.
  - A dev-only `POST /__test__/billing/advance {businessId, to}` (registered only when the gateway is `fake` and `NODE_ENV !== 'production'`) runs renewals, failures, halts and customer cancels.
  - Fake Checkout: the web gets `gateway: 'fake'` and a fake modal that calls the confirm endpoint.
- **Razorpay test mode** is a separate, **opt-in** suite (`pnpm test:billing:rzp-test`):
  - it needs `RZP_BILLING_E2E_LIVE_TEST_MODE=true` + `rzp_test_` keys + `RZP_BILLING_ALLOW_TEST_KEYS=true`, and refuses otherwise;
  - it runs on staging (a public webhook URL; tunnels to localhost are blocked by Razorpay);
  - it is never in CI and never against live keys.
  - It covers the create → authorise (test card / `success@razorpay`) → `authenticated`/`activated`/`charged` → cancel path within the 3-day test token window.

---

## 14. Top risks

| # | Risk | Mitigation |
|---|---|---|
| R1 | **Double charge** at a switch or the Dodo cut-over | One switch engine; freeze window; deferred cancel before the pre-debit window; the 24-h Dodo guard; auto refund + credit note; urgent drift (§5.5, §9.2) |
| R2 | **Re-mandate friction:** every plan change, method change and the migration needs a new approval in the UPI app or card OTP | Copy that explains it; switches only on owner action; migration spread over 3 cycles with reminders; never cancel a paid plan for not re-approving before the sunset |
| R3 | **Our GST invoices are wrong** (head, place of supply, numbering) and the buyers' ITC suffers | Pure, specced functions; CA sign-off on a sample set before go-live (B3); invoices immutable, credit notes only |
| R4 | **Webhook disabled** after 24 h of failures | Store-and-ack; processing errors never surface as non-2xx; alert when no Razorpay webhook has been seen for 6 h while subscriptions are live; reconcile catches the gaps |
| R5 | **Tenant fallback key** makes ocopus an aggregator or e-commerce operator for restaurant orders | D3 / BE-RZP-20 before go-live |
| R6 | **GST rate or price change** with immutable UPI mandates | New plan versions + a planned re-mandate campaign; documented as a known cost |
| R7 | Fee terms unknown (UPI subscriptions "on request") | §1.7 in writing before phase B ships; the D1 gate |
| R8 | Razorpay KYC or website rejection delays launch | Marketing pages first (B2); separate the billing account from any tenant use |
| R9 | AATO crosses ₹5 crore (across the PAN) and IRN becomes mandatory with short notice | IRN-ready schema; a turnover check in the admin GST page (a running FY total + a warning at ₹4 crore) |
| R10 | `source === 'dodo'` coupling (≈115 sites) misses a spot and paid Razorpay rows read as Free | `isGatewayBilled` + a grep-based spec that fails on new `source === 'dodo'` outside `dodo/` |

---

## 15. Decisions (default — confirm)

Legend:
- **(CA):** needs our chartered accountant;
- **(legal):** needs legal;
- **(Razorpay):** needs Razorpay's written answer;
- **(product):** the user decides.

| # | Decision | Recommended default |
|---|---|---|
| D1 | Go-live gate | Phase B doesn't go live until §1.7 Q1–Q7 are answered in writing and the fees are acceptable. **default — confirm (Razorpay, product)** |
| D2 | Pricing basis | Plan prices ex-GST ("₹699 + 18% GST"); Razorpay plan amount = price × 1.18; the same for B2B and B2C. **default — confirm (product, CA)** |
| D3 | Platform vs tenant money | A **separate Razorpay account or sub-merchant** for platform billing; **remove the tenants' platform-level fallback** so ocopus never collects restaurant order money (s.9(5) GST, 194-O/TCS and payment-aggregator exposure). **default — confirm (legal, CA)** |
| D4 | Plan changes | Every change is a switch to a new subscription (new mandate), for all methods; no card-only PATCH path. **default — confirm (product)** |
| D5 | Trial conversion | Authorise now, first debit at trial end (`start_at`), when ≥ 24 h remain; otherwise charge now. Changes platform-admin §3.5 "a checkout during the trial starts billing at once" **[PRD]**. **default — confirm (product)** |
| D6 | Recovery | "Fix payment" starts a new period from today; the missed period isn't charged. **default — confirm (product)** |
| D7 | Cancel | Deferred on our side, executed 72 h before the renewal; resume until then. **default — confirm (Razorpay Q3 may simplify)** |
| D8 | Admin plan change on a Razorpay row | Comp on our side + an email with a checkout link; admins never create mandates. **default — confirm (product)** |
| D9 | Who notifies | `customer_notify: false`: we send the receipts and invoices; Razorpay's and the issuer's mandatory pre-debit notices continue. **default — confirm (Razorpay Q6)** |
| D10 | SAC code | **998315** (application service provisioning), 18%. Alternatives 998314 / 997331. **default — confirm (CA)** |
| D11 | Credit-note window | No GST credit note after 30 Nov FY+1; a late refund is booked without one and handled by the CA. **default — confirm (CA)** |
| D12 | Return frequency | Monthly GSTR-1 (or QRMP + IFF, so B2B customers get ITC monthly). **default — confirm (CA)** |
| D13 | E-invoicing | Not enabled at launch (AATO ≤ ₹5 crore). The CA confirms the PAN-level AATO for every FY since 2017-18; enable before crossing. **default — confirm (CA)** |
| D14 | TDS by business customers | Not supported on auto-debit; Enterprise invoiced manually if a customer must deduct (Income-tax Act 2025 s.393). **default — confirm (CA)** |
| D15 | Invoice signature | "Computer-generated invoice" statement now; DSC signing later. **default — confirm (CA)** |
| D16 | Dodo-era books | How the Dodo-era revenue (supply to Dodo as merchant of record) was and will be reported; Dodo's `invoice_url` stays the customer's invoice for those periods. **default — confirm (CA)** |
| D17 | Invoice retention vs deletion | Invoices kept 8 years; DSR deletion keeps the tax-required fields; privacy policy updated. **default — confirm (legal, CA)** |
| D18 | Migration | Re-approve at renewal; Dodo keeps renewing up to 3 cycles; then the plan ends at the period end + grace → Free. No incentive at launch. **default — confirm (product)** |
| D19 | Customer-order checkout through Dodo | Out of scope; the Dodo account stays open until it's moved or dropped. **default — confirm (product)** |
| D20 | Refund policy | Pro-rata refunds only by an admin, with a reason (no self-serve refunds); the policy page states 5–7 business days. **default — confirm (legal, product)** |
| D21 | Subscription length | `total_count` 120 monthly / 10 yearly. **default — confirm (Razorpay Q4)** |
| D22 | Yearly | Ship yearly with Razorpay (Pro yearly ₹14,148.20 incl. GST < ₹15,000). **default — confirm (product)** |
| D23 | Website for KYC | Pricing, terms, privacy, refunds, contact (address), about and shipping pages, prerendered, with the legal name matching PAN and GST. **default — confirm (legal)** |

### 15.1 Amendments to write into PRDs and briefs

- **PRD 18 / platform-admin brief:**
  - §3.3 (gateway mapping per gateway);
  - §3.5 trial conversion (D5);
  - §3.7 (we invoice; supersedes D11 there);
  - §4 steps 7, 8, 11, 12 (switch, deferred cancel, app-side grace);
  - §5 (Razorpay pipeline);
  - BIL-FR-06 copy (re-approval on plan change).
- **PRD 00 §8:** money paths add "invoice inside the payment transaction".
- **Contract:** the checkout response shape, the confirm endpoint, invoices list/PDF, payment method, the codes `RENEWAL_IN_PROGRESS`, `CREDIT_NOTE_WINDOW_CLOSED`, `BILLING_DETAILS_INVALID` (new details).

---

## 16. Build plan

One agent per phase: an API PR and a stacked web PR (the web PR never lands first). Branches from `dev`. Each agent runs the API and web from its own worktree on free ports (never 6000) and never stops the user's :3000/:5173. **No Razorpay or Dodo calls in CI, e2e or screenshots:** `BILLING_GATEWAY=fake` throughout; the Razorpay test-mode suite is opt-in on staging only.

| Phase | API PR | Web PR | Done when |
|---|---|---|---|
| **0. Blockers (user, no code)** | — | — | B1 Razorpay account (separate) + KYC + Subscriptions enabled; B2 marketing legal pages live; B3 the CA signs off D2, D10–D17 on a sample invoice set; B4 §1.7 answered in writing; B5 legal on D3 |
| **A. Our invoices** | BE-INV-01..09, -11, -12 (one migration) | WEB-RZP-04, -05 | Every payment fixture produces one invoice; 50 concurrent numbers are distinct and consecutive; FY boundary spec; credit-note pro-rata and window; PDF snapshot test; ACCOUNTANT read-only download; tenant-scope spec |
| **B. Razorpay gateway and webhook (new subscribers)** | BE-RZP-01..10, -17, -20, -22 (one migration) | WEB-RZP-01..03 | Fake e2e: Free → Growth → `charged` → invoice + email; trial conversion with `start_at`; duplicate and out-of-order events converge; a forged callback doesn't activate; bad signature 401; storage failure 500 only; live keys refused outside production |
| **C. Changes, cancel, recovery** | BE-RZP-11..15, -19, -21 | WEB-RZP-06..09, -10 (drawer, refund) | Upgrade add-on invoice + old cancel; downgrade + Keep; freeze window; deferred cancel before the lead time and resume; grace → on hold → recover; every §5.5 invariant green; a customer-cancelled mandate keeps access to the period end |
| **D. Reconcile, admin GST, metrics** | BE-RZP-16, -23, -24; BE-INV-10, -13 | WEB-RZP-10 (plans, drifts), -11 | Seeded drift for each new field; `cancel_not_executed` pages; the GST export ties to the invoices to the paisa; per-head totals equal the sum of invoices − credit notes |
| **E. Dodo migration and sunset** | BE-RZP-18 | WEB-RZP-09 (migration), -12 | Fake dual-run: approve → Dodo cancel confirmed → one charge at the boundary; unconfirmed → the Razorpay subscription is cancelled and Dodo renews; sunset path; MRR continuous (`migration` kind) |
| **F. Later** | BE-INV-14, -15, BE-RZP-25 | — | Triggered by D13 / D15 |

**Sequencing:**
- A is gateway-agnostic and can start before the Razorpay account exists.
- B needs B1 test keys only for the opt-in suite, not for CI.
- C needs B. D needs B and is better after C. E needs C and the go-live of B.
- Phases A–C each add codes to `packages/domain/src/errors.ts`: land them in order and run `pnpm contract:generate` after each rebase.
- The migration in each phase stamps after whatever is on `dev` when the phase starts.

---

## 17. Sources

All read 2026-10-11.

**Razorpay**
- [Subscriptions: create](https://razorpay.com/docs/api/payments/subscriptions/create-subscription/)
- [Update API](https://razorpay.com/docs/api/payments/subscriptions/update-subscription/)
- [Update guide](https://razorpay.com/docs/payments/subscriptions/update/)
- [Cancel](https://razorpay.com/docs/api/payments/subscriptions/cancel-subscription/)
- [Cancel an update](https://razorpay.com/docs/api/payments/subscriptions/cancel-update)
- [States](https://razorpay.com/docs/payments/subscriptions/states/)
- [FAQs](https://razorpay.com/docs/payments/subscriptions/faqs/)
- [Subscription webhooks](https://razorpay.com/docs/webhooks/subscriptions/)
- [Validate and test webhooks](https://razorpay.com/docs/webhooks/validate-test/)
- [Webhook best practices](https://razorpay.com/docs/webhooks/best-practices/)
- [Pricing](https://razorpay.com/pricing/)
- [Settlements](https://razorpay.com/docs/payments/settlements/)
- [KYC documents by business type](https://razorpay.com/docs/payments/business-types-kyc-documents/)
- [UPI AutoPay (S2S)](https://razorpay.com/docs/payments/payment-gateway/s2s-integration/recurring-payments/upi/)
- [Svix review of Razorpay webhooks](https://www.svix.com/blog/reviewing-razorpay-webhook-docs/)

**RBI**
- [E-Mandate Framework 2026 (TaxGuru text)](https://taxguru.in/rbi/rbi-issues-consolidated-directions-digital-payments-e-mandate-framework-2026.html)
- [Conventus Law summary](https://conventuslaw.com/report/rbis-digital-payments-e-mandate-framework-2026-consolidated-directions-for-recurring-digital-transactions/)

**GST and tax** (secondary sources; the CA confirms)
- [SAC for software (Xflowpay)](https://www.xflowpay.com/blog/gst-on-software-services)
- [TaxGarden on IT SAC codes](https://taxgarden.in/blog/gst-on-it-software-services-india-rates-sac-codes-2026)
- [e-invoice thresholds (Xflowpay)](https://www.xflowpay.com/blog/e-invoice-limit)
- [e-invoice 30-day rule](https://blog.milaogst.in/posts/e-invoicing-applicability-and-30-day-rule/)
- [s.393 replaces 194J (TaxGarden)](https://taxgarden.in/blog/income-tax-act-2025-section-393-tds-new-numbers-old-194c-194j-194q)

**Pricing context:** `pricing-research/RECOMMENDATION.md`, `pricing-research/cost-inputs.md` (2026-10-11).
