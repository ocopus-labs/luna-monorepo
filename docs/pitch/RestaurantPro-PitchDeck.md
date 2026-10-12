# RestaurantPro — Pre-Seed Pitch Deck (Outline)

> **Naming note (2026-10-13):** historical draft. The product is now **Luna**, made by **Ocopus Labs**.

*India-first, global-ready · Pre-launch · Draft 2026-07-13*

This is the slide-by-slide content behind `RestaurantPro-PitchDeck.pptx`. Paste it
into Google Slides / PowerPoint / Pitch, or edit the `.pptx` directly and re-run
`build_deck.py`. **`[ bracketed ]`** text is a placeholder for you to fill in.

Design language (kami): warm parchment background, ink-blue (`#1B365D`) accent,
serif headlines (Newsreader), sans body (Inter). One accent colour, data over
adjectives, no jargon.

---

## 1 · Cover
**ocopus**
*The operating system that runs the whole restaurant — and the salon, gym, and clinic next door — from one platform.*
Pre-seed · India-first, global-ready · Confidential · 2026.07

> **Say:** "We built the back-office that every service business needs, and made it multi-vertical from one codebase."

## 2 · Problem
A restaurant owner runs the business on **six disconnected tools** — POS, inventory, payments, delivery, loyalty, accounting — that don't talk to each other, and none were built for how **India** actually pays, taxes, and regulates.

Result: manual reconciliation, revenue leaking through pricing and refund bugs, GST filed by hand, no single view. Global suites ignore UPI, GST/e-invoicing, DPDPA. Local point tools solve one box each.

## 3 · Why Now
- **Digital payments went mainstream** — UPI clears billions of transactions/month; QR pay-at-table and online ordering are now table stakes.
- **Compliance became mandatory** — GST e-invoicing thresholds keep dropping; India's DPDPA (fines up to ₹250 cr) forces real data governance.
- **SMBs will pay for software that pays for itself** — post-COVID, one integrated platform beats six subscriptions.
- **AI-native build economics** — a small team can now ship what took a 20-person company five years ago.

## 4 · Solution
**One platform that runs operations, money, and customers** — POS, inventory, payments, delivery, loyalty, staff, tax and analytics — in a single multi-tenant SaaS.

Built restaurant-first, then generalized through a **business-adapter** layer: the same codebase runs salons, gyms, cafés and clinics — mapping *orders → appointments*, *menu → services*, *tables → slots*.

## 5 · Product (already built)
| Module | What it does |
|---|---|
| **POS & Orders** | Full lifecycle, split/merge, KOT printing, offline mode with sync, split payments, refunds |
| **Payments** | Per-business Stripe / Razorpay / UPI, encrypted credentials, QR pay-at-table, online checkout |
| **Inventory** | Stock, suppliers, purchase orders, auto-reorder, barcode scan, atomic deduction on every sale |
| **Customers & Loyalty** | Points, tiers, referrals, segmentation, email/SMS campaigns with funnel analytics |
| **Tax & Accounting** | GST / e-invoicing (IRN), multi-regime tax, exports to Tally / QuickBooks / Xero / Zoho |
| **Analytics** | Real-time dashboards, demand forecasting, reorder suggestions, custom report builder |

## 6 · The Wedge — one codebase, many verticals
> The moat isn't a feature — it's the business-adapter that turns a restaurant platform into any service business.

- **Restaurants first** — the hardest vertical (kitchen, tables, delivery, thin margins). If it works here, it works anywhere.
- **Salons, gyms, clinics next** — same engine, remapped vocabulary and permissions. No fork, no second product.
- **Franchise-native** — franchise → locations with config inheritance, menu-template sync, aggregated analytics.
- **Compounding advantage** — every feature ships for all verticals at once; the roadmap moves N× faster.

## 7 · Market  *(directional estimates for a pre-seed thesis — firm up with primary research)*
- **TAM ~$25B+** — global POS & business-management software for service SMBs, growing toward ~$40B by 2030.
- **SAM ~$3–4B** — India + emerging-market restaurants, salons, gyms & clinics needing an integrated, compliant platform.
- **SOM $20–50M ARR** — a credible 5-year wedge: tens of thousands of outlets at SaaS + payments monetization.

## 8 · Business Model — priced so any SMB can start today
> Petpooja bundles each outlet into a ~₹10–13k/year plan, but most shops use a fraction of it. We sell features à la carte — start at a fraction of that, pay more as you grow.

- **Modular pricing** — pick only what you need (POS alone, or add inventory, loyalty, delivery, tax). Already enforced by the platform's feature-gating.
- **Lowest entry point** — a single module costs a fraction of Petpooja's ~₹10–13k/year bundle; affordable for a brand-new outlet. Lower the barrier, win volume.
- **Revenue grows with the customer** — as they switch on modules and add outlets, spend rises gradually. Net expansion, low churn, no big upfront ask.
- **Payments on top** — take-rate on transactions through built-in gateways scales with GMV, layered over the subscription.

## 9 · Go To Market — win the hard vertical, then fan out
- **Design partners first** — onboard restaurants hands-on; turn them into references (target: first 10 outlets).
- **Founder-led local sales** — city-by-city density beats thin national spread.
- **Product-led online ordering** — every store's public QR / order page is a branded, viral surface.
- **Vertical expansion** — reuse the same playbook for salons and gyms once restaurant retention is proven.

## 10 · Competition — why we win
> The market splits into global suites that ignore India and local point tools that solve one box each. We're the integrated middle.

- **vs. global POS suites (Square, Toast)** — built for UPI, GST/e-invoicing and DPDPA from day one, not bolted on.
- **vs. Petpooja / Posist** — start cheaper and pick features à la carte, not a forced bundle — yet still span POS + payments + loyalty + delivery + tax as they grow.
- **vs. horizontal SaaS** — vertical depth (kitchen, franchise, compliance) generic tools can't match.
- **Unfair advantage** — multi-vertical from one codebase + diligence-grade correctness already built.

## 11 · The Moat — diligence-grade, not a prototype
- **Money paths, proven** — price-manipulation, double-charge, refund-race and oversell bugs fixed + 39 money-path/webhook tests.
- **Tenant isolation** — structural Prisma isolation layer + 32 tests; one forgotten filter can't leak across businesses.
- **Compliance built in** — AES-256-GCM PII encryption, GDPR/DPDPA erasure, export, retention, consent (staff + customers).
- **Secure by default** — Better Auth (2FA, OTP), signed + idempotent webhooks across 3 providers, global validation, audit logs.
- **Real production plumbing** — 37 migrations, health checks, rate limiting, queues, sanitizing exception filter, env validation.
- **Clean architecture** — 40+ NestJS modules, self-rated 8.2/10, built to hand to a growing team.

## 12 · Where We Are — built and diligence-ready, pre-launch
- **40+** backend feature modules shipped
- **50+** data models, multi-tenant scoped
- **4** verticals from one codebase
- **70+** money-path & isolation tests passing

## 13 · Vision — next: an AI assistant that runs the back-office  *(upcoming)*
> Every module already exposes clean, structured data and actions — so an AI assistant can sit on top and operate the whole business by chat.

- **Ask your business anything** — "How did last weekend compare?" "What's running low?" — natural-language answers over live POS, inventory and sales.
- **Act, not just report** — reorder stock, change a price, launch a campaign, draft the GST filing — executes across modules, not just chats.
- **Built on MCP tools** — each module is exposed as a typed MCP tool, so the assistant plugs into real platform actions — and the owner's WhatsApp, email and accounting.
- **Why we can build it** — the hard part is done: 40+ modules with clean APIs and multi-tenant guardrails. The assistant is a thin layer, not a rebuild.

## 14 · Roadmap — from built to booked
- **Now → 3 mo** — sign DPAs, finish mobile polish, onboard first design-partner restaurants, harden the demo.
- **3 → 9 mo** — first 25–50 paying outlets; prove retention and payments take-rate; publish case studies.
- **9 → 18 mo** — open the second vertical (salons/gyms), scale one city to density, ship the AI-assistant beta, reach a repeatable GTM motion.
- **Seed milestone** — clear PMF signal in restaurants + early multi-vertical proof → raise a seed on real metrics.

## 15 · Team — founder
- **Rohit Kushwaha — Founder & CEO** — designed and built the entire platform end-to-end: 40+ backend modules, multi-tenant architecture, money-path correctness and the compliance layer.
- **Solo — and that's the signal** — one founder shipped what usually takes a team, with diligence-grade quality. Execution velocity, not a gap.
- **Founder-market fit** — my brother owns a café; I've watched him lose hours and money to the exact six-tool chaos ocopus removes, and I'm building it first for people like him.
- **First hires with the raise** — 1–2 engineers to accelerate the roadmap and stand up the second vertical; advisors in payments and SaaS GTM.

## 16 · The Ask — raising **[ ₹ / $ amount ]** pre-seed
18 months of runway to get from a finished product to proven, repeatable, paying demand.
- **~50% Go-to-market** — founder-led sales, design-partner onboarding, first city's density push.
- **~30% Engineering** — 1–2 hires to accelerate the roadmap and stand up the second vertical.
- **~15% Compliance & infra** — DPAs, security review, production hosting, observability, support.
- **~5% Buffer** — runway contingency to hit the seed milestone without a bridge.

## 17 · Close
**Built. Compliant. Ready to sell.**
Rohit Kushwaha · rohitk290106@gmail.com · [ website ]
*Let's talk about the first hundred outlets.*

---

### Placeholders to fill before sending
| Slide | Fill in |
|---|---|
| 16 Ask | Exact raise amount and currency |
| 17 Close | Website |
| 7 Market | Replace directional TAM/SAM/SOM with sourced figures |
| 14 Roadmap | Confirm the outlet targets you're comfortable committing to |

### To regenerate the .pptx
```bash
cd docs/pitch
pip install python-pptx
python3 build_deck.py     # -> RestaurantPro-PitchDeck.pptx
```
Edit only the `main()` content block in `build_deck.py`; the helper functions keep
the design system consistent.
