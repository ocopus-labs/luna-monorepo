# Marketing v2 brief: richer, still product-led

Status: home and pricing built on `feat/marketing-v2`; feature, use-case and comparison pages inherit the tokens and frames now, and adopt the full system next (§9). Date: 13 October 2026.

Supersedes the look in `marketing-brief.md` §3.0. It keeps everything else from that brief: SEO/GEO/AEO pages, JSON-LD, `llms.txt`, live pricing, the claims allowlist, the brand guard, the dist checks and the JS budgets.

## 1. Why

- The owner rejected the first rebuild ("Service Ticket", 11 October) as busy, AI-ish and gimmicky.
- The calm v1 that replaced it is now "too simple". It is correct and fast, but it is one screenshot per section on white, and nothing on the page looks like a restaurant.
- The target is richer and more visual, while staying professional. Real product UI still does the selling.

## 2. Research

### References from the owner

They are saved in `D:\ocopus\tmp-inv\mkt-refs-v2\`.

| Ref | What it does well | Verdict |
|---|---|---|
| R1 Tracko | A centred hero on a faint grid with the app icon above it. The headline is two-tone, and real UI cards float at the edges. | **Primary.** It is the only reference where the product itself is the decoration. We have real, good-looking UI to show, and it keeps v1's product-led idea while adding depth. |
| R2 Genio | An editorial hairline grid, numbered mono labels, a serif display face and a structured logo grid. | Borrow only the **hairline ledger**, filled with honest content: business types and what we work with, instead of customer logos we don't have. Reject the serif, the mono labels and the "01 INTRO" numbering: that reads as an agency template, and it is the exact "AI-designed" texture the owner rejected. |
| R3 Payno | A phone in a hand and sky imagery. It has clean pricing cards with a monthly/yearly toggle and "Most popular", plus a testimonial row. | Borrow the **pricing cards** (the raised dark "Most popular" card, the pill toggle) and a **phone over the product** (a guest's QR menu over the floor plan). Reject the sky imagery (a fintech cliché) and the testimonial row: we are pre-launch and won't fake one. |
| R4 PayNow | A 3D coin hero, a brand-coloured section with phones, a bento of cards each holding a real UI fragment, and a dark pricing band. | Borrow the **bento with real UI** and **one brand band** (our Ink kitchen section, where the dark KDS reads naturally). Reject the 3D object: it is a gimmick, and generating one would be off-brand. |
| R5 Calmeo | A full-bleed lifestyle photograph with the headline over it and small chips, then a dark problem-to-solution story. | Borrow **one photograph band with chips**, the only place on the page with human warmth. Reject the photo as the *hero* (it would push the product below the fold) and the problem-to-solution drama (cute copy). |

The rule was one primary plus 1–2 signature details. In practice there are two signature borrows, the bento (R4) and the pricing cards (R3). The ledger (R2) and the photo band (R5) are each one quiet section. All of it sits on R1's canvas, so the page reads as one system rather than five.

### Refero styles studied

`refero_search_styles` / `refero_get_style`:

- **sunday** (restaurant payments): a monochrome canvas with one accent, product mockups paired with real restaurant photography, and pill CTAs. It confirms the photo + product mix for hospitality.
- **Mews** (hospitality tech): a "ledger" white canvas, black panels for drama, one vivid accent used only on CTAs, and 6 px cards. It confirms the hairline ledger and the single Ink band.
- **customer.io / Superthread**: framed screenshots as the evidence, faint borders, one accent and a vivid CTA. These are the frame and shadow treatment.
- **Operate**: a faint grid canvas and fine ruled lines. This is the grid opacity and mask.

### Competitors (checked 13 October 2026)

- **Petpooja**: a product-screenshot slider with desktop and phone side by side, heavy trust stats ("1,50,000+ businesses"), award medals, founder testimonials and a demo form. There are no prices on the page. Our edge is the opposite: prices on the page, real UI, no inflated numbers.
- **Restroworks (Posist)**: enterprise. Logo carousels (Subway, Taco Bell), analyst badges, animated stat counters, and lifestyle photos of staff using the POS. We can't claim any of it, and shouldn't imitate the counters.
- **Toast** and **Lightspeed** returned 403 to our fetch. From their public sites as generally known, both lead with photography of staff using hardware, with UI overlaid. We have no hardware, so we lead with UI and keep photography to one band.
- **Square for Restaurants**: the page body didn't load (only the navigation did). It organises by business type, the same idea as our "Built for" ledger.

Takeaway: the Indian category leans on stats, logos and demo forms. A clean page with real UI, real prices and no hype is a distinct position. Richness has to come from the product and from craft, not from proof we don't have.

## 3. Home page plan and argument flow

| # | Section | Job | Pattern |
|---|---|---|---|
| 1 | Hero | Say what it is and for whom, and show it working. | R1: a grid canvas, the Luna app icon (a lit Ink tile with a soft top highlight, an inner shade and a drop shadow, per the owner's icon reference; Lime mark) and the two-tone H1. One lede, the CTA plus "See the product", and the trial line. From 84 rem up, four real fragments sit at the edges (a late KDS ticket, the dashboard "Now" panel, net GST payable, the UPI QR). Below that, the full POS screenshot is the stage. Under 84 rem, two fragments overlap the stage's corners instead. |
| 2 | Built for / works with | Answer "is this for me" and "does it fit my setup" without fake logos. | R2 ledger: the business types link to `/for/*`. Six "works with" cells: UPI, card/cash/split, Razorpay or Stripe, GST, Tally, and the daily summary. |
| 3a | Billing | The counter. | Text with lime-tick facts beside the payment screenshot. |
| 3b | Kitchen | The kitchen, as the one Ink band. | R4 brand section: the KDS screenshot (cropped to the tickets) and three facts with big lime keys (stations, 15 minutes, the tier). |
| 3c | Tables and QR | The floor and the guest's phone. | R3: the floor plan with the guest's QR menu in a phone frame over its corner. |
| 3d | Reports and GST | Closing the day. | The GST screenshot with the cash-drawer close fragment over it. |
| 4 | Photograph | Make it feel like a restaurant. | R5: a full-bleed service photo (21:9 desktop, 4:5 phone) with one line and four chips (Dine-in, Takeaway, QR at the table, Pickup online). |
| 5 | Also included | Breadth without a feature dump. | R4 bento, seven tiles. Inventory, team and customers each hold a real fragment. Online ordering holds a phone. The daily summary is the one Lime tile. Expenses and KOT are text-only. |
| 6 | Pricing | Live prices, per outlet. | R3 cards (§5.4), with "Compare plans" linking to /pricing. |
| 7 | FAQ | Objections. | Unchanged. |
| 8 | Final | The CTA. | Ink band, a faint grid, the app icon and the Lime CTA. |

The flow runs: what it is, who it's for and what it plugs into, then counter, kitchen, floor and close (the order of a service), then the feeling, then what else, then the price, then doubts, then act.

**H1: unchanged.** "Billing, kitchen and tables for restaurants in India" is set in two tones: line 1 in Ink, line 2 in muted. The words are the same, so SEO and the guard tests are untouched.

## 4. Type and colour

**Type.** One family: the existing Inter subset (OFL), Latin plus ₹.

- Display moves from weight 500 to **600**, with tighter tracking. The H1 is −0.035 em, up to 64 px. H2 is −0.03 em, up to 44 px.
- No display face is added. R1 itself is a single grotesk. A second face would cost a font request, and the serif we'd be tempted by (R2) is the texture we rejected. The Comfortaa wordmark stays in the logo only.

**Colour roles.** These are in `src/styles/tokens.ts`; `test/contrast.test.ts` checks every pair at AA.

| Token | Value | Role |
|---|---|---|
| `bg` | Chalk `#F5F5F0` | The page canvas (was white). It is warmer, and it lets white cards lift. |
| `bg-2` | white | Cards, frames, plan cards, the ledger band. |
| `fg` | Ink `#151719` | Text, the CTA on light, Ink bands. |
| `fg-muted` | oklch(0.46 0.006 248) | Secondary text and the H1's second line. This is a darker Slate: Slate itself is 3.8:1 on Chalk and fails AA for text. |
| `accent-text` | lime-olive oklch(0.47 0.115 130) | Eyebrows and links on light. |
| Lime `#C9F36A` | — | **Only as a fill** (tick dots, the "Most popular" badge, the daily-summary tile, the app-icon mark) **or as an accent on Ink** (the CTA in dark bands and the popular card, fact keys in the kitchen band). It is never text on light. |
| Slate `#777D83` | — | Not used for text. Grid lines are Ink at 6.5% alpha. |

## 5. Component patterns

1. **Floating UI fragments** (`components/v2/Frag.astro`)
   - Each is a crop of a real 1600 px app screenshot, made by `scripts/crop-fragments.mjs` into `public/frags/*.avif|webp`, with a manifest. Nothing is redrawn.
   - Each sits on a white card with a 14 px radius, a hairline, and one soft shadow.
   - Hero edges rotate between −3° and +3°. Rotation only happens at the hero edges and on the stage overlaps; everything else is straight.
   - A fragment that repeats nearby copy gets `alt=""`. A fragment carrying new facts (the cash-drawer close, the bento tiles) gets a real alt.
2. **Bento** (`.bento`, `.tile`)
   - A 1 / 2 / 3-column grid with dense flow. Tiles are white with a 20 px radius and a hairline, no shadow.
   - Wide tiles put the copy on the left and run the fragment off the bottom-right edge. Tall tiles run the fragment off the bottom.
   - One Lime tile at most per grid. Text-only tiles collapse their height on phones.
3. **Device frames** (`components/v2/Device.astro`)
   - An Ink bezel (7 px), a 34/27 px radius and a small camera pill, around a real 390 px phone screenshot.
   - An optional `crop` shows the top of the screen at a set ratio. A free-standing phone keeps near-full proportions (390:780). The first build cropped it to 390:640, and the owner pointed out it read as a watch.
   - No reflections or tilt.
   - `<Shot frame="phone">` on the feature pages now uses the same bezel.
4. **Browser frames** (`Shot.astro`)
   - The old padded grey backdrop is gone. A white card with a 16 px radius, the shadow, and a three-dot bar.
   - New `crop` prop (used for the KDS shot, whose lower half is empty).
5. **Pricing cards** (`Plans.astro`)
   - Four self-serve plans as white cards: two per row from 48 rem, four from 64 rem.
   - The popular (trial) plan is an Ink card (`data-tone="dark"`) with a Lime "Most popular" pill and a Lime CTA. The other CTAs are full-width ghost pills.
   - Enterprise is a white row card with "Contact us".
   - The monthly/yearly toggle is a centred pill. The checked option is Ink-filled. It is still two radios and CSS, so it works without JS.
   - All `data-*` hooks and classes the revalidation script and e2e use are unchanged.
6. **Ledger** (`.ledger`): two hairline rows (label column, then content). The works-with cells sit in a 2 / 3 / 6-column hairline grid.
7. **Photo slot** (`components/v2/PhotoSlot.astro`): the final aspect ratios for desktop and phone, a quiet warm-neutral fill, and the alt text printed small in the corner. A bottom scrim keeps the overlay text AA once a real photo lands. To fill a slot, add `public/photos/<id>-{800,1600,2400}.{avif,webp}`; the component switches to `<picture>` on its own.

## 6. Motion

- **Hero fragments** fade and rise 14 px on load: 700 ms, staggered 150–390 ms. This is CSS only, so the page looks finished with no JS.
- **Sections** keep v1's single fade-up as they enter (`.reveal`), including the 2.5 s failsafe.
- `prefers-reduced-motion: reduce` turns all of it off. The e2e reduced-motion test still passes.
- Nothing moves in a loop: no parallax, no counters, no marquee, no hover tilt.

## 7. Image slots and generation prompts

These are for the owner to generate. Shared art direction for every slot:

- Real Indian restaurants and cafés, mid-market, not luxury.
- Warm practical light (evening tungsten plus window light).
- A muted palette that sits beside Ink `#151719` and Chalk `#F5F5F0`, with greens kept natural. Avoid saturated reds and oranges that fight the Lime.
- 35 mm documentary feel.
- No text, logos, readable screens or watermarks in the image.
- Faces natural and unposed, with no direct eye contact with the camera.

| Slot id | Where | Aspect (crop) | Prompt |
|---|---|---|---|
| `home-service` | Home, section 4, under the overlay line | 21:9 desktop (2400×1029); the same photo art-directed to 4:5 for phones (keep the subject in the centre third) | "Documentary photograph, evening dinner service in a busy mid-size Indian restaurant in Bengaluru. In the foreground a server in a plain dark apron takes an order at a wooden table with steel thali plates and a small table QR stand; behind, softly out of focus, the billing counter and the kitchen pass with warm tungsten light and steam. 35 mm lens, f/2.0, eye level, natural motion, warm amber and deep charcoal tones, muted greens, no visible text or logos, no screens facing camera, lower third darker and uncluttered for overlaid headline text." |
| `final-counter` (planned) | Final CTA band, right half on desktop | 3:2 (1600×1067) | "Close-up of a café counter in Pune at morning rush: a tablet on a plain stand (screen turned away from camera, unreadable), a steel tumbler of filter coffee, a paper KOT strip curling from a small thermal printer, a hand reaching for change. 50 mm, f/2.8, soft window light from the left, charcoal and chalk-white surfaces with a single fresh green herb accent, shallow depth of field, no text, no brand marks." |
| `for-restaurants` (planned) | `/for/restaurants` page head | 3:2 | "Family-style North Indian restaurant at lunch, wide shot from the entrance, tables of four with dal, naan and paneer, a manager glancing at a tablet at the host stand (screen not visible). 28 mm, f/4, daylight plus warm practicals, calm and orderly, muted palette, no text." |
| `for-cafes` (planned) | `/for/cafes` | 3:2 | "Small specialty café in Kochi, barista pulling an espresso beside a counter with pastries in a glass case, customer paying by holding a phone near a counter stand (no readable QR or screen). 35 mm, f/2.2, morning window light, chalk walls, dark wood, green plants, no text." |
| `for-bars` (planned) | `/for/bars` | 3:2 | "Neighbourhood bar in Mumbai at 9 pm, bartender pouring at a dimly lit counter, bottles soft-focused behind, two guests at the bar. 35 mm, f/1.8, low warm light with deep blacks, restrained colour, no labels readable, no text." |
| `for-quick-service` (planned) | `/for/quick-service` | 3:2 | "Quick-service dosa counter in Chennai at peak hour, cook spreading batter on a large tawa while a cashier hands a token to a customer, queue visible. 28 mm, f/2.8, bright even light, stainless steel and chalk tiles, motion in hands, no signage text." |
| `for-food-trucks` (planned) | `/for/food-trucks` | 3:2 | "Food truck serving kathi rolls at dusk in Hyderabad, server leaning out of the hatch handing a wrapped roll to a customer, string lights soft in background. 35 mm, f/2.0, blue-hour sky with warm truck light, no text or branding on the truck." |

**`home-service` is filled** with the owner's generated image ("Bustling Indian Restaurant Service", 1536×1024), encoded by `node scripts/encode-photos.mjs home-service <file>` to 800 and 1600 px AVIF/WebP (41–140 KB). It uses `object-position` `center 42%` on desktop and `62% center` on phones, which keeps the server with the tablet in frame. The image has AI-made menu boards and a shirt logo that are soft and unreadable at display size; regenerate it with "no signage" if a sharper version is wanted. The other slots are planned, specified so that the use-case pages can adopt the system (§9) without a second brief.

## 8. Copy and claims

- No hype words, no stats and no logos. Every line comes from the claims allowlist.
- **Added claim: `daily-summary`.** "Each morning, yesterday's sales, orders and stock on WhatsApp or by email, at the time you set." Its routes are `settings/notifications` and `dashboard/notifications`. The default send time is 09:00 (`daily-summary.scheduler.ts`), which is why the Lime tile shows "09:00".
  - The **home page doesn't name WhatsApp.** `test/claims.test.ts` keeps WhatsApp and SMS off the home page, because the FAQ says WhatsApp *bills* aren't built. So the ledger cell and the tile say "Daily summary … sent each morning".
  - **Owner to decide** whether to relax that rule for the summary, which is a different feature from bills, once WhatsApp sending is confirmed live. The claim line (which reaches `llms-full.txt`) does name WhatsApp.
- **Swiggy/Zomato manual entry is not on the home page.** Both names are denied outside comparison and guide pages (`COMPARISON_ONLY_PHRASES`, `check-dist`). Showing them would mean changing that rule, which needs a legal and owner decision.
- **New lines for the owner to review:**
  - the photo band: "From the first ticket to the last bill of the night.";
  - the home pricing sub-line: "Per outlet, in rupees. Start on Free, or try every feature first.";
  - "See the product" (anchors to `#product`);
  - the plan badge is now "Most popular" (was "Popular"). Strictly, it marks the trial plan, not a measured popularity. The owner may prefer "Recommended".

## 9. How the other pages adopt it

- **Already, through the shared tokens and components:**
  - the Chalk canvas, Ink type, 600-weight headings and the new browser and phone frames on every page (features, use cases, compare, guides, glossary, FAQ);
  - the pricing cards wherever `Plans` renders.
- **Pricing (done):** a grid page head with the app icon and a centred H1 and lede, the cards, the comparison table inside a white panel, the FAQ, and the Ink final band with the grid.
- **Feature pages (next):**
  - the page head gets the grid canvas;
  - the hero shot gets one or two edge fragments from the same feature (for example `kds-ticket` beside the KDS shot on `/features/kitchen-display`), using `Frag` and new crops in `crop-fragments.mjs`;
  - the body stays as prose, for AEO.
- **Use-case pages (next):** a `for-*` photo slot (§7) as a 3:2 image in the page head beside the H1, then a three-tile bento of that type's on-by-default modules (from `typeFacts`).
- **Compare and guides:** keep them as plain editorial pages (they must read as factual). Only the tokens change.

## 10. Checks

- Build: `check-guards` (brand plus imports), then `astro build`, then `check-dist`. This covers denied claims, JSON-LD, links, the sitemap, `llms.txt` and the JS budgets. The home page adds **no JS**; all motion is CSS.
- Tests: contrast (40 pairs), claims, content, ld, llms, plans.
- Images: the fragments are 5–19 KB AVIF each. The hero edge fragments load eagerly but are small; the stage shot keeps `fetchpriority=high`.
- e2e: 73 passed and 2 skipped (they skip by design when prices are built in). The axe test now waits 1.2 s after revealing the sections. Before, it measured the 180 ms fade mid-way and flagged muted text on the home page. `fg-muted` was also darkened to oklch(0.46) to keep margin.
- Lighthouse (mobile, one run, built dist):
  - home: 100 performance, 100 accessibility, 100 best practices, 100 SEO; LCP 1.9 s, CLS 0;
  - pricing: 100 / 100 / 96 / 100; LCP 1.5 s, CLS 0.
- Screenshots are in `docs/frontend/design/screens/marketing-v2/`: `before-*` (v1) and `after-*` (v2) for home and pricing at 390, 768 and 1440 px.
