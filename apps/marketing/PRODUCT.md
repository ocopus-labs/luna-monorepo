# Product

## Register

brand

## Platform

web

## Users

Independent restaurant, café and bar owners in India running one to five outlets — the people who currently hold the business together with a till, a WhatsApp group, a supplier's phone number and a shoebox of bills. They read this page on a mid-range Android, between the lunch and dinner rush, usually because someone told them about it. They are not evaluating software; they are deciding whether the person who built it understands their day.

A second, smaller audience reads the same page: salon, gym and clinic owners arriving from the vertical pages. They need to see that the platform genuinely fits their vocabulary rather than being a restaurant tool with the words swapped.

The site does not sell to investors. Investor material lives in `docs/pitch/`.

## Product Purpose

ocopus is one platform that runs a service business end to end — billing, orders, inventory, payments, customers, staff, tax and reporting — instead of the six disconnected tools most owners pay for today. It is built restaurant-first because restaurants are the hardest case, and generalised through a business-adapter layer so the same engine runs salons, gyms and clinics without a fork.

The product is built and pre-launch. This site exists to recruit the first ten design-partner outlets: real businesses that run real sales through it and shape the last ten percent. Success is a short list of qualified applications from owners in one city, not signup volume.

## Positioning

Six tools, one platform — built for how India actually bills, pays and files, by someone who watched a café owner lose money to the gap between them.

## Conversion & proof

- Primary CTA: **Apply to be a design partner** — a short form (name, business, city, outlets, what they use today) posted to a form endpoint. Not a self-serve signup; the product is pre-launch and an owner who expects instant access will churn on the first email.
- Secondary CTA: **See what's built** — the product page, for visitors who want evidence before they give a phone number. Owners who aren't ready to apply should still leave believing the thing exists.
- The line a visitor remembers after 10 seconds: *"They're picking ten restaurants to finish this with, and it's already built."*
- Belief ladder, in order: (1) this person has actually seen my problem; (2) the software genuinely exists and is not a mockup; (3) it handles the parts that scare me — GST, refunds, stock, staff — not just the till; (4) being early is an advantage, not a risk; (5) applying costs me nothing and I can stop at any time.
- Proof on hand: no customers, no testimonials, no logos — and the page says so. The honest proof is the product itself: 40+ shipped backend modules, 50+ tenant-scoped data models, four verticals from one codebase, money-path and tenant-isolation test coverage, GST/e-invoicing and DPDPA work already done. Founder story is real proof and is used as such: Rohit's brother owns a café. Product surfaces on the page are built from the app's own design tokens so what a visitor sees is what they get.

## Brand Personality

Sturdy, unfussy, warm-blooded. It speaks the way a good supplier does — plainly, with numbers, without flattery. It never says "empower", "seamless", "revolutionise" or "solution". It admits what isn't finished, because a page that admits one weakness is believed on everything else. Confidence comes from specificity: name the actual module, the actual tax regime, the actual failure it prevents.

The emotional target is relief, not excitement. An owner should feel that someone finally accounted for the boring, expensive parts of their week.

## Anti-references

- **Generic dark-mode dev tool** (Vercel, Linear black-and-glow). Wrong buyer. A café owner is not shopping for something that looks like a CI dashboard.
- **Cheap Indian SaaS** (the Petpooja/Posist house style). No stock handshake photography, no rainbow icon grid, no "Trusted by 50,000+" banner we haven't earned, no floating WhatsApp bubble, no wall-of-features page.
- **Enterprise beige** (Salesforce, Zoho). No abstract illustrations of people pointing at charts, no "empower your business" copy, and never a page where the actual product is invisible.
- **Overdesigned agency site.** No scroll-jacking, no WebGL blobs, no giant serif italics, no intro animation. The visitor is busy and on a mid-range Android.

## Design Principles

**Show the product, don't describe it.** Every major claim is accompanied by the real surface that backs it, rendered in the app's own tokens. A section that could ship with a stock photo instead of a product view has failed.

**Admit the gap.** Pre-launch is stated plainly, module pricing is stated as unset, and the design-partner offer is framed as a trade. Honesty is the conversion mechanism, not a caveat at the bottom.

**Specific beats superlative.** "Atomic stock deduction on every sale" over "powerful inventory". "GST e-invoicing with IRN" over "compliance-ready". Numbers where numbers are true.

**Built for the rush.** Fast on a mid-range Android on patchy 4G, legible in a bright kitchen, thumb-reachable. Performance and contrast are brand attributes here, not a checklist.

**One system with the app.** The site and the product share tokens, so the transition from page to trial has no seam. A visitor should recognise the software when they finally log in.

## Accessibility & Inclusion

WCAG 2.2 AA. Body text ≥4.5:1 against its surface — verified, not assumed, especially for muted text and placeholders. Every animation has a `prefers-reduced-motion: reduce` path. Colour is never the sole carrier of meaning. Full keyboard operability with visible focus rings on every interactive element. Forms use real labels, not placeholder-as-label. Target size ≥44px on touch. Copy in plain English at a reading level that survives being someone's second or third language.
