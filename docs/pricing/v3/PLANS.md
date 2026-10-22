# Luna plans v3: tier mapping and upgrade drivers

- **Date:** 2026-10-23
- **Status:** proposal; needs the user's approval before any build.
- **Inputs:**
  - `FEATURES.md` (this folder): 153 distinct features, verified in code;
  - `D:\ocopus\pricing-research\` (RECOMMENDATION, petpooja, india-restaurant-pos, low-end-and-new-entrants, cost-inputs; all researched 2026-10-11).
- All prices are per business (outlet) per month, ex-18 % GST. Yearly = 10× monthly.

## 0. Summary

1. **Prices: no change.** Free ₹0 / Starter ₹299 / Growth ₹699 / Pro ₹1,199 / Enterprise custom.
   - Research supports the price points (RECOMMENDATION §3–4).
   - What's wrong is what each tier *contains*.
   - Optional, not required: publish an Enterprise anchor of "from ₹2,499 per outlet" (§6).
2. **The problem.** Since 2026-10-11 we shipped online ordering, the consumer app, reviews, guest page themes, offline selling, the LAN hub, native apps, attendance and accounting exports. Almost all of it landed ungated, so it is on Free (FEATURES.md "What this shows").
   - **Free → Starter:** the only walls are 300 bills and 2 users.
   - **Growth → Pro:** the only additions are email campaigns and the assistant.
   - Nothing limits devices.
3. **The fix: one theme per tier, so each step has 3–6 concrete walls.**

   | Tier | Theme |
   |---|---|
   | Free | Run the counter |
   | Starter | Take orders from every table and online |
   | Growth | Run the kitchen, the stock and the regulars |
   | Pro | Automate, own the brand, never stop |
   | Enterprise | Run a chain |

4. **New value metrics:**
   - registered devices (Free 1, Starter 3, Growth and up unlimited);
   - guest-facing channels (online ordering, bookings and reviews move to Starter);
   - branding removal (Pro);
   - resilience (LAN hub failover, Pro);
   - integrations depth (accounting files, Pro; API/MCP, Enterprise);
   - AI (a Growth taster of 50 messages, Pro 1,000);
   - support level (priority support from Pro, SLA on Enterprise).
5. **Never gated, on every plan:**
   - GST invoices, credit notes, GST/HSN/14(b) exports;
   - data export, DSR and privacy requests;
   - 2FA, audit, staff money visibility;
   - cash drawer and manager approvals (they are fraud control);
   - KOT and printing in hi/mr;
   - basic offline on the one Free device;
   - e-invoicing, when it becomes real (pass-through cost).

---

## 1. Tier mapping (every feature)

Feature numbers refer to `FEATURES.md`. **Bold** marks a change from today.

### Free: ₹0, "run the counter"

| Area | Included |
|---|---|
| POS & billing | Counter POS (1.1), GST invoices (1.2), discounts (1.3), split bill (1.4), hold/park (1.5), split tender (1.6), tips (1.7), service charge (1.8), refunds and credit notes (1.9), void controls (1.10), manager approvals (1.11), cash drawer (1.12), email receipts (1.13), customer at the till (1.15), guest payment gateway keys (1.16), money visibility (1.17), search (1.18) |
| Kitchen | KOT printing (2.1), KOT in hi/mr (2.2), kitchen lifecycle (2.5) |
| Tables | Floor plan (3.1), table service (3.2), captain mode (3.3), order board (3.10), guest-order approvals (3.11), dedicated device mode (3.12) |
| Guest pages | Separate guest domain (4.1), business home (4.2), menu and dish pages (4.3), **view only: guests see the menu and the hours but cannot order online**, languages (4.9), **basic identity only (logo, cover, hours, about, contact, social links)**, "Powered by Luna" (4.10) |
| Finance & tax | GST summary and export (12.3), tax settings (12.4), **generic CSV accounting export (12.6, CSV only)**, payments ledger (12.7), exports (12.8), offline invoice numbering (12.9), delivery-app order entry with 14(b) (4.13) |
| Reports | Home dashboard (13.1), owner home (13.2), daily summary by email (13.5), outlets-today strip (15.2) |
| Staff | Team, roles and PINs (11.1, 11.2), staff language (11.6) |
| Devices | Web app, Android, Windows (14.1–14.3); **1 registered device** (14.4); printing (14.5); offline reads and offline selling on that device (14.6–14.8); staff push (14.11) |
| Compliance / platform | All of 18.x and 19.x (DSR, export, retention, consent, encryption, audit, 2FA, support access, languages, billing) |
| Picks | **2 of:** coupons, reservations (staff side + waitlist), expenses. Unchanged. |
| Limits | 300 bills a month; 2 users; 1 registered device; no assistant; email-only messaging |

**Why Free stays genuinely useful.**
- A single-counter café can bill, print KOTs, run tables from a captain phone logged in as the second user, file GST and keep going offline. That is about what Zoho POS Free offers (1 register, 1 management user, KOT, GST, offline). Zoho also includes inventory; we don't (Growth).
- On the other side, our floor plan is on Free, while Zoho puts tables in its ₹1,099 Signature plan (low-end-and-new-entrants.md, Zoho POS section).
- The view-only guest page with "Powered by Luna" keeps the Free tier a distribution channel for us at almost no cost.

### Starter: ₹299, "take orders from every table and online"

Everything in Free, plus:

| Upgrade driver | Features |
|---|---|
| **No caps** | Unlimited bills and users; **3 registered devices** (+₹99 per extra device) |
| **Guest ordering** | QR table ordering with anti-abuse (3.4, 3.5); call waiter (3.6); QR stands and short links (3.7); **online pickup ordering on your Luna page, zero commission (4.4)**; orders, receipts and reorder for guests (4.5); guest email + push notifications (4.11) |
| **Bookings** | Reservations + waitlist (3.8, 3.9); **online table bookings (7.1, 7.2)** |
| **Reviews** | **Visit reviews, dish thumbs, public reviews page, moderation, Google hand-off, booking reviews (6.1–6.6)** |
| **Your page, your look** | **Guest page themes: palette, banner, announcement, featured row, menu link (4.8 beyond basic identity)** |
| Money tools | Coupons (9.1), expenses + profit view (12.1, 12.2): all three picks at once |
| Staff | Shift scheduling and leave (11.3) |
| Reports | Daily summary on WhatsApp (13.6) |

### Growth: ₹699, "run the kitchen, the stock and the regulars"

Everything in Starter, plus:

| Upgrade driver | Features |
|---|---|
| **Unlimited devices** | Unlimited registered devices: KDS screens, captain phones, kiosks, boards |
| **Kitchen** | Kitchen display (2.3); kitchen stations and routing (2.4) |
| **Stock** | Inventory: items, units, recipes, counts and variance, wastage, prep, suppliers, POs and GRN (10.1–10.6) |
| **Own delivery** | Zones and bands, COD rules, drivers board, rider links, live tracking, delivery feedback (5.1–5.7) |
| **Regulars** | Loyalty points, tiers, referrals, promotions (8.2, 8.3); guest rewards view (8.4) |
| **Reports** | Full analytics (trends, heatmap, top items, peak hours, staff report) and report builder with exports (13.3, 13.4, 11.5) |
| **Staff time** | **Attendance: clock in/out and overtime (11.4)** |
| **Assistant taster** | **50 assistant messages a month (17.1)**, so owners feel what Pro gives |

### Pro: ₹1,199, "automate, own the brand, never stop"

Everything in Growth, plus:

| Upgrade driver | Features |
|---|---|
| **Assistant** | 1,000 messages a month on a small model (17.1); AI packs available |
| **Marketing** | Email campaigns and customer segments (9.2, 8.5). When credits ship (9.4), Pro includes ₹100 a month of message credits (≈ 400 WhatsApp utility or ≈ 100 WhatsApp marketing messages) and 2,000 campaign emails a month. |
| **Your brand only** | **Remove "Powered by Luna"** from guest pages, guest emails and receipts (4.10, `white-label` moves from Enterprise) |
| **Never stop** | **LAN outlet hub with failover (14.9, 14.10)**: every till keeps selling and syncing on the shop Wi-Fi when the internet drops |
| **Your CA's format** | **Tally, Zoho Books, QuickBooks and Xero export files (12.6)**; CSV stays Free |
| **Stock on autopilot** | **Auto-reorder rules and forecast/reorder suggestions (10.7, 10.8)**, once their web UI ships |
| **Priority support** | **Priority support: WhatsApp/phone, first reply within 4 business hours, onboarding call** (new, plan-only) |

### Enterprise: custom, "run a chain"

Everything in Pro, plus:

| Upgrade driver | Features |
|---|---|
| **HQ console** | **Franchise / HQ (15.3)**: central menu push, settings sync, location compare, group staff, audit trail across outlets. Needs the `apps/web` UI. |
| **Machine access** | API keys + MCP server (16.1) |
| **Own domain** | **Custom domain for guest pages (4.14, D2)** when built |
| **Scale** | 5,000 assistant messages per outlet; custom AI and credit packs; volume pricing from 5 outlets; **consolidated invoicing (15.4)** when built |
| **Assurance** | 99.9 % uptime SLA, named success manager, on-site onboarding, custom DPA |

### Not on any card

- **Deferred verticals.** Appointments, services, memberships and classes stay deferred (7.3–7.5). When salons launch, appointments map to Free/Starter in the same way as tables/QR: staff-side appointments on Free, online booking on Starter.
- **Planned items.** Show these as "coming soon" only when they are close: WhatsApp receipts (1.14), SMS/WhatsApp campaigns (9.3), customer-facing display (14.12).

---

## 2. Upgrade drivers by step

The wall is what the owner hits; the prompt is where Luna says so.

### Free → Starter (₹299)

| Wall | When it bites | Where the prompt appears |
|---|---|---|
| 300 bills a month | About 10 bills a day; any busy day | POS banner at 80 % and 100 %; online/QR orders stop at the limit (this exists today) |
| 2 users | Third staff member | Team › Invite (exists today) |
| 1 registered device | Second till, or a phone as a captain device | Pair device / Settings › Devices |
| Guests can't order online | Owner opens Settings › Online ordering, or a guest taps Order | Settings card + guest "Order at the counter" state |
| No QR ordering / bookings / reviews | Owner explores guest features | Feature cards in Settings › Features |
| Only 2 of 3 picks | Owner wants coupons and expenses and reservations | Features page |

**Why it converts.** A ₹299 Starter plan replaces a commission-taking channel and a Google Forms booking sheet. Petpooja puts QR ordering in its ₹20,000 bundle and the online ordering website in its ₹30,000 one (petpooja.md §2b–2c).

### Starter → Growth (₹699)

| Wall | When it bites |
|---|---|
| Kitchen screens (KDS) | Second cook, or a noisy printer |
| Inventory and recipes | Owner wants food cost or theft control |
| Own delivery | Delivery from the outlet's own riders, without app commission |
| Loyalty | Regulars, referrals |
| Full analytics and exports | Month-end, CA, owner away |
| More than 3 devices | KDS screen, 2 captain phones, counter |
| Attendance | Payroll disputes |
| Assistant taster (50 messages) | Lets the owner try Pro before buying it |

**Why it converts.** Each of these is a paid module elsewhere:
- KDS ≈ ₹850 a month;
- inventory ≈ ₹1,200;
- loyalty ≈ ₹900;
- delivery management ₹1,000–2,500.

Medians are from india-restaurant-pos.md §4. Growth adds ₹400 a month.

### Growth → Pro (₹1,199)

| Wall | When it bites |
|---|---|
| "Powered by Luna" on the guest page | As soon as the owner cares about the brand. This is the most common reason a business pays more for a storefront. |
| Internet drops at peak | Busy outlets with 3 or more tills. The LAN hub keeps them in sync with failover. |
| CA asks for Tally | Monthly. Tally integration is in Petpooja's ₹20k bundle and Rista Premium (petpooja.md §2b; india-restaurant-pos.md §2.2). |
| Assistant runs out after 50 messages | Owners who used the taster |
| Email campaigns and segments | Owner wants to bring regulars back |
| Stock automation | Auto-reorder and forecast |
| Priority support | Owners whose outlet depends on the till |

**Why it converts.** Pro was weak because only AI and campaigns sat there, and AI is invisible until tried. The new Pro bundles brand, resilience, accounting and support, which owners already pay for elsewhere, with AI.

### Pro → Enterprise (custom)

| Wall | When it bites |
|---|---|
| 3 or more outlets that want one menu and comparisons | The franchise/HQ console |
| An integrator, or an in-house dashboard | API keys + MCP |
| Own domain | Custom domain |
| More than 1,000 AI messages, or SLA, a contract, consolidated invoice | Procurement |

---

## 3. Limits per tier

| Limit | Free | Starter | Growth | Pro | Enterprise |
|---|---|---|---|---|---|
| Bills a month | 300 | unlimited | unlimited | unlimited | unlimited |
| Users (team seats) | 2 | unlimited | unlimited | unlimited | unlimited |
| **Registered devices** (paired app installs: tills, KDS, kiosks, boards, desktop hub) | **1** | **3** (+₹99 each) | unlimited | unlimited | unlimited |
| Online + QR orders | 0 (view-only page) | unlimited (count toward bills) | unlimited | unlimited | unlimited |
| Assistant messages a month | 0 | 0 | **50** | 1,000 | 5,000 |
| Assistant during the 14-day Pro trial | 150 for the whole trial, unchanged | — | — | — | — |
| Campaign emails a month | — | — | — | 2,000, then credits | custom |
| Included message credits a month (once the ledger ships) | — | — | — | ₹100 | custom |
| Guest OTP SMS | — | platform-paid, fair use | platform-paid | platform-paid | platform-paid |
| Image storage | fair use | fair use | fair use | fair use | fair use |

**Notes.**
- **Devices.** Users stay unlimited on paid plans, as at Petpooja and Zoho (RECOMMENDATION §6). A browser login is not a registered device, so the limit is soft by design: it targets the paired apps that offline selling, ESC/POS printing, the hub and KDS kiosk mode need.
  - Zoho POS gives 1 / 2 / 5 registers on Free / Essentials / Signature.
  - Our 1 / 3 / unlimited is more generous at every price.
  - It still creates a real Free → Starter → Growth step for multi-terminal outlets.
- **Guest OTP SMS** (₹0.16–0.25 each) stays platform-paid. It is a safety control on COD, bookings and phone verification. Watch it in the cost view. If one outlet exceeds about ₹50 a month in OTPs, switch it to WhatsApp OTP (₹0.115) first.

## 4. Add-ons

| Add-on | Price | Available on | Cost to us / rationale |
|---|---|---|---|
| Extra registered device | ₹99 a month | Starter | ≈ ₹0. Growth already includes unlimited devices, so 4 or more extra devices (₹396) push the owner to Growth (+₹400). Zoho's register add-on is ₹199 (annual figure, low-end-and-new-entrants.md, Zoho section). |
| Extra outlet | Its own plan; **15 % off the 2nd–4th outlet on the same account** (yearly) | All paid | Plans are per business. 5 or more outlets go to Enterprise. Market chain plans: Restrofi ₹9,999 for 5 outlets + ₹1,499 per extra outlet (india-restaurant-pos.md §4). |
| Message credits (prepaid wallet) | Packs of ₹500 / ₹2,000 (+5 %) / ₹5,000 (+10 %). Debits: SMS ₹0.30, WhatsApp utility ₹0.25, WhatsApp marketing ₹1.25, campaign email over the allowance ₹0.10 | Starter+ (marketing sends: Pro+) | Costs: SMS ₹0.13–0.25; WhatsApp utility ₹0.136 incl. GST; WhatsApp marketing ₹1.02 incl. GST (cost-inputs.md §3). Margin covers BSP fees and DLT. |
| AI pack | +1,000 messages ₹199 (valid 90 days) | Growth+ | Haiku-class ≈ ₹38 per 1,000 (cost-inputs.md §2.2). A larger model is only in a separate "deep" pack, never uncapped. |
| E-invoice credits | Pass-through at cost + 10 % per IRN | **All plans** | E-invoicing is legally required above ₹5 cr turnover, so it must not be tier-gated. It is only offered once the IRP/GSP integration is real; today it is simulated (12.5). |
| Setup service (optional) | ₹1,999 one-time: menu import, printer and device setup call | All | Staff time. Petpooja includes online setup; third parties charge ₹5k–15k (petpooja.md §5). |

No other paid add-ons. The "build your own" module pricing from RECOMMENDATION §4.4 stays parked. Tiers do the job, and module billing is not built.

## 5. Competitors, tier by tier

₹ per outlet per month, ex-GST. Annual prices are divided by 12.

| Our tier | Luna | Closest competitors | Read |
|---|---|---|---|
| **Free** | ₹0: POS, GST, KOT, tables + captain, 2 users, 1 device, offline, 300 bills, view-only guest page | **Zoho POS Free** ₹0: 1 register, 1 management user, KOT, inventory, GST, offline, up to ₹12 L a year in sales. **Zobaze Restokeep** free: 1 user, 100 items. **Vyapar Table** free download. | At parity with Zoho on the basics. We win on tables and the floor plan (Zoho: Signature only). We lose on inventory. |
| **Starter** | ₹299: unlimited bills and users, 3 devices, QR ordering, **online ordering site**, online bookings, reviews, coupons, expenses, rota | **Zoho Essentials** ₹499 (QR *menu* only, 2 registers). **DineOpen Starter** ₹299 in India (QR ordering, basic inventory; pages contradict each other). **Vyapar Desktop** ≈ ₹283–400 (no QR). **Petpooja**: QR is in Ops Growth ₹20k/yr = ₹1,667; online ordering website in Mktg Growth ₹30k/yr = ₹2,500. | The cheapest plan with QR ordering *and* zero-commission online ordering *and* bookings. |
| **Growth** | ₹699: + KDS, inventory/recipes/POs, own delivery, loyalty, full analytics, attendance, unlimited devices | **Zoho Signature** ₹1,099 (tables, waiter app, recipes; no KDS named). **DineOpen** ₹899 India pages ("KDS, inventory, loyalty"). **Rista Premium** ₹20k/yr = ₹1,667 (KDS, advanced inventory, loyalty, Tally). **Petpooja Base + Ops Growth** ₹20k/yr = ₹1,667 (Base already has inventory). | About 20–60 % below every equivalent. Petpooja's Base (₹1,000) includes inventory and 90+ reports, so ours must justify itself with KDS + delivery + loyalty. |
| **Pro** | ₹1,199: + assistant 1,000, email campaigns, **no Luna branding**, **LAN hub failover**, **Tally/Zoho/QB/Xero**, auto-reorder, priority support | **Zoho Premium** ₹2,099 (loyalty, kiosks, e-way bills, ERP integration). **Petpooja Ops Growth + Mktg Core** ≈ ₹40k/yr = ₹3,333 (if bundles stack; unknown). **Petpooja Base includes an "AI Agent, unlimited queries"**. | Still well under half of the incumbent stack. **Watch:** Petpooja bundles AI in Base, so we shouldn't market AI as the only reason for Pro. Hence the Growth taster and the non-AI Pro drivers. |
| **Enterprise** | Custom (anchor "from ₹2,499" optional): HQ console, API/MCP, custom domain, SLA | **Restroworks (Posist)** ₹30–60k/yr per outlet + modules, quote only. **Petpooja Ops Scale + Mktg Scale** ≈ ₹70k/yr. **eZee Optimus** ≈ ₹2,700–5,400. | Room to price at ₹2,499–3,999 per outlet with volume terms. |

**Sources** (all in `D:\ocopus\pricing-research\`, researched 2026-10-11):
- **Petpooja:** petpooja.com/pricing (petpooja.md §2, §4).
- **Zoho POS Restaurants:** zoho.com/en-in/pos/restaurants/pricing.html (low-end-and-new-entrants.md, Zoho POS section).
- **DineOpen:** dineopen.com/pricing and India pages (same file, DineOpen section; medium confidence).
- **Rista:** SoftwareSuggest, updated 2026-09-23 (india-restaurant-pos.md §2.2).
- **Restroworks:** Techjockey and blogs (§2.1; low confidence).
- **eZee Optimus:** §2.8.
- **Add-on medians:** india-restaurant-pos.md §4 (low confidence, small samples).

Re-check Zoho and DineOpen before publishing. Both changed in the last month.

## 6. Price points: why no change

- **Starter ₹299** sits at the mainstream-brand entry band (₹250–375 a month for billing + KOT; low-end §3A). It undercuts Zoho Essentials (₹499) while adding QR and online ordering. Raising it would hand the "₹299 with QR" claim to DineOpen.
- **Growth ₹699** is under Zoho Signature (₹1,099) and DineOpen's India pages (₹899). Margins hold even at high usage (RECOMMENDATION §3: 32 % at high usage), because devices and KDS cost us nothing.
- **Pro ₹1,199.** The margin is safe with a Haiku-class assistant (54–91 %) plus ₹100 of included credits (−8 points at worst). It stays under the ₹15,000 e-mandate limit yearly (₹14,148 incl. GST).
- **Optional:** show "Enterprise from ₹2,499 per outlet" so chains get a number before they email. Zoho's top self-serve plan is ₹2,099. Our Pro + HQ console + SLA justifies more. Only do this if the HQ console UI ships first; otherwise keep "contact us".
- **Keep RECOMMENDATION §4.1:** default to yearly ("₹249/mo billed yearly") once `YEARLY_BILLING_ENABLED` turns on.

## 7. Fairness rules (hard constraints for this design)

1. **Never tier-gated:**
   - GST invoices, credit notes, GST/HSN/GSTR-1 export, 14(b) delivery-app GSTINs, e-invoicing when real;
   - data export, DSR, privacy requests, consent, retention;
   - 2FA, audit trail, staff money rules, support access controls;
   - cash drawer, void/discount approvals;
   - KOT, printing languages, UI languages.
2. **No data hostage.** When a feature lapses (downgrade, trial end), its data stays:
   - read-only during grace (`FEATURE_GRACE_READONLY` exists today);
   - after grace, hidden but exportable;
   - it comes back on re-upgrade.
3. **Guests are never punished for a business's plan.** A guest page whose outlet lost online ordering says "Order at the counter", never an error. Existing guest accounts, receipts and DSR rights are unaffected.
4. **Offline safety on Free.** The one Free device can sell offline. Only the multi-device LAN hub is Pro.

## 8. Migration for existing businesses

**Context.** We are pre-launch. The dev DB holds 7 real businesses (memory: dev-db-real-data). Staging/prod subscriber counts must be checked before rollout. Prices don't change, so no paying subscriber pays more.

| Who | What changes for them | Policy |
|---|---|---|
| Any Free business using online ordering, reviews, online bookings, guest themes or more than 1 device | These move to Starter | **90-day grandfather grant** (per-business feature grant with `expiresAt`). In-app banner + email at day 0, 30 days before and 7 days before. After expiry: themes revert to basic identity; guest Order button becomes "Order at the counter"; reviews stop being requested (existing ones stay visible to staff); extra devices stay paired but can't sign in to POS until the owner picks which device to keep. |
| Starter businesses using attendance | Attendance moves to Growth | 90-day grant; clock data stays exportable. |
| Growth businesses using Tally/Zoho/QB/Xero exports, LAN hub, auto-reorder | These move to Pro | 90-day grant. The hub keeps running during the grant; afterwards tills fall back to direct cloud + per-device offline (no data loss). |
| Enterprise (white label) | Branding removal moves down to Pro | No loss |
| Trials in flight (14-day Pro) | None | Trial ends → the business gets the new Free |
| The 7 real dev businesses (design partners) | — | Suggested: 6-month Pro comp via the existing `comp` subscription source, so feedback isn't skewed by walls |
| Marketing site, FAQ, plan cards | Update the copy | Plan cards regenerate from the registry; remove the delivery hide (D5) |

**Mechanics.** Use plan versioning (D22) only if a limit or price changes on a subscribed plan. Here only the device limit and the AI taster are new, so seed edits suffice. Feature moves are in the registry (code), so grandfathering needs the per-business grant table described in IMPLEMENTATION.md (PR P2).

## 9. Open questions for the user

1. **Free online ordering.** Is a view-only page on Free acceptable? The alternative is a taste of 30 guest orders a month. That adds a channel counter and gives a stronger "wow" before the wall, but the 14-day Pro trial already gives the taste.
2. **Device limit 1 / 3 / unlimited**, or keep the RECOMMENDATION §6 rule of "unlimited terminals on every paid tier" and cap only Free?
3. **Growth assistant taster of 50 messages:** OK? It costs us about ₹2 a month per Growth outlet.
4. **Attendance in Growth:** OK, or keep it Free alongside the team?
5. **Publish an Enterprise "from ₹2,499" anchor**, or keep "contact us"?
6. **Priority support:** can we staff a 4-business-hour first reply? If not, call it "priority email" until we can.
