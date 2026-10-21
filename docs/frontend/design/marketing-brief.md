# Marketing site rebuild: design and build brief

> **Naming note (2026-10-13):** the product is now **Luna** by **Ocopus Labs** (`BRAND = BRANDS.luna` in `packages/brand`); the domain is still open. The brief below predates that.

- **Status:** Phase A built on feat/marketing-rebuild. The visual direction was changed on 2026-10-11 to "Product-led, calm" (§3.0). Every other §9 decision is still a default awaiting confirmation.
- **Scope:** the marketing part of [PRD 19](../prd/19-public-site-tracking.md): landing, pricing, legal, contact, about, integrations and feature pages. The display board, trackers and maintenance page are out of scope; they live in `apps/web`.
- **Builds on:** [00-foundations.md](../prd/00-foundations.md) §12 (formatting) and §13 (tokens and accessibility); [theme-options.md](theme-options.md) (Ledger palette); `packages/domain` (`feature-registry.ts`, `launch-config.ts`); `D:\ocopus\APP-FEATURES.md` (feature inventory, 2026-10-10).
- **Fixed by the user:** delete `apps/marketing` and rebuild it from scratch (no reuse of its design, copy or components). It should be an "extremely crazy" site that converts, cinematic but fast. The brand is a swappable token. The primary CTA is "Start free trial" (14-day Pro, no card). Pricing is live from the API. The market is India only, and the business types are restaurant, café, bar and food truck.

---

## 0. What exists today, and what this brief found

### 0.1 The site being deleted (`apps/marketing`, Astro 7 + Tailwind v4)

| Route | What it does | Fate |
|---|---|---|
| `/` | "One platform for the whole shop" positioning for restaurants, salons, gyms and clinics; design-partner pitch | Replaced |
| `/product` | "What's built" module list (`src/data/modules.ts`) | 301 → `/` (Phase A), then → `/features` (Phase B) |
| `/for/[slug]` | `restaurants`, `salons`, `gyms`, `clinics` (Unsplash photos, vocabulary tables) | `/for/restaurants` is rebuilt in B. The other three 301 → `/` (non-food types are out of scope at launch, PUB-FR-04) |
| `/design-partners` | Application form POSTing to an unset `PUBLIC_FORM_ENDPOINT`, with a `mailto:` fallback | 301 → `/` (no forms, PUB-FR-12) |
| `/pricing` | Hardcoded pricing copy | Rebuilt on the live plans API |
| `/about`, `/privacy`, `/terms`, `/404` | Static pages | Rebuilt (privacy and terms need legal sign-off, PUB-FR-13/14) |

- `src/data/site.ts` hardcodes the name `ocopus`, the domain `https://ocopus.in` (a placeholder, "until the domain is registered") and a personal Gmail address as the contact. The site was very likely never live on a real domain, so the redirects are hygiene rather than SEO rescue. Ship them anyway; they're free.
- The Astro font API (`fontProviders.google()`), the Tailwind v4 Vite plugin and the `marketing` package name are worth keeping as infrastructure. Nothing visual is kept.

### 0.2 Facts the build depends on (verified in code on `origin/dev`, 7339b7e4)

| Fact | Where | Consequence |
|---|---|---|
| Sign-up is `/register` on the web app. It reads `?plan=` (kept only if the slug is in `PLAN_SLUG_TIERS`: `free`, `pro`, `enterprise`), `?returnTo=` (through `safeReturnTo`) and `?email=`. It offers email and Google. | `apps/web/src/routes/(auth)/register/+page.svelte` | CTA = `{appUrl}/register?plan=pro&src=<placement>`. |
| `rememberPlanIntent` stores the plan, but **nothing calls `takePlanIntent`**. | `packages/client-core/src/storage/registry.ts` | `?plan=` currently changes nothing. That's harmless, because the trial doesn't depend on it (next row). Dependency **MKT-BE-1**. |
| The trial starts automatically when an eligible owner creates a business. It's one trial per owner, also keyed on the GSTIN. Plan `BILLING_TRIAL_PLAN_SLUG` defaults to `pro`, length `BILLING_TRIAL_DAYS` defaults to 14. The onboarding launch step shows "Pro free for N days… No card needed". | `apps/api/src/modules/subscription/subscription.service.ts`, `lib/billing/billing-config.ts`, `apps/web/src/lib/onboarding/steps/LaunchStep.svelte` | "14-day Pro trial, no card" is backed. Copy must say it applies to **your first business**, because a returning owner is ineligible. |
| `GET /api/v1/subscription/plans` is `@AllowAnonymous`, `@HttpCacheTTL(300)`, and returns `{ plans[], pricesTaxExclusive, gstRatePercent }`. Each plan has `slug, displayName, description, priceMonthly` ("2499.00", a **major-unit decimal string**), `priceYearly \| null, currency, purchasable, maxLocations, maxTeamMembers, maxOrdersPerMonth` (null = unlimited), `features` (generated from registry tiers) and `sortOrder`. | `subscription.controller.ts`, `subscription.mapper.ts` | PRD 19's fixture (`priceMonthly:'149900'`, minor units) is stale; the parser follows the API. `parsePlanCatalog` / `parsePlans` in `packages/client-core/src/account/model.ts` already parse this shape, and `formatMoney` formats it. |
| The trial length and trial plan are **not** in the plans response. | the same | Dependency **MKT-BE-2**: add `trial: { days, planSlug } \| null` to the response, so the "14 days" copy is sourced and not hardcoded (G3). |
| Billing is monthly-only at launch, and prices are shown "+18% GST" when `pricesTaxExclusive`. | APP-FEATURES §6, `PlanCatalog` | No yearly toggle at launch. Render yearly only when the API returns `priceYearly` **and** D12 flips. |
| Launch config: `IN`, `INR`, `gst_india`, `en-IN`, `Asia/Kolkata`; types `restaurant, cafe, bar, food_truck`; deferred `appointments, services, memberships, classes`. | `packages/domain/src/launch-config.ts` | Type lists and the module catalogue read this. |
| Tiers: PRO = `kds`, `ai-assistant`; ENTERPRISE = `api`, `white-label`; everything else FREE but slot-limited (`freeExtraSlots`: restaurant 3, café 2, bar 3). | `feature-registry.ts` | The pricing comparison is generated from this. |
| `delivery` is in the registry, **not** deferred, but parked (APP-FEATURES §9). The new web app has **no `/assistant` route**. Online takeaway ordering exists as routes, but only QR table ordering is launch-critical. | registry; `apps/web/src/routes/(protected)/[business]/[slug]/` | The marketing allowlist (§4.5) excludes `delivery`, `ai-assistant`, `api`, `white-label`, the franchise console and online/delivery ordering until each one is shipped in `apps/web`. |
| The offline order queue (FND-FR-65..69) is specified but **not built** in `apps/web` (no IndexedDB queue). | grep of `apps/web`, `client-core` | **No offline claim.** The FAQ says the honest thing (§1.3). |
| Built and live in `apps/web`: POS, orders, KDS (`kitchen-display`), tables, reservations, waitlist, menu, inventory, customers, loyalty, coupons, campaigns, team/rota, payments, cash drawer, expenses, GST, exports (incl. Tally), dashboard and analytics, settings, platform billing, and the QR storefront (`(store)/order`). | route tree | These are claimable once each passes the §4.5 check. |
| Gateways per business: `stripe`, `razorpay`, `dodo`. Static UPI QR at the counter. ESC/POS KOT and receipt encoding exist in the API. Tally XML / CSV / IIF exports exist. Menu bulk import exists (`POST …/menu/import`). | `payment-credentials.service.ts`, `print.service.ts`, `accounting.controller.ts`, `menu.controller.ts` | "Print KOTs to a thermal printer" is claimable only after a real-printer test (R4). Don't claim a UPI gateway or auto-reconciliation. |
| The register page links `/terms` and `/privacy` **relative to the app origin**, and `apps/web` has no such routes. | register page | Dependency **MKT-WEB-1**: `apps/web` 308s `/terms` and `/privacy` to the marketing origin (or the links become absolute from the brand module). |
| Every screenshot in `docs/frontend/design/screens/**` shows the old "Ocopus" wordmark and QA account strings ("QA E2E shots-pos", `qa.e2e+shots-…`). There are **no storefront (customer QR) screenshots** at all. | screens | Every shot used on the site is re-shot (§8). |

---

## 1. Conversion strategy

### 1.1 One audience, one action

- **Audience:** the owner-operator of one or two food outlets in India (restaurant, café, bar or cloud-kitchen-style counter, plus food trucks) who bills today on a billing book, a basic billing app, or a legacy desktop POS (Petpooja-class). They decide alone, on a phone, usually between services (15:00 to 18:00 or after 23:00). They're comfortable with UPI and WhatsApp and wary of contracts, hardware sales and "demo calls".
- **Action:** **Start free trial**, which goes to `{appUrl}/register?plan=pro&src=<placement>`. One label everywhere. The secondary action is never a competing CTA; it's "See pricing" (an internal link) or a demo you play with on the page.
- **Why a self-serve trial and not "book a demo":** the product is self-serve (setup checklist, no hardware, no sales team), and the page's live demos *are* the demo. A sales `mailto:` exists only for "more than 5 outlets" (enterprise), per PUB-FR-11/12.

### 1.2 The argument, in order

1. **"This is for my place."** Restaurant-specific from the first word, with ₹, GST, dine-in and takeaway, a table T4 and a masala dosa. Not "businesses".
2. **"I can see it works."** A real product, shown and touchable: live mini-demos and real screenshots, never mockups of features that don't exist.
3. **"It handles my headaches."** Each Indian-owner objection is answered with a shipped capability (§1.3).
4. **"It costs nothing to find out."** 14 days of Pro free on your first business, no card, a Free plan after, prices shown plus GST, and cancel any time.
5. **Start free trial.**

### 1.3 Objections and the honest answer to each

Each answer cites what backs it. Anything without a backer is left out, and the FAQ says so plainly. That honesty is itself a trust signal.

| Objection | Answer on the page | Backed by | Where |
|---|---|---|---|
| **"Will GST be right?"** | GST is worked out per item: CGST+SGST, or IGST for out-of-state customers. Every refund issues a credit note. The GST page shows the month's return (B2B, B2CL, B2CS, HSN/SAC summary) and it matches your invoices to the paisa. Invoice numbers are per outlet. Export CSV or Tally. | POS tax engine; `gst` route (fn14a); exports route (Tally) | Story beat 6 + FAQ |
| **"My customers pay by UPI."** | Cash, card, UPI or split, on one bill. Show your UPI QR on the payment screen. Connect your own Razorpay or Stripe account for online payments. | pos 11/12; settings s06-upi-qr, s05-gateways | Beat 2 demo + FAQ |
| **"Switching from my current POS is a pain."** | Setup is a checklist: menu, tables, payments and GST. Start from a menu template or import your items. Run it next to your current system for the trial; nothing is locked in, and your data exports to CSV. | onboarding steps 18–25; `menu/import`; exports | "Switching" band + FAQ. **Don't name Petpooja or any competitor** (D9). **No minutes claim** until it's measured. |
| **"What if the internet drops?"** | **Honest today:** it runs in the browser and needs a connection; a phone hotspot keeps the counter running. **When FND-FR-65..69 ship:** "Orders you take offline are kept and sent when you're back online." The copy is behind a content flag tied to that release. | not built yet | FAQ only. Never in a headline. |
| **"My staff won't learn new software."** | Staff see what they need and no money figures; managers approve voids and refunds. Photo tiles, category chips, big touch targets, and keyboard shortcuts at the counter. | roles (STAFF sees no money); POS refs; pos 22-shortcuts | Beat 2 + roles strip |
| **"Do I need to buy hardware?"** | No. Use the phone, tablet or laptop you have. The kitchen screen is any TV or tablet with a browser. Print kitchen tickets and bills (after R4 passes: "on an ESC/POS thermal printer"). | browser app; KDS; print service | FAQ + device frames |
| **"Can it send bills on WhatsApp?"** | **Not yet.** Bills print or go by email. Say so in the FAQ. No WhatsApp or SMS anywhere else (SMS deferred, PUB-FR-07/13). | — | FAQ only |
| **"It'll be expensive / hidden costs."** | Live prices from the plans API with "+18% GST" when tax-exclusive; a Free plan with its real limits (orders per month, team size, from the API); monthly, upgrade any time, downgrade at renewal; your own payment gateway, so we don't take a cut of your sales. | plans API; APP-FEATURES §6; per-business gateways | Pricing page + home price band |
| **"Is my customers' data safe?"** | Customer phone numbers and emails are encrypted and masked for staff; every profile view is logged; consent records per channel under India's DPDP Act; two-factor sign-in. | customers module; team 2FA | "Trust" strip + privacy |
| **"I have more than one outlet."** | Each outlet is its own business with its own menu, staff and plan; switch between them in one account. Owners see a per-outlet strip on the dashboard. | per-business plans; an08-home-multi-outlet | Pricing FAQ. No multi-outlet discount claim (none exists). |

### 1.4 Proof without customers

There are no customers, testimonials, logos or usage numbers. **None are fabricated, implied or placeholdered** ("Trusted by 500+ restaurants", star ratings, fake logo walls and stock-photo "owners" are all banned). Instead:

1. **The product is the proof.** Four live demos running the real flows, plus re-shot screenshots of the actual app. Each screenshot caption says what it is ("The kitchen display, dark mode, 1920 px").
2. **Specifics beat superlatives.** "Late tickets turn red at 20 minutes" and "Loyalty redemption is capped at 50% of the bill" are concrete facts from the code that a restaurateur recognises as real.
3. **A "What's built" ledger:** a plain list generated from the registry plus the §4.5 allowlist, with shipped status and plan tier. In Phase B it gets a dated changelog (only real releases).
4. **A founder note (D10):** one short, signed paragraph from a real person, with a real email address that gets answered. It's the only "human" proof that is true today.
5. **Design-partner offer, but only if it's real (D11):** "We're onboarding our first restaurants and answer every email ourselves." No discount promise unless billing supports it.

### 1.5 Trust signals that are actually true

- 14 days of Pro on your first business, no card (trial service, LaunchStep copy).
- Prices from the live plan list, shown plus GST, with a GST invoice to your GSTIN (APP-FEATURES §6).
- Cancel any time; downgrades take effect at renewal.
- Your own payment gateway, so the money goes straight to you.
- Customer data encrypted and masked; DPDP consent and erase/export on request (PRD 19 PUB-FR-13).
- Export your data any time (CSV, Tally).
- Built for India: INR, GST, IST and Indian addresses (launch config).
- A real support address from the brand module.

Not allowed: uptime figures, "bank-grade", "ISO/SOC" (none held), "#1", "trusted by", "made in India" (unverified legal entity, D10), customer counts, ratings, "AI-powered" (the assistant isn't built in the new app).

---

## 2. Information architecture

### 2.1 Pages

| Path | Phase | Purpose | Indexed |
|---|---|---|---|
| `/` | A | The cinematic product story + demos + objections + CTA | yes |
| `/pricing` | A | Live plans, comparison from the registry, pricing FAQ | yes |
| `/privacy` | A | DPDP data rights (PUB-FR-13), legal sign-off | yes |
| `/terms` | A | Terms (PUB-FR-14), legal sign-off | yes |
| `/contact` | A | `mailto:` support and sales from the brand module (PUB-FR-12), the FAQ | yes |
| `/404` | A | Not found, with "Start free trial" and "Home" | noindex |
| `/features` | B | Hub of the module pages | yes |
| `/features/pos`, `/features/kitchen-display`, `/features/tables`, `/features/qr-ordering`, `/features/menu-and-inventory`, `/features/gst-and-finance`, `/features/customers-and-loyalty`, `/features/team`, `/features/reports` | B | One page per module, each with its demo or screenshot, the real limits and the plan tier | yes |
| `/for/restaurants`, `/for/cafes`, `/for/bars`, `/for/food-trucks` | B | Generated from `LAUNCH_CONFIG.launchBusinessTypes` + `BUSINESS_TYPE_CONFIGS` (free extras slot count, default extras, the café "Seating" label) | yes |
| `/integrations` | B | From a `packages/domain` integrations config (PUB-FR-07), shipped entries only | yes |
| `/about` | B | Founder note, what we're building, how to reach us | yes |
| `/blog` | — | Only with approved posts (PUB-FR-06). Not planned. | — |

The header has four items, Product (`/#story` in A, `/features` in B), Pricing, Contact and Sign in (to `{appUrl}/login`), plus the CTA. The footer has Pricing, Contact, Privacy, Terms, Credits (Solar icon licence if icons are used), the support email and the brand line.

**Session-aware header (PUB-FR-02): changed by D6.** The marketing site is static on another origin, so it can't read the app's session cookie without a cross-origin call. The header always shows "Sign in" and "Start free trial"; a signed-in owner who clicks either lands in the app (the `(auth)` group bounces signed-in users). This is a deliberate deviation from PUB-FR-02, to be recorded in PRD 19 if confirmed.

### 2.2 Home (`/`): sections in order

> **Superseded by §3.0** (product-led, calm). The table below is the rejected first concept.

The story is **one dinner service, from opening the drawer to closing the books**. The page's colour temperature and a clock follow the day (§H.3). Each beat is one capability that's shipped.

| # | Section | Clock | Content and visual | Draft headline / copy direction |
|---|---|---|---|---|
| 0 | Header | — | Wordmark (brand module), 3 links, CTA | — |
| 1 | **Hero** | 09:00 | Left: headline, sub, CTA, a trial line. Right: the **ticket printer** (§H.4 M1) printing a real KOT for table T4. Below the fold edge: the start of the POS tablet. | **"Bills, kitchen tickets and tables. One screen, from first chai to last table."** Sub: "Restaurant software for India, with GST done per item, UPI at the counter and a kitchen display. For restaurants, cafés, bars and food trucks." CTA **Start free trial**. Under it: "Pro free for 14 days on your first outlet. No card." (days from MKT-BE-2). |
| 2 | **The counter** (POS) | 12:30 | **Demo D1, Tap to bill**: tap dishes, see the bill with CGST/SGST, pick UPI, "Send to kitchen". Real screenshot `pos/02-dine-in-order` in a tablet frame beside it on desktop. | **"Take the order in three taps."** Points: photo tiles; dine-in, takeaway and table on one bill; split by item or method; discounts with manager approval above the limit. |
| 3 | **The kitchen** (KDS) | 13:15 | **Demo D2, The pass**: tickets from D1 and D4 land here, timers run, one turns red at "20 min" (time compressed), tap to bump. Screenshot `kds/k01-queue-1920-dark` in a TV frame. The page goes into its dark "rush" phase here. | **"The kitchen sees it before the waiter walks back."** Points: stations; late tickets flagged at 20 minutes; bump and recall; an all-day item count. "Kitchen display is on Pro." |
| 4 | **The floor** (tables) | 19:30 | **Demo D3, Seat a walk-in**: a seat-accurate SVG floor from the domain floor geometry; tap a free table to seat 4, watch it fill, then "ordered" when D4 fires. Screenshot `tables/t01-floor-1440-light`. | **"Your floor plan, live: who's seated, who's ordered, who wants the bill."** Points: tables coloured by status; merge and transfer; reservations and a waitlist with quoted waits. |
| 5 | **The table orders itself** (QR) | 20:10 | **Demo D4, Scan T4**: a printed table tent with a real (local) QR beside a phone; on desktop "tap the QR", on mobile the phone is the demo. Add 2 items, place the order; the ticket flies into D2 and T4 turns "ordered" in D3. | **"Guests scan, order and you confirm. No app to download."** Points: only seated tables can order (anti-abuse); a per-table QR; the guest sees live status. |
| 6 | **Close the day** (money) | 23:30 | A scroll-built "Z-report": the drawer count with its difference, then the GST payable figure counting up, then the payments mix. Screenshots `finance/fn14a-gst-month-payable`, `finance/fn07c-close-confirm`. | **"Close the drawer and the GST is already done."** Points: cash drawer open/close with differences recorded; expenses with approvals; the GST return view matches invoices to the paisa; Tally/CSV export. |
| 7 | **Next morning** (back office) | 08:30 | Three quiet rows (not cards): stock with recipes and tolerance bands (`inventory/inv13a-count-review`); customers and loyalty (`customers/cus04-profile-overview-orders`); the owner's dashboard (`analytics/an01-home-owner`). | **"And the morning after: what sold, what's running low, who came back."** One specific line each: "Stock comes off by recipe as you sell"; "Points earned on what the customer paid"; "Today against the same day last week". |
| 8 | **Objections** | — | Two columns of question/answer rows with hairlines, from §1.3: GST, UPI, switching, internet, staff, hardware, WhatsApp, price. | **"Questions owners ask us first."** Plain answers, including "not yet". |
| 9 | **Price band** | — | One row from the live plans API: Free (limits) · Pro (price + GST) · "More than 5 outlets? Email us." Link to `/pricing`. | **"Start on Pro free. Stay on Free if it's enough."** |
| 10 | **Founder note** (D10) | — | A short signed note and the support email. | **"We answer every email ourselves."** |
| 11 | **Final CTA** | night | Full-width night panel; the KOT from the hero comes back torn off and "spiked". | **"Try it on tonight's service."** **Start free trial** + the trial line. |
| 12 | Footer | — | Links, support email, brand line, "Prices in INR, plus GST where shown." | — |

Copy rules for every section: sentence case; no "seamless", "powerful", "revolutionise", "all-in-one", "next-gen", "unlock", "supercharge", "effortless" or "AI-powered"; no rhetorical questions in headlines; numbers only when the code backs them; ₹ amounts in demos labelled "Example"; Indian English spellings (café, colour, cheque); food names from real Indian menus (masala dosa, paneer tikka, masala chai, lime soda, veg thali); one idea per sentence.

### 2.3 Pricing (`/pricing`)

1. **Header:** **"Pricing"**, with sub "Prices in rupees, per outlet, per month. Pro is free for 14 days on your first outlet." The GST line is shown when `pricesTaxExclusive`: "Prices exclude 18% GST" (rate from the API).
2. **Plan columns** (from the API, in `sortOrder`): name (API `displayName`; content may add a one-line "for" description keyed by slug, PRD 19 edge case 9), price via `formatMoney(priceMonthly, currency)` in `en-IN` (₹0 renders as "Free"), the limits (orders/month, team members; `null` → "Unlimited"), a CTA. `free`/`pro` → **Start free trial** (`plan=<slug>`); `enterprise` → "Email us" (`mailto:` sales, falling back to support, Q13). The Pro column carries "14 days free" (MKT-BE-2).
3. **"What's on each plan":** rows generated from `FEATURE_REGISTRY` ∩ the §4.5 marketing allowlist, grouped by `sidebarGroup`, with the tier shown as a check/dash per plan and the label from `labels.default`. A note under it says "Free includes 3 extras of your choice for a restaurant (2 for a café)", from `freeExtraSlots`.
4. **Add-ons:** shown only when the API returns add-on prices (Q15); otherwise the section isn't rendered.
5. **Pricing FAQ:** trial eligibility (one per owner); what happens after the trial (Free unless you choose a plan, per LaunchStep copy); GST invoice to your GSTIN; upgrades are immediate and prorated, downgrades at renewal; failed payments get 7 days of grace; one plan per outlet; your own gateway means no cut of sales.
6. **Final CTA.**

States: prices unavailable → the columns render without amounts, with "Prices are temporarily unavailable" and Retry, and the CTAs still work (PUB-FR-10). There are no fallback numbers anywhere in the repo.

### 2.4 Contact, legal, 404

- **Contact:** **"Talk to a person."** Two `mailto:` rows: support (`PUBLIC_SUPPORT_EMAIL` via the brand module) and sales (`salesEmail ?? supportEmail`), each with a prefilled subject. The FAQ follows. There's no form, no phone number and no city.
- **Privacy/terms:** markdown content files (PUB-FR-05), the content list in PUB-FR-13, and a "last updated" date from front-matter. **Blocked on legal sign-off** (R6).
- **404:** **"That page isn't on the menu."** Links to Home and Pricing, plus the CTA.

---

## 3. Visual and motion direction

### 3.0 Direction change (2026-10-11): **"Product-led, calm"**: the reference lock

The first build used the "Service Ticket" concept (§H.1–H.5 below): a day arc of four surfaces, torn-paper seams, a CSS thermal printer, a scroll clock, four chained live demos and an order spike. The user rejected it as too busy, generic and wrong in tone: *"let's keep it professional and less AI slop"*. **It is replaced completely.** §H.1–H.5 and the old §2.2 table stay below only as history; none of it is built.

**References** (Refero): the styles of sunday (sundayapp.com, restaurant payments), 7shifts (restaurant SaaS) and Mews (hospitality tech); screens of Square for Restaurants and Shopify POS.

**Primary: sunday / Shopify POS, monochrome discipline.**

| Token or rule | Value |
|---|---|
| Canvas | `#fff`. A secondary band surface is a very subtle warm near-white from the same neutral scale (not "paper"). |
| Ink | Near-black text; muted text ≈ `#6e6d6c`; hairlines ≈ `#e5e7eb`. |
| Primary CTA | A filled near-black pill (`border-radius: 9999px`) with white text, **Start free trial**. The secondary is a text link ("Sign in", "See pricing"). |
| Accent | The app's accent: Luna lime-olive `primary-ink` on white, the lime on the ink band (Ledger green until 2026-10-13). Used **only** for links, focus rings, the small eyebrow label and the pricing "Popular" marker. Never a large fill, never decoration. |
| Type | One family, **Inter** (OFL, has ₹), weights 400/500, tabular numerals for prices. No mono, serif or script. Headlines at weight 500 and normal width: −0.03em tracking at 56–64 px, −0.02em at 36–48 px. |

**Borrowed 1 (7shifts): the screenshots carry each section.** Each sits in a quiet frame: a 1 px hairline border, a 12–16 px radius and a subtle neutral backdrop. Only a thin browser bezel; no glow, tilt, 3D or floating badges. Feature sections are two columns, text and image alternating sides: an eyebrow, an H2 of 36–40 px, 2–3 lines of body copy and an optional text link.

**Borrowed 2 (Mews): the ledger rhythm.** 96–120 px between sections, content up to ~1200–1280 px wide, hairline dividers instead of cards. The FAQ is a hairline accordion (a 1 px top border per item, no boxes). There is at most one dark (ink) band, and it's for the final CTA.

**Home, in order (replaces §2.2):**
1. **Header:** wordmark, Product · Pricing · FAQ, Sign in, the pill CTA.
2. **Hero, centred:** an accent eyebrow ("POS for restaurants in India"), an H1 of about 60 px in at most two lines ("Billing, kitchen and tables for restaurants in India"), one muted subline, the pill, a muted "14 days free · no card" (days from the plans API), then one large real POS screenshot at full content width, starting just below the fold. No background imagery, gradients or blobs.
3. **Four product sections**, alternating sides: POS and billing (GST, UPI, split bills); Kitchen display; Tables and QR ordering; Reports and GST.
4. **Other capabilities:** a 4-column list (2 on mobile) for inventory, customers and loyalty, team and shifts, and expenses. Each has a Solar line icon in ink, a title and one muted line. No card backgrounds.
5. **Pricing**, live: three columns separated by hairlines, not boxed. The Pro column has a subtle neutral fill and the accent "Popular" label. "+18% GST" when tax-exclusive. The unavailable and Retry states are kept.
6. **FAQ:** the honest objections, including the "not yet" answers.
7. **Final CTA**, the one ink band; then the footer.

**Copy:** short, factual and specific, for a restaurant owner. No exclamation marks, rhetorical questions or puns, and none of: seamless, effortless, supercharge, revolutionize, unlock, elevate, game-changer, all-in-one powerhouse. Claims come only from the §4.5 allowlist.

**Motion:** only a 150–200 ms opacity and 8 px translate reveal as a section enters, off under `prefers-reduced-motion`. No scroll-driven animation.

**Rejected:** gradients, glow, glassmorphism and blobs; more than one accent; bold or condensed display type and word-swap highlights; scroll-driven animation; testimonials and logo walls (we have none, so there are no fakes); stat counters; emoji; stock photos of people; anything on the claims blocklist.

**Removed with the old concept:** the four live demos and their shared store (the code is deleted, not hidden), the founder note, the saffron and chili state colours, and the `story_beat` and `demo_*` analytics events. D19 (day arc) and D20 (demo chaining) are void. JS is about 1 KB before interaction on every page, plus the price revalidation (≈ 3 KB) where plans show.

### 3.1 Content & discoverability (SEO, GEO, AEO), 2026-10-11

The site has to be found by people searching and by AI assistants answering for them. The research below is as of 2026-10-11. §3.0's design direction doesn't change. This section sets **which pages exist, how they're written, and how they're marked up**.

**What the engines say (primary sources):**
- **There is no special "AI optimisation".** Google AI Overviews and AI Mode use the normal index. Google says there are "no additional requirements", and no AI text files or special markup are needed ([Google, AI features and your website](https://developers.google.com/search/docs/appearance/ai-features), updated 2025-12-10). The fundamentals still decide it: crawlable HTML, internal links, important facts in text, and structured data that matches what's visible.
- **Put the answer first, in chunks.** Assistants lift short, self-contained passages. Under a question-shaped heading, give a one- to two-sentence answer, then a list, table or steps ([Microsoft Advertising, Oct 2025](https://about.ads.microsoft.com/en/blog/post/october-2025/optimizing-your-content-for-inclusion-in-ai-search-answers)). The title, H1 and description should agree.
- **People-first content and E-E-A-T** ([Google, helpful content](https://developers.google.com/search/docs/fundamentals/creating-helpful-content)):
  - Each page says who wrote it, how and why.
  - Bylines are accurate.
  - Dates change only when the content does. Faking freshness is a named warning sign.
- **No doorway or scaled pages** ([Google spam policies](https://developers.google.com/search/docs/essentials/spam-policies)). Don't build near-identical pages per city or per vertical. A business-type page exists only if it says something the others don't.
- **Rich results.** Since 2023, FAQ rich results show only for government and health sites, and HowTo rich results are gone ([Google, Aug 2023](https://developers.google.com/search/blog/2023/08/howto-faq-changes)). We emit `FAQPage` and `HowTo` anyway. They're semantic, cost nothing, and answer engines read the visible Q&A regardless. The types that still render as rich results for us are Organization, BreadcrumbList, Article, SoftwareApplication and Product.
- **Core Web Vitals, at the 75th percentile:** LCP ≤ 2.5 s, INP ≤ 200 ms, CLS ≤ 0.1 ([web.dev](https://web.dev/articles/vitals)). Our own budgets (§3.6) are tighter.
- **`llms.txt`** ([llmstxt.org](https://llmstxt.org/), proposed 2024-09-03) isn't read by any major search engine today. In June 2025 Google's John Mueller said no AI system uses it. We ship it anyway: it's cheap, generated and accurate, and some agents and coding tools fetch it. We don't expect it to help rankings.

**AI crawlers (robots.txt policy).** This is a marketing site that wants to be cited, so we allow every reputable search crawler and user-triggered agent. We also allow the training crawlers. That's a policy choice: nothing on the site is private, and being in the models' knowledge is the point. To opt out of training later, add a `Disallow: /` group for the training tokens only. Search visibility isn't affected.

| Token | What it controls | Source |
|---|---|---|
| `Googlebot` | Google Search, incl. AI Overviews/AI Mode | [Google crawlers](https://developers.google.com/search/docs/crawling-indexing/google-common-crawlers) |
| `Google-Extended` | Control token only: Gemini training and grounding. Doesn't affect Search. | same |
| `Bingbot` | Bing and Copilot answers | [Bing guidelines](https://www.bing.com/webmasters/help/webmaster-guidelines-30fba23a) |
| `OAI-SearchBot` · `ChatGPT-User` · `GPTBot` | ChatGPT search · user-triggered fetches · training | [OpenAI bots](https://developers.openai.com/api/docs/bots) |
| `Claude-SearchBot` · `Claude-User` · `ClaudeBot` | Claude search · user-triggered fetches · training | [Anthropic](https://support.claude.com/en/articles/8896518) |
| `PerplexityBot` · `Perplexity-User` | Perplexity index (not training) · user-triggered fetches | [Perplexity bots](https://docs.perplexity.ai/guides/bots) |
| `Applebot` · `Applebot-Extended` | Siri, Spotlight and Safari answers · control token for Apple model training | [Apple](https://support.apple.com/en-us/119829) |

**What the competitors publish** (Petpooja, Restroworks, DotPe, Zoho POS, Gofrugal, TMBill; seen 2026-10-11):
- **Petpooja** runs a large blog, a glossary of about 260 entries in the form "X: meaning, formula and how", and 72 calculators ([blog.petpooja.com](https://blog.petpooja.com/)).
- **Restroworks** has about 30 feature pages and 15 restaurant-format pages. Its comparison pages cover global POS brands only. The tables tick every row for Restroworks and mark the other product "Unreliable", with no dates or sources ([vs Toast](https://www.restroworks.com/compare/restroworks-vs-toast-pos/)).
- **Gofrugal and TMBill** run many thin per-vertical pages. **DotPe** has no blog.
- **Prices:** DotPe, Gofrugal and TMBill don't publish prices on their own sites. Petpooja does, on [petpooja.com/pricing](https://www.petpooja.com/pricing).
- **Who ranks:** for "Petpooja alternatives" and "best restaurant POS India", aggregators and listicles come up, not vendors. For "GST on restaurant bill", tax sites come up, and they contradict each other.

**Where an honest site can stand out:**
- Dated, sourced comparisons, including a "where they're better" section.
- A GST explainer that cites CBIC and the IGST Act, with a "last checked" date.
- A tight restaurant glossary in which every entry's first sentence is the definition.
- Feature pages that state the limits and the plan tier.
- Prices in rupees on the page.

**Page system (built in `feat/marketing-content`):**

| Type | URL | Count | Rule |
|---|---|---|---|
| Feature | `/features/<slug>` + hub | One per shipped module | A real screenshot, facts from the claims allowlist, the plan tier from the registry, an FAQ, related guides |
| Business type | `/for/<type>` | The four launch types, plus quick-service | Only what's different for that type: default modules, labels, free picks. No clone pages. **No cloud-kitchen page**, because delivery and aggregator integrations aren't built. |
| Comparison | `/compare/<name>` | Petpooja, alternatives | Every competitor fact carries "as of <date>, source". No disparagement. A "where they're better" section. **Pending legal review.** |
| Guide | `/guides/<slug>` | 8–12 | Answer first, then detail. Author and reviewer line, `updated` date, numbered sources. `Article`/`TechArticle` markup, plus `HowTo` only where the steps are real. |
| Glossary | `/glossary` (one page, anchors) | About 20 terms | `DefinedTermSet` markup. The first sentence is the definition. Each term links to its feature or guide. |
| FAQ hub | `/faq` | Every page's FAQ, collected | `FAQPage` markup. Each answer links back to its page. |

**Writing rules (on top of §3.0's copy rules):**
- The first paragraph answers the page's question.
- H2s are phrased as the questions owners ask.
- Every number names its source: the app's code, the registry, the plans API, or a cited regulator.
- A guide that states the law cites CBIC, GSTN, RBI or NPCI first. Secondary sources are labelled as secondary.
- No "best", no superlatives about us, and no claim about a competitor we can't link to.

**Technical:**
- **JSON-LD per page type:**
  - Organization and WebSite. There's no SearchAction, because the site has no search.
  - SoftwareApplication, with offers only when prices were fetched.
  - Product/Offer on pricing.
  - FAQPage, HowTo, Article/TechArticle, BreadcrumbList and DefinedTermSet.
- `llms.txt` and `llms-full.txt` are generated at build from the same content and the plans snapshot.
- The sitemap takes each `lastmod` from the entry's `updated` date. Robots as above; canonicals are en-IN.
- Every page gets an OG image, breadcrumbs and a related-links component. Guides get an RSS feed, and the 404 links to the main hubs.
- No client framework. The §3.6 budgets hold on every template.

**Layout references** (Refero), all rendered in §3.0's monochrome, hairline style with no cards and no gradients:
- **Guide article** with an "In this article" rail and a hairline-separated body: TravelPerk help `f59ea71f-5712-45a7-87d1-9c0f4a8b5fca`, Zapier help `49988dbd-fac5-48b2-94bc-24b303044dba`.
- **Comparison table** plus a "how to move" steps block: Dub vs Rebrandly `3d8634b0-227f-4308-8334-94a984b2384c`.
- **Paired "strengths on each side" text:** Fibery vs X `fc04a7d6-39bb-4a07-ad77-76974f4cece9`.

> **History, superseded by §3.0.** §H.1–H.5 describe the rejected first concept.

### H.1 Aesthetic: **"Service Ticket"**

The visual language of an Indian restaurant at service: thermal-paper KOTs, rubber-stamped table numbers, the steel order spike, the pass under heat lamps, a dining room that darkens as the evening fills. It's warm paper by day and ink-black kitchen by night. It's tactile and printed, not glossy SaaS.

References and what's taken from each (refero):
- **sunday** (sundayapp.com, restaurant payments): monochrome discipline, one accent kept for state, real product framing. Taken: one-accent rule, pill CTA.
- **Savor** (savor.it): warm paper canvas, a condensed display face with negative tracking at huge sizes, no shadows. Taken: the paper canvas and the type contrast.
- **Square for Restaurants** (refero screen e01a2c1a…, e4b5159a…): the product across devices next to the copy, and a trial CTA repeated at each section end. Taken: device-paired story beats. **Not** taken: card carousels and logo walls.
- **Linear changelog / Metaview / Pipe** (dark styles): layered near-black surfaces with no shadows and one luminous accent. Taken for the night phase.
- **In-house:** Ledger palette (theme-options.md); the real app screenshots are Ledger green, so the site's accent must harmonise with them.

Rejected: purple/blue gradients, glassmorphism, 3D blobs, isometric illustrations, stock photos of smiling owners, bento grids of equal cards, emoji, floating "AI" sparkles.

### H.2 Tokens

**Type** (all OFL, self-hosted woff2, subset to Latin + **U+20B9 ₹** + U+2013/2014/2019/201C/201D; a build check fails if ₹ is missing from any shipped subset):

| Role | Face | Use |
|---|---|---|
| Display | **Bricolage Grotesque** (variable, `opsz` 12–96, `wght` 500–800; `wdth` 75–100) | Headlines at 56–160 px, tight tracking (−0.03 to −0.05 em), condensed width at the largest sizes. Its slightly wonky signage character is the "not SaaS" note. |
| Text / UI | **Instrument Sans** (variable 400–700) | Body 17/18 px, UI, tables, prices with `font-variant-numeric: tabular-nums`. |
| Ticket | **JetBrains Mono** (400/700) | KOTs, receipts, the clock, demo totals. **Verify the ₹ glyph**; if it's missing, fall back to Martian Mono or IBM Plex Mono (D4). |

Budget: three faces ≤ 95 KB woff2 total; display and text preloaded; mono loaded at `font-display: swap` with metric-matched fallbacks (`size-adjust`, `ascent-override`) so CLS stays at 0.

**Palette** (OKLCH, defined in the site's own `@theme`; the light and dark phases are separate surfaces, not a theme toggle):

| Token | Day (light) | Night (dark) | Role |
|---|---|---|---|
| `paper` | `oklch(0.975 0.012 85)` (thermal-roll cream) | `oklch(0.165 0.008 160)` (ink-green black) | Page canvas |
| `paper-2` | `oklch(0.945 0.016 85)` | `oklch(0.2 0.01 160)` | Raised bands, device bezels |
| `ink` | `oklch(0.2 0.02 160)` | `oklch(0.97 0.01 85)` | Text |
| `ink-muted` | `oklch(0.45 0.015 160)` | `oklch(0.72 0.01 85)` | Secondary text (≥ 4.5:1 on its canvas, checked) |
| `rule` | `oklch(0.86 0.012 85)` | `oklch(0.3 0.01 160)` | Hairlines |
| `accent` | Luna `primary-ink` `oklch(0.47 0.115 130)` | Lime `oklch(0.907 0.17 124)` | CTA, links, focus; matches the app |
| `heat` | `oklch(0.72 0.16 60)` (saffron) | `oklch(0.78 0.15 65)` | **Only** time pressure: the late ticket, the "rush" clock, the hero's printing LED. Never a CTA. |
| `chili` | `oklch(0.55 0.19 28)` | `oklch(0.68 0.17 28)` | **Only** the "late" state in D2, the destructive mirror of the app |

Accent discipline: one green CTA per viewport. `heat` and `chili` are state colours, as in the app. The brand module may override `accent` (§4.3) when the final brand has its own colour.

**Texture:** a 2 % monochrome noise grain as one tiny tiled AVIF (≤ 3 KB) on `paper` surfaces only, `mix-blend-mode: multiply` by day and `screen` at 1 % by night; thermal-paper "perforation" edges on ticket elements as a CSS `mask` of radial gradients; a faint dot-matrix pattern behind the clock. No texture under body text blocks (contrast).

**Shape and depth:** 14 px radius on device frames and tickets, 999 px on CTAs; no drop shadows except a single "paper lift" (`0 1px 0 rule, 0 12px 24px -16px ink/12%`) on tickets. Hairlines carry structure (the repo's minimal-cards rule).

### H.3 Motion system

The principles:
1. **The page is finished without JS.** Every section's resting state is its final state (the ticket printed, the clock at the beat's time, the screenshot visible). Motion only adds the journey to that state.
2. **CSS first.** Scroll-driven animations (`animation-timeline: view()` / `scroll()`) and `@property`-typed custom properties do the cinematic work on the compositor (transform, opacity, clip-path, filter only). They're gated by `@supports (animation-timeline: view())` **and** `@media (prefers-reduced-motion: no-preference)`. Chrome/Edge/Samsung Internet on Android (the bulk of Indian mobile traffic) get the full story; browsers without support get the resting state, which is complete.
3. **JS only for the demos**, which are interactive, not ambient.
4. **Durations and easing:** micro 120–180 ms; UI transitions 240 ms `cubic-bezier(.2,.7,.2,1)`; storytelling scrubs are tied to scroll, not time; nothing ambient loops more than once without a pause control (WCAG 2.2.2).
5. **Cross-page:** `@view-transition { navigation: auto; }` (CSS only, zero JS) with the wordmark and the CTA as named shared elements.

**The day arc (global):** one `scroll()` timeline on `<html>` drives `--daylight` (0 → 1) through four keyed stops: morning paper (beats 1–2), the lunch-rush flash to night at beat 3 (KDS), golden dusk at beat 4–5 (tables, QR: `paper` warms toward `oklch(0.93 0.03 70)`), full night at beat 6 and the final CTA. Surfaces interpolate through `color-mix(in oklch, var(--day) calc(...), var(--night))`. Text tokens flip at the midpoint so contrast never drops below 4.5:1 mid-transition (each stop is contrast-checked in CI with the computed mixes, R7).

### H.4 Signature moments (the "crazy" parts), precisely

**M1: The ticket printer (hero).** A CSS-drawn thermal printer slot. On load (motion allowed), a KOT feeds out over 1.6 s in 6 stepped "line feeds" (`steps(6)` translateY with a clip), each line appearing as it clears the slot: `KOT #0042 · T4 · 09:00`, `2 × Masala dosa`, `1 × Filter coffee — less sugar`, then a dashed rule and "Sent to: Kitchen". A saffron LED blinks twice during printing. It plays **once**. With reduced motion or without JS it's simply printed. The ticket is real DOM text (accessible, selectable), with a perforated tear edge (mask). LCP is the headline text, never the ticket.

**M2: The day clock.** A sticky mono clock in the top-right of the story (09:00 → 23:30). Its digits are an `@property --mins <integer>` animated by the page scroll timeline and rendered with CSS counters (`counter-reset: h calc(var(--mins) / 60) …`): **zero JS**. Each beat's section also prints its time statically, so the meaning survives without the animation. The clock's colon pulses in `heat` only during the rush (beat 3).

**M3: The service wipe.** In beats 2–6 the device frame is `position: sticky` and its screenshot changes by a vertical "receipt tear" `clip-path` wipe scrubbed by `view()`. On mobile, sticky stacks are replaced by one device per beat (no pinned scroll on narrow screens, R1).

**M4: One restaurant, four demos.** D1–D4 share one in-memory "service" store, so the page behaves like one connected restaurant: an order sent from D1 (counter) or D4 (guest phone) **appears as a ticket in D2 (kitchen)** and **turns its table "ordered" in D3 (floor)**. On desktop a dashed "order path" line draws between demos (SVG `stroke-dashoffset`) as a ticket travels. This is the moment that sells "one system". Each demo also works alone (deep-linked from feature pages in B).

**M5: The rush.** When the user reaches beat 3 the page hits night in about one viewport, the clock flashes saffron, and in D2 one ticket's timer runs fast to 20:00 and turns `chili` with the "Late" label (the app's real threshold). Copy beside it: "Late tickets turn red at 20 minutes." It plays once per visit; reduced motion shows the late ticket statically.

**M6: Spike it (final CTA).** The hero's ticket reappears, tears along its perforation (two clip-path halves) and drops onto a steel spike drawn in SVG, under "Try it on tonight's service." It plays once on view.

### H.5 Mini-demos: how each is built

All are Svelte 5 islands (§4.2), `client:visible` (rootMargin 200 px), hydrated **one at a time** (an idle queue, so two never hydrate in the same frame). Each renders a complete, meaningful **static SSR state** first (Astro renders the Svelte component to HTML at build), so before hydration it looks exactly like the app screenshot it stands in for. Prices are illustrative and labelled "Example". There are no network calls and no real backend.

| Demo | What the user does | Built as | Shares with the app | JS budget (gz) |
|---|---|---|---|---|
| **D1 Tap to bill** | Tap 3 of 6 photo tiles, choose a modifier on the dosa, see subtotal, CGST 2.5 % + SGST 2.5 % and total; choose Cash/UPI/Split; "Send to kitchen" | Svelte island; photo tiles are `<picture>` AVIF at 160 px; totals in integer paise | `formatMoney` from `@ocopus/client-core` (en-IN, ₹); GST split mirrors the POS rule (a unit test asserts 5 % intra-state = 2.5 + 2.5) | ≤ 9 KB |
| **D2 The pass** | Watch tickets arrive from D1/D4; tap an item to start it, "Complete" to bump; one ticket goes late | Svelte island; timers via one `requestAnimationFrame`-free 1 s interval, paused when off-screen (`IntersectionObserver`) or the tab is hidden | status vocabulary and labels from `@ocopus/domain` `orders.ts` | ≤ 7 KB |
| **D3 Seat a walk-in** | Tap a free table, choose 4 guests, see it fill; it turns "ordered" when an order for it arrives | Inline SVG floor; table shapes from `@ocopus/domain` `floor-geometry.ts` (seat-accurate, the same code as the app's floor) | floor geometry, table status labels | ≤ 8 KB |
| **D4 Scan T4** | Tap the QR (desktop) or use the phone frame (mobile); add 2 items; "Place order"; see "Sent to kitchen" | Svelte island in a CSS phone frame; the QR is a pre-rendered SVG generated at build (no QR library in the browser) that encodes `{siteUrl}/#demo-qr` (never a real storefront) | storefront look per online-ordering U01 direction, Ledger accent | ≤ 7 KB |
| Shared store + runtime | — | Svelte 5 runtime (shared chunk) + a 40-line store | — | ≤ 12 KB |

**Video:** none in Phase A. Phase B may use one ≤ 8 s floor-editor loop (`tables/t06-editor`) as AV1 + H.264 MP4, ≤ 600 KB, `preload="none"`, with a poster, play/pause, and no autoplay under reduced motion or Save-Data.

**Low-end and data-saver path:** if `prefers-reduced-motion`, `navigator.connection.saveData`, `navigator.deviceMemory ≤ 2` or `hardwareConcurrency ≤ 4` applies, a 300-byte inline script sets `<html data-lite>` before first paint. `data-lite` disables the scroll-driven day arc, sticky wipes and M4 path drawing, and demos hydrate only on first tap ("Tap to try"), not on visibility. The content is identical.

### 3.6 Performance budgets

Measured with Lighthouse mobile (Moto G Power profile, slow 4G, 4× CPU) in CI on the built `dist/` (R1), plus a manual run on a real ₹8–10k Android.

| Page | JS before interaction (gz) | Total JS (gz) | LCP | CLS | INP | TBT | Transfer, first view | Lighthouse perf |
|---|---|---|---|---|---|---|---|---|
| `/` | ≤ 2 KB (lite detector + analytics) | ≤ 45 KB (all four demos + runtime) | ≤ 2.0 s | ≤ 0.02 | ≤ 200 ms | ≤ 150 ms | ≤ 450 KB | ≥ 90 (target 95) |
| `/pricing` | ≤ 6 KB (plans revalidation island) | ≤ 8 KB | ≤ 1.8 s | ≤ 0.02 | ≤ 150 ms | ≤ 50 ms | ≤ 200 KB | ≥ 95 |
| Legal, contact, 404 | 1 KB (analytics) | 1 KB | ≤ 1.5 s | 0 | — | 0 | ≤ 120 KB | ≥ 98 |
| Feature pages (B) | ≤ 2 KB | ≤ 20 KB (one demo) | ≤ 2.0 s | ≤ 0.02 | ≤ 200 ms | ≤ 100 ms | ≤ 350 KB | ≥ 92 |

- **CSS:** ≤ 30 KB gz per page, critical CSS inlined by Astro, no CSS-in-JS.
- **Images:** Astro `<Picture>` with AVIF first and WebP fallback, explicit `width`/`height`, `sizes` per slot, `loading="lazy"` + `decoding="async"` everywhere except the first device frame (`fetchpriority="high"` only if it's in the first viewport on desktop; the LCP element stays text). Widths: 390, 780, 1200, 1600, 2400 (DPR 2 capped at 1600 on mobile). Screenshot weight targets: ≤ 70 KB per slot on mobile and ≤ 160 KB on desktop at AVIF q≈55. Crop app chrome (sidebar) where the beat doesn't need it, so text stays legible at phone widths.
- **Fonts:** ≤ 95 KB, two preloaded.
- **Third-party:** analytics only (§6), ≤ 1 KB, deferred. No chat widgets, no tag managers, no Google Fonts at runtime.
- **CI gate:** `@lhci/cli` assertions on the budgets plus an `astro build` bundle-size check that fails if any island chunk exceeds its row in §H.5.

---

## 4. Tech choice

### 4.1 Keep Astro (rebuilt app, same package name)

**Default: Astro 7, static output, delete and recreate `apps/marketing` from an empty `astro` project.** Why:
- It's static HTML by default with zero JS per page, which is exactly "looks finished before JS" and Lighthouse 90+.
- Islands with per-island hydration directives (`client:visible`, `client:idle`, `client:only`) are the right model for four isolated demos on an otherwise static page.
- The built-in `<Picture>`/`astro:assets` pipeline generates AVIF/WebP and dimensions at build, the font API self-hosts fonts, and Tailwind v4 is already wired.
- It's already in the monorepo, Turbo pipeline and CLAUDE.md commands, so there's no new deploy target.

Rejected alternatives: **SvelteKit prerender** (one framework with `apps/web`, but every page ships the Kit router and hydration runtime: ~25–30 KB baseline JS for static pages, and partial hydration is awkward); **Next.js** (heavier, a React runtime for a static site, and a third framework in the repo).

### 4.2 Islands framework: Svelte 5 (`@astrojs/svelte`)

- It's the team's framework (`apps/web`, `packages/ui`), so the demos are written in the same idiom and can import `@ocopus/domain` (floor geometry, statuses, labels, launch config) and `@ocopus/client-core` (`formatMoney`, `parsePlanCatalog`) directly.
- The Svelte 5 compiled runtime is small and shared across islands (§H.5 budgets).
- **Do not import `@ocopus/ui`** into marketing: it pulls in Bits UI and the app token sheet, and the site has its own visual system. The demos *imitate* the app's look with their own markup. (The repo's "no raw controls" rule is an `apps/web` rule; marketing still uses semantic `<button>`/`<a>` and is held to the same accessibility bar, §7.)
- `@ocopus/client-core` is source-only and side-effect-free; import only from its root entry (never `/svelte`), and only the pure functions. A lint rule in `apps/marketing` forbids importing its API clients or the TanStack/socket.io code.

### 4.3 Brand token module

- **New workspace `packages/brand`** (source-only TS, no build), exporting:

```ts
export interface Brand {
  name: string;            // "Orvia" | "Menova" | placeholder
  wordmark: string;        // path to an SVG in packages/brand/assets
  mark: string;            // square logomark SVG (favicons, OG)
  domain: string;          // "orvia.in"
  siteUrl: string;         // "https://orvia.in"
  appUrl: string;          // "https://app.orvia.in"
  tagline: string;
  supportEmail: string;
  salesEmail?: string;     // falls back to supportEmail (Q13)
  accent?: { light: string; dark: string }; // optional OKLCH override
}
export const BRANDS = { placeholder: {...}, orvia: {...}, menova: {...} } as const;
export const BRAND: Brand = BRANDS.placeholder;   // ← the one-line change
```

- `siteUrl`, `appUrl` and the emails can be overridden by build env (`PUBLIC_SITE_URL`, `PUBLIC_APP_URL`, `PUBLIC_SUPPORT_EMAIL`, `PUBLIC_SALES_EMAIL`) for staging. The env schema is validated at build (zod), and a missing support email fails the build (PRD 19 edge case 10).
- The placeholder brand is visibly neutral ("Product name", `example.in`), so nobody mistakes it for a decision. `astro.config` `site` reads `BRAND.siteUrl`.
- The **wordmark** is generated from the display font as an SVG at build (`opentype.js` → path), so a name change needs no designer. The logomark is a simple geometric "ticket" glyph that works with either name.
- **Guard:** a marketing lint step fails if `ocopus`, `Orvia`, `Menova` or `RestaurantPro` appears in `apps/marketing/src/**` outside `packages/brand` (case-insensitive, ignoring the import path `@ocopus/*`).
- **Web app adoption (D3):** `apps/web` keeps `PUBLIC_APP_NAME` for now; a parity test asserts `PUBLIC_APP_NAME` in `.env.example` equals `BRAND.name`. The later step is for web to import `packages/brand` too.

### 4.4 Live pricing: build-time fetch + client revalidation

**Default: build-time fetch, prerendered into HTML, then revalidated in the browser on view.**

1. At build, `src/lib/plans.ts` fetches `${API_ORIGIN}/api/v1/subscription/plans` (timeout 5 s, 2 retries) and parses it with `parsePlanCatalog`. The pricing page and the home price band render the amounts into static HTML (fast LCP, indexable, correct without JS).
2. A tiny island (≤ 6 KB) on `/pricing` and the home band fetches the same endpoint on view (anonymous; the API caches it 300 s). If the data differs from the build snapshot, it **replaces** the amounts in place (fixed-width tabular numerals, so CLS stays 0) and logs a `pricing_stale` event so we know a rebuild is due.
3. If the build fetch fails, the HTML renders the "Prices are temporarily unavailable" state with no amounts (PUB-FR-10), and the island tries again in the browser. **Production builds fail** when the fetch fails, unless `ALLOW_PRICELESS_BUILD=1` is set, so a bad deploy never silently removes prices.
4. A **deploy hook** rebuilds the site when a super admin edits plans. Dependency **MKT-BE-3**: the platform admin plan-update path calls `MARKETING_DEPLOY_HOOK_URL` (fire-and-forget, logged) when set. Until then, a scheduled daily rebuild in CI is the backstop.

Why not the alternatives:
- **Client-only fetch:** the prices would be missing until JS runs (fails the "finished before JS" bar), LCP would sit behind a network call, and nothing would be indexable.
- **Build-only:** stale prices persist until someone rebuilds, which is a G3 risk.
- **SSR on every request (server adapter / server islands):** adds a runtime to a static site, cold starts on a CDN function and a new failure mode, all for data that changes rarely.

The hybrid gives correct HTML, fast LCP, self-correction within one request, and no runtime server.

**CORS:** the browser revalidation needs the marketing origin in the API's comma-separated `FRONTEND_URL` (ops step, MKT-OPS-1). The endpoint is anonymous and no credentials are sent (`credentials: 'omit'`).

**Allowed claims on pricing:** amounts, currency, limits and the GST flag come only from the API; the per-plan feature rows only from the registry ∩ allowlist (§4.5); the trial days only from MKT-BE-2 (until then, from the build env `PUBLIC_TRIAL_DAYS`, which defaults to 14 and is checked by a test against the API's `billing-config.ts` default).

### 4.5 Claims allowlist (G3 enforcement)

`apps/marketing/src/content/claims.ts` lists every marketable module slug and integration, each with a `shippedIn` reference (the `apps/web` route that proves it). A unit test asserts:
- every slug exists in `FEATURE_REGISTRY` and is available to at least one of `LAUNCH_CONFIG.launchBusinessTypes`;
- no slug is in `LAUNCH_CONFIG.deferredFeatures`;
- each `shippedIn` route directory exists under `apps/web/src/routes/(protected)/[business]/[slug]/` (or `(store)` for QR);
- the denylist is never rendered: `delivery`, `ai-assistant` (until `/assistant` ships), `api`, `white-label`, `appointments`, `services`, `memberships`, `classes`, franchise, SMS, WhatsApp, offline (until FND-FR-65..69), and online takeaway/delivery ordering (D8).

The pricing table, feature pages, "What's built" ledger and integrations page render only from this list.

### 4.6 Build and deploy in the monorepo

- `apps/marketing/package.json` (name `marketing`) depends on `@ocopus/domain`, `@ocopus/client-core` and `@ocopus/brand` (all `workspace:*`). Turbo's `build` depends on `^build`, so `@ocopus/domain` builds first (tsup), and the source-only packages compile through Vite.
- `pnpm turbo run build --filter=marketing` → `apps/marketing/dist/`. Build env: `API_ORIGIN` (build-time plans fetch), `PUBLIC_API_BASE` (browser revalidation), `PUBLIC_SITE_URL`, `PUBLIC_APP_URL`, `PUBLIC_SUPPORT_EMAIL`, optional `PUBLIC_SALES_EMAIL`, `PUBLIC_POSTHOG_KEY` + `PUBLIC_POSTHOG_HOST` (PostHog lite beacon, PostHog plan PR 5; was `PUBLIC_ANALYTICS_*` for Plausible), `ALLOW_PRICELESS_BUILD`.
- **Hosting (D2): Cloudflare Pages**, a static upload of `dist/`. It has Indian PoPs (Mumbai, Delhi, Chennai, and more), free TLS, a `_redirects` file for the 301s and `_headers` for caching and security headers, preview deployments per branch, and a deploy hook URL for MKT-BE-3. Alternative: an `nginx:alpine` image in the same Docker setup as `apps/web`.
- **Origins (D1):** `https://{domain}` marketing, `https://app.{domain}` web app, `https://api.{domain}` API. `apps/web` `/` (the placeholder landing in `(public)/+page.svelte`) becomes a redirect: signed-in → `/dashboard` (PRD 19 §3), otherwise 308 → `BRAND.siteUrl` (MKT-WEB-2).
- **Headers:** `Cache-Control: public, max-age=31536000, immutable` for hashed assets, and `max-age=0, must-revalidate` for HTML; `Content-Security-Policy` with `script-src 'self'` + the analytics origin, and `connect-src` to the API origin; `Referrer-Policy: strict-origin-when-cross-origin`; `Permissions-Policy` locked down.
- **Memory:** the Astro build with image processing is the heaviest step. Process screenshots once into `src/assets/shots/` (committed AVIF/WebP masters at 2400 px) and keep the image cache in Turbo's cache to avoid re-encoding on this machine.

---

## 5. SEO

- **Language:** `<html lang="en-IN">`; `og:locale` `en_IN`; one `hreflang="en-IN"` plus `x-default` pointing at the same URL (one market, one language; the tag stops Google treating it as US English).
- **Titles and descriptions** (≤ 60 / ≤ 155 chars; `{name}` from the brand module):

| Page | Title | Description direction |
|---|---|---|
| `/` | `Restaurant POS and billing software with GST · {name}` | Billing with per-item GST, UPI, kitchen display, tables and QR ordering for Indian restaurants, cafés, bars and food trucks. 14 days of Pro free. |
| `/pricing` | `Pricing · {name}` | Plans in rupees per outlet per month, plus GST. Free plan and a 14-day Pro trial with no card. |
| `/features/kitchen-display` (B) | `Kitchen display system (KDS) for restaurants · {name}` | Tickets by station, late tickets at 20 minutes, bump and recall. |
| `/features/qr-ordering` (B) | `QR code table ordering for restaurants · {name}` | Guests scan, order and track; only seated tables can order. |
| `/for/cafes` (B) | `Café billing and POS software · {name}` | … |
| `/contact`, `/privacy`, `/terms` | `{Page} · {name}` | Plain. |

- **Keywords we can honestly rank for:** "restaurant billing software", "restaurant POS India", "GST billing software for restaurant", "KDS for restaurant", "QR code menu ordering", "café billing software", "cloud kitchen POS". Each B feature page owns one of them, in its H1 and URL.
- **OG images:** one per page, 1200×630, generated at build with Satori + resvg from a template (the wordmark, the page title in the display face, a cropped real screenshot, the paper texture). They regenerate automatically on a brand change. If Satori is too memory-hungry here, ship designed static PNGs per page and regenerate them on a brand change (D13).
- **Structured data** (JSON-LD, build time):
  - `Organization` (name, url, logo, `contactPoint` email) from the brand module, with no address until there's a legal entity;
  - `WebSite`;
  - `SoftwareApplication` (`applicationCategory: BusinessApplication`, `operatingSystem: Web`, `offers` per plan with `priceCurrency: INR`), **only** when the build fetched prices, because the schema must not state prices the page doesn't;
  - `BreadcrumbList` on B pages.
  - No `AggregateRating` or `Review` (we have none). `FAQPage` is optional and is kept only if it reflects visible content.
- **Sitemap:** `@astrojs/sitemap`, excluding 404; `robots.txt` allows all and points to the sitemap. Staging/preview builds send `X-Robots-Tag: noindex` and a disallow-all robots.
- **Canonicals** from `BRAND.siteUrl`; trailing-slash policy `never`.
- **Redirects** (`public/_redirects`, 301):

```
/product               /            301   # → /features in Phase B
/design-partners       /            301
/for/salons            /            301
/for/gyms              /            301
/for/clinics           /            301
/for/restaurants       /            301   # removed in Phase B when the page returns
```

- **Indexable pages only from the marketing app.** Token pages, the display board and trackers stay `noindex` in `apps/web` (PUB-FR-03), outside this site.

---

## 6. Analytics and conversion events

- **Tool (D5):** a cookieless, first-party-ish analytics: **Plausible** (EU-hosted or self-hosted) or **Cloudflare Web Analytics**. No cookies, no fingerprinting and no cross-site identifiers, so no consent banner is needed. The privacy page still discloses it (DPDP). No Google Analytics, no Meta pixel at launch.
- **Events** (names stable; properties are low-cardinality enums, never free text or PII):

| Event | Properties | Fired when |
|---|---|---|
| `cta_click` | `placement` (`header`, `hero`, `beat_pos`, `beat_kds`, `beat_tables`, `beat_qr`, `beat_close`, `price_band`, `pricing_free`, `pricing_pro`, `final`, `404`), `plan` | Any "Start free trial" |
| `signin_click` | `placement` | "Sign in" |
| `story_beat` | `beat` (1–7) | A beat is 50 % in view, once per page view |
| `demo_start` / `demo_complete` | `demo` (`pos`, `kds`, `tables`, `qr`) | First interaction / the demo's "done" step (bill sent, ticket bumped, table seated, QR order placed) |
| `demo_chain` | — | An order travelled across ≥ 2 demos (M4) |
| `faq_open` | `id` | An objection row opened |
| `pricing_view` | `prices` (`build`, `live`, `unavailable`) | Pricing rendered |
| `pricing_stale` | — | The live revalidation changed an amount |
| `mailto_click` | `kind` (`support`, `sales`) | Contact links |

- **Funnel to the app:** the CTA carries `src=<placement>` plus any incoming `utm_source/medium/campaign` (allowlisted keys only). Dependency **MKT-WEB-3**: the register page keeps `src` and the `utm_*` keys like it keeps `plan` and attaches them to the account's first business as a `signupSource` (no PII). Then "trial started" and "first order" can be attributed to a placement without any third-party tracker. The north-star metric is **trials started per 100 home visits**; the secondary metric is **first order within 7 days of the trial**.
- **Never sent:** emails, names, IPs (beyond what the tool discards), full URLs with query strings other than the allowlisted keys.

---

## 7. Accessibility: WCAG 2.2 AA

- **Structure:** one `<h1>` per page; beats are `<section aria-labelledby>`; landmarks for header, nav, main and footer; a skip link. The DOM order equals the visual order (the sticky/wipe effects never reorder content).
- **Motion:** everything in §H.3 sits behind `prefers-reduced-motion: no-preference`; the hero ticket plays once (2.2.2); there's no parallax under reduced motion; `data-lite` gives the same result on low-end devices.
- **Contrast:** every token pair at every day-arc stop is ≥ 4.5:1 for text and ≥ 3:1 for UI and focus (computed in CI from the OKLCH mixes). Grain never sits under body text. Text over screenshots isn't allowed.
- **Focus:** a visible 2 px `accent` ring with a 2 px offset on every interactive element. Focus is never hidden by the sticky header or the sticky device frame (2.4.11 Focus Not Obscured): use `scroll-padding-top` equal to the header height.
- **Targets:** ≥ 44×44 px for CTAs and demo controls (above 2.5.8's 24 px minimum).
- **Demos:** fully keyboard operable (tiles and tables are `<button>`s with names such as "Add masala dosa, ₹120, example price"); a polite live region announces bill totals, ticket arrivals and table status changes. D3 needs no dragging (2.5.7); tap/Enter seats a table. Each demo has a visible "Reset demo" and a text summary for screen-reader users ("This demo shows…").
- **Images:** screenshots have informative `alt` describing what the screen shows ("Kitchen display with seven tickets; ticket 4 is marked urgent"); decorative texture and frames are `aria-hidden`. OG images aren't relied upon.
- **Language and units:** `lang="en-IN"`; amounts are read correctly (`₹1,00,000` with en-IN grouping via `formatMoney`); times are in 24 h with "IST" where it matters.
- **Testing:** axe (via Playwright) on every route, with zero serious/critical violations; a keyboard-only script through each demo; VoiceOver/TalkBack spot-checks on the home page; reflow at 320 px with no horizontal scroll (1.4.10).

---

## 8. Asset plan

### 8.1 Screenshots per beat (from `docs/frontend/design/screens/`)

These are the strongest existing frames. **All of them get re-shot** (§8.2) at the same states, so the list below is the shot list.

| Beat / page | Primary file (current reference) | Mobile file | Alternates |
|---|---|---|---|
| Hero tablet peek / beat 2 POS | `pos/02-dine-in-order-1280-light.png` | `pos/21-phone-ticket-375-light.png` | `pos/06-modifiers-1280-light.png`, `pos/03-compact-tiles-1280-light.png` |
| Beat 2 payment | `pos/11-payment-upi-1280-light.png` | `pos/11-payment-upi-375-light.png` | `pos/12-payment-split-1280-light.png`, `pos/13-paid-change-1280-light.png` |
| Beat 3 KDS | `kds/k01-queue-1920-dark.png` | `kds/k01-queue-375-dark.png` | `kds/k02-all-day-1920-dark.png`, `kds/k05-hall-board-1920-dark.png` |
| Beat 4 tables | `tables/t01-floor-1440-light.png` | `tables/t01-floor-375-light.png` | `tables/t02-floor-seated-panel-1440-light.png`, `tables/t17-floor-photo-1440-dark.png`, `tables/t10-reservations-timeline-1280-light.png`, `tables/t13-waitlist-1280-light.png` |
| Beat 5 QR | `tables/t16-qr-print-1280-light.png` (table tent) | **missing**: guest storefront | `tables/t15-qr-1280-light.png` |
| Beat 6 close | `finance/fn14a-gst-month-payable-1280-light.png` | `finance/fn14a-gst-month-payable-375-light.png` | `finance/fn07c-close-confirm-1280-light.png`, `finance/fn06-drawer-open-1280-light.png`, `finance/fn15a-exports-1280-light.png` |
| Beat 7 back office | `inventory/inv13a-count-review-1280-light.png`, `customers/cus04-profile-overview-orders-1280-light.png`, `analytics/an01-home-owner-1280-light.png` | `analytics/an06-home-mobile-now-first-375-light.png` | `inventory/inv06b-recipe-section-full-1280-light.png`, `analytics/an11-analytics-items-heatmap-1280-light.png`, `customers/cus11a-loyalty-overview-1280-light.png` |
| Pricing / trial line | `platform-admin/pa25-trial-1280-light.png` (onboarding trial line) | — | `auth-onboarding/24-setup-review-*` |
| Switching band | `auth-onboarding/20-setup-features-*`, `auth-onboarding/21-setup-menu-*` | — | `auth-onboarding/23-setup-payments-gst-*` |
| Roles strip | `customers/cus02-list-staff-masked-1024-light.png` | — | `team/tm05-permission-editor-1280-light.png` |
| B: multi-outlet | `analytics/an08-home-multi-outlet-1280-light.png` | — | — |

Check the exact width/mode suffix of each file before use; the folders list the available sizes.

### 8.2 Re-shoot (required before Phase A ships)

1. **Why:** every frame shows the old "Ocopus" wordmark and QA strings (`QA E2E shots-pos`, `qa.e2e+shots-…`), and there are no guest storefront frames.
2. **How:** a reproducible Playwright script, `apps/web/e2e/marketing-shots.spec.ts` (`test:e2e` project `marketing-shots`, run by hand). It seeds a clean demo outlet, "Masala Junction" (Bengaluru, GSTIN-registered), with named staff, real-looking Indian names and the menu already used in the shots. It sets `PUBLIC_APP_NAME = BRAND.name` and captures at DPR 2 and widths 1440, 1280 and 390 in light and dark, with the sidebar collapsed where a beat only needs the main surface. Output goes to `apps/marketing/src/assets/shots/<beat>-<w>-<mode>.png`, then gets encoded once.
3. **New frames:** the guest QR storefront menu, item sheet, cart and order status at 390 (`(store)/order/[slug]/[table]`); the KDS with one ticket past 20 min (the late state); the drawer close with a ₹20 short difference; the POS with a modifier sheet open on a 10" tablet ratio (1280×800).
4. **On brand change:** rerun the script. That's the only manual step, besides the env and the one-line brand switch.

### 8.3 Device frames

All drawn in CSS/SVG (no Apple/Samsung trade-dress, no PNG frames), themed by tokens, and light (≤ 2 KB each):

- **Counter tablet:** 10" landscape, thick neutral bezel, a small stand foot.
- **Phone:** a generic 390×844 rounded rectangle, notch-less.
- **Kitchen TV:** a thin-bezel 16:9 on a wall bracket line.
- **Thermal printer:** for M1, a slot with a saffron LED and the paper roll.
- **Table tent:** an A6 card with the table number and the QR (for D4).

### 8.4 Other assets

- Food photos for D1/D4 tiles: reuse the dish photos already used in the app's QA seed, with their licence checked (record each source and licence in `apps/marketing/ASSETS.md`). If they're unlicensed, shoot or license 8 dishes (masala dosa, paneer tikka, masala chai, filter coffee, lime soda, veg thali, cold coffee, sweet lassi).
- No stock photos of people.
- Icons: Solar (CC BY 4.0, credited on `/credits` like the app) only where needed.

---

## 9. Decisions

| # | Decision | Default — confirm |
|---|---|---|
| D1 | Origins | Marketing on the apex `https://{domain}`, the app on `app.{domain}`, the API on `api.{domain}`. `apps/web` `/` redirects to the marketing site for anonymous visitors. **Default — confirm.** |
| D2 | Hosting | Cloudflare Pages (static `dist/`, `_redirects`, `_headers`, deploy hook). **Default — confirm.** |
| D3 | Brand module | A new `packages/brand` with a `BRANDS` preset map and `BRAND = BRANDS.placeholder`; marketing reads it now, web asserts parity with `PUBLIC_APP_NAME` and adopts it later. **Default — confirm.** |
| D4 | Type (superseded by §3.0: Inter 400/500 only) | Bricolage Grotesque (display) + Instrument Sans (text) + JetBrains Mono (tickets), all OFL and self-hosted, with a ₹-glyph build check (mono fallback Martian Mono). **Default — confirm.** |
| D5 | Analytics | Plausible (cookieless), with no banner and disclosure in the privacy page; Cloudflare Web Analytics as the free alternative. **Default — confirm.** |
| D6 | Header session (PUB-FR-02) | Not session-aware: always "Sign in" + CTA; the app bounces signed-in users. Record the deviation in PRD 19. **Default — confirm.** |
| D7 | Pricing data | Build-time fetch + in-browser revalidation + a deploy hook on plan edits (+ a daily rebuild); production builds fail on a fetch failure unless overridden. **Default — confirm.** |
| D8 | What's sold at launch | Only the §4.5 allowlist: POS, orders, KDS (Pro), tables, reservations, waitlist, QR table ordering, menu, inventory, customers, loyalty, coupons, email campaigns, team and rota, cash drawer, expenses, GST, exports, dashboard and analytics. Excluded: delivery, the AI assistant, API, white label, franchise, online takeaway ordering, SMS/WhatsApp, offline. **Default — confirm.** |
| D9 | Competitors | Never named (no "Petpooja alternative" pages, no comparison tables). Switching is framed as "from another POS or a billing book". **Default — confirm.** |
| D10 | Founder note | A short signed note from Rohit Kushwaha with the brand's support email. No company address or "made in India" claim until the legal entity is confirmed. **Default — confirm.** |
| D11 | Early-customer framing | "We're onboarding our first restaurants and answer every email ourselves." No discount or design-partner programme promise. **Default — confirm.** |
| D12 | Billing period | Monthly only; the yearly toggle stays hidden until billing supports yearly (even if `priceYearly` is set). **Default — confirm.** |
| D13 | OG images | Generated at build with Satori + resvg; fall back to static PNGs if the build's memory use is a problem. **Default — confirm.** |
| D14 | Video | None in Phase A; at most one short floor-editor loop in Phase B. **Default — confirm.** |
| D15 | Offline copy | The FAQ says it needs a connection (a hotspot works); the offline claim switches on only when FND-FR-65..69 ship and pass e2e. **Default — confirm.** |
| D16 | Trial copy | "Pro free for 14 days on your first outlet. No card." Days from MKT-BE-2 (until then `PUBLIC_TRIAL_DAYS`, which is tested against the API default). **Default — confirm.** |
| D17 | Thermal printing claim | Claimed only after a real ESC/POS 58/80 mm printer test from `apps/web` (R4); until then "Print kitchen tickets and bills" without the hardware claim. **Default — confirm.** |
| D18 | `/for/*` pages | Phase B, generated from the launch config (restaurants, cafés, bars, food trucks); the old non-food slugs 301 to `/`. **Default — confirm.** |
| D19 | Day-arc story | **Void (2026-10-11).** Replaced by the product-led, calm direction (§3.0). |
| D20 | Demo chaining | **Void (2026-10-11).** No live demos; real screenshots instead (§3.0). |

### Dependencies outside `apps/marketing`

| ID | Owner | What | Needed for |
|---|---|---|---|
| MKT-BE-1 | api/web | Consume `takePlanIntent` after the first business is created (or drop `?plan=` from PUB-FR-11) | Plan CTAs meaning something (not blocking: the trial is automatic) |
| MKT-BE-2 | api | Add `trial: { days, planSlug } \| null` to `GET /subscription/plans` (`null` when trials are off) | Sourced trial copy (G3) |
| MKT-BE-3 | api | Call `MARKETING_DEPLOY_HOOK_URL` after a plan create/update/delete in platform admin | Fresh prices without waiting for the daily rebuild |
| MKT-WEB-1 | web | `/terms` and `/privacy` on the app origin 308 to `BRAND.siteUrl` (or absolute links on the register page) | Register page legal links (currently broken) |
| MKT-WEB-2 | web | `(public)/+page.svelte` → signed-in redirect or 308 to the marketing site | D1 |
| MKT-WEB-3 | web/api | Keep `src` + `utm_*` on register and store `signupSource` on the first business (no PII) | Funnel attribution (§6) |
| MKT-OPS-1 | ops | Add the marketing origin to `FRONTEND_URL` (CORS) for the plans revalidation | §4.4 |
| MKT-LEGAL-1 | founder/legal | Privacy and terms text with sign-off (PUB-FR-13/14) | Phase A launch |

---

## 10. Phases

Sizes are in focused engineering days for one developer familiar with the repo.

### Phase A: home + pricing + trial CTA (≈ 12–15 days)

| Step | Size |
|---|---|
| Delete `apps/marketing`, scaffold Astro 7 + `@astrojs/svelte` + Tailwind v4 + sitemap; `packages/brand`; env schema; brand-name guard; `_redirects`/`_headers`; CI build + Lighthouse CI budgets | 2 d |
| Tokens, fonts (subset + ₹ check), grain, device frames, layout, header/footer, view transitions | 1.5 d |
| Re-shoot script and asset encoding (§8.2), including the storefront frames | 1.5 d |
| Home static sections 1–12 with the resting states and copy | 2 d |
| Motion layer: day arc, clock, wipes, M1/M5/M6, `data-lite` | 2 d |
| Demos D1–D4 + shared store + M4 chaining, with unit tests (GST split, totals in paise, floor geometry use) | 3 d |
| Pricing page: build fetch + revalidation island + unavailable state + registry-driven table + allowlist tests | 1.5 d |
| Contact, privacy and terms (content files, pending legal text), 404, OG images, JSON-LD | 1 d |
| Analytics events, axe + keyboard e2e, real-device perf pass, fixes | 1.5 d |

**Exit criteria:** Lighthouse mobile ≥ 90 on `/` and ≥ 95 on `/pricing` in CI, with budgets green; axe clean; every page complete with JS disabled; prices from a mocked API in tests and a real one in staging; no amounts when the API is down; the brand switch changes the name, wordmark, domain and emails everywhere (a test renders the site with `BRANDS.orvia` and greps the output); the claims allowlist test is green; legal sign-off recorded (MKT-LEGAL-1); MKT-WEB-1 and MKT-OPS-1 done.

### Phase B: feature pages, business types, about, integrations (≈ 8–10 days)

| Step | Size |
|---|---|
| `/features` hub + 9 module pages (template + the demo or screenshot per page, real limits and tier) | 4 d |
| `/for/{restaurants,cafes,bars,food-trucks}` generated from the launch config + type configs | 1.5 d |
| `/integrations` from a new `packages/domain` integrations config (PUB-FR-07) with shipped/beta flags | 1 d |
| `/about` (founder note), "What's built" ledger and optional changelog from content files | 1 d |
| Optional floor-editor video, the remaining redirects (`/product` → `/features`, `/for/restaurants` live), SEO pass | 1 d |
| MKT-BE-1/2/3 and MKT-WEB-2/3 integration, if not landed in A | 1–2 d |

---

## 11. Risks

| # | Risk | Likelihood / impact | Mitigation |
|---|---|---|---|
| R1 | **Low-end Android perf.** Scroll-driven colour mixing, sticky frames and four hydrated islands jank a ₹8k phone, or LCP slips on slow 4G. | Medium / high | Compositor-only properties; `data-lite` on low memory/CPU/Save-Data; no pinned scroll on mobile; islands hydrate one at a time on visibility (on tap in lite mode); text LCP; Lighthouse CI budgets as a hard gate; a manual real-device run before each release. |
| R2 | **Claims drift from reality** (G3), for example selling KDS on a plan that changes, or a module being parked after launch. | Medium / high | Pricing and the module list generated from the API + registry + allowlist; the allowlist test ties claims to routes that exist; the denylist test; no hand-typed prices or limits; the daily rebuild + deploy hook + live revalidation. |
| R3 | **Trial copy is wrong for some visitors:** a returning owner is ineligible (one trial per owner, GSTIN-keyed), or ops turn trials off. | Medium / medium | "On your first outlet"; trial info from MKT-BE-2 (`null` → the copy switches to "Start free"); a pricing FAQ row on eligibility. |
| R4 | **Hardware claims:** ESC/POS encoding exists in the API, but printing from a browser to a USB/Bluetooth printer isn't proven end to end. | High / medium | D17: no hardware claim until a real 58/80 mm printer test passes from `apps/web`; generic "print" wording until then. |
| R5 | **Screenshots go stale or mismatch the brand** as the app keeps changing. | High / low | The reproducible shot script; rerun it on brand change and before each release; demos built on domain packages, so they track the logic. |
| R6 | **Legal text not signed off** blocks launch, and the register page's `/terms` link is currently broken. | Medium / high | Treat MKT-LEGAL-1 and MKT-WEB-1 as Phase A blockers from day 1. |
| R7 | **Contrast during the day arc** dips below AA mid-transition. | Medium / medium | Step tokens flip at the midpoint; CI computes contrast at sampled points of each stop; reduced motion/lite uses fixed surfaces. |
| R8 | **Safari/Firefox without scroll-driven animations** see a "plain" page. | Certain / low | By design: the resting state is the complete page; the demos (the conversion moments) work everywhere. |
| R9 | **"Crazy" turns into gimmick:** the motion distracts from the CTA. | Medium / medium | The CTA repeats at every beat end; motion plays once; the demos end with a CTA; measure `demo_complete → cta_click` and cut what doesn't convert. |
| R10 | **No social proof** lowers trust versus established Indian POS brands. | High / medium | Product-as-proof (demos and real screens), specifics, transparent limits and the honest FAQ, a reachable founder, no card for the trial. Add real testimonials only with written consent once customers exist. |
| R11 | **Build memory on this machine** (image encoding, Satori). | Medium / low | Pre-encoded committed masters, Turbo cache, static OG fallback (D13). |
| R12 | **CORS or caching** breaks the live revalidation. | Low / low | The static build prices remain; the island fails silently to the build snapshot and logs it; MKT-OPS-1 in the Phase A checklist. |
