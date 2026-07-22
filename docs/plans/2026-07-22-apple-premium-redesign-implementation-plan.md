# Apple-Premium Marketing Redesign Implementation Plan

> **For Claude:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task.

**Goal:** Redesign the ocopus marketing site into a calm, premium, product-launch surface that feels beautifully built while retaining its Indian service-business credibility and existing content.

**Architecture:** Establish the visual language in global tokens and shared primitives first, then rebuild the home page around one dominant product hero and three product-story moments. Apply the same primitive system to the shared shell and supporting routes, without adding a UI framework or image-heavy assets.

**Tech Stack:** Astro 7, Tailwind CSS 4, Astro components, CSS custom properties, existing HTML/CSS product mocks.

---

### Task 1: Establish the premium visual-token baseline

**Files:**
- Modify: `src/styles/global.css:15-447`
- Test: production build via `bun run build`

**Step 1: Record the baseline build result**

Run: `bun run build`

Expected: the existing Astro site builds without errors before visual-token changes.

**Step 2: Replace the soft-premium primitive values**

In `src/styles/global.css`, preserve the current neutral and orange colour roles but:

- set panel, inner and control radii to 12px, 8px and 6px respectively;
- replace broad, tinted elevation tokens with either no elevation or a single shallow shadow no larger than 8px blur;
- make `.docket` a restrained product-surface frame rather than a floating card;
- remove the high-elevation `.docket-torn` treatment unless a component genuinely needs a product frame;
- make `.btn` rectangular with a 6px radius and eliminate spring-scale interactions;
- replace `.chrome` / `.chrome-edge` blur treatment with a solid or lightly translucent surface and a hairline bottom border;
- replace the staggered `rise` utility with a single short opacity/translate transition that remains optional and respects reduced motion.

**Step 3: Build after the token change**

Run: `bun run build`

Expected: PASS; no unsupported Tailwind utilities or CSS syntax errors.

**Step 4: Commit**

```bash
git add src/styles/global.css
git commit -m "style: establish premium marketing primitives"
```

### Task 2: Rework shared chrome and input surfaces

**Files:**
- Modify: `src/components/SiteHeader.astro:10-75`
- Modify: `src/components/SiteFooter.astro`
- Modify: `src/components/ApplyForm.astro:17-120`
- Test: production build plus keyboard check on the local site

**Step 1: Verify the existing global controls compile**

Run: `bun run build`

Expected: PASS before shared-component edits.

**Step 2: Make the header unobtrusive**

Update `SiteHeader.astro` to use the revised solid, hairline header primitive; keep the wordmark, desktop navigation, CTA and no-JavaScript mobile `<details>` menu. Remove the pill-shaped menu control and wide menu shadow while retaining the 44px tap target and focus styling.

**Step 3: Refine footer and application form surfaces**

Update `SiteFooter.astro` and `ApplyForm.astro` so their panels and controls inherit compact corners, clear rules and calm spacing. Preserve real labels, error messaging, and all form behavior; do not turn labels into placeholders.

**Step 4: Verify the shared shell**

Run: `bun run build`

Expected: PASS.

Manual check at `http://localhost:4321/design-partners`: tab through the navigation and application form; focus rings are visible and every control is usable.

**Step 5: Commit**

```bash
git add src/components/SiteHeader.astro src/components/SiteFooter.astro src/components/ApplyForm.astro
git commit -m "style: refine shared marketing chrome"
```

### Task 3: Recompose the home-page hero and product narrative

**Files:**
- Modify: `src/pages/index.astro:28-304`
- Modify: `src/components/BillMock.astro`
- Modify: `src/components/TicketRail.astro`
- Modify: `src/components/AskPanel.astro`
- Test: production build and visual review at desktop/mobile widths

**Step 1: Capture the current home-page visual baseline**

Run: `bun run build`

Expected: PASS.

In the local browser, capture the home page at a desktop width and a 390px mobile width for before/after comparison.

**Step 2: Build the single-surface hero**

Replace the `index.astro` hero badge, split copy/CTA stack and subsequent bento entry with a 5/7 or 6/6 responsive hero. Keep a concise value statement and one primary application CTA beside an oversized `BillMock` product surface. Move pre-launch information into small supporting copy rather than a capsule badge.

**Step 3: Replace the bento and card-grid hierarchy**

Turn the opening product grid and module catalogue into three distinct product-story moments:

1. billing, supported by `BillMock`;
2. operations, supported by `TicketRail`;
3. insight, supported by `AskPanel` and explicitly labelled as forthcoming.

Each moment must have one short heading, one paragraph and one product surface. Alternate media alignment on large screens, stack cleanly on mobile, and do not introduce new icon-card grids.

**Step 4: Simplify proof and the offer**

Convert the dark “Where the money actually goes” section into a restrained specification/proof band with concrete statements and rules rather than six rounded tiles. Convert the final offer into one spacious orange field without nested white cards; retain every honest term and both actions.

**Step 5: Make mock surfaces launch-ready**

Refine `BillMock`, `TicketRail`, and `AskPanel` framing so each can stand alone on a near-white page: compact corners, clear hierarchy, app-like spacing, no decorative broad shadows. Do not change the factual text or imply unbuilt functionality exists.

**Step 6: Verify responsive hierarchy**

Run: `bun run build`

Expected: PASS.

Manual checks at 390px, 768px and 1440px:

- no heading or CTA overflows;
- product surface remains secondary to neither unreadably small copy nor a decorative card shell;
- primary CTA is visible before the first major scroll on desktop;
- reduced-motion preference leaves all content visible.

**Step 7: Commit**

```bash
git add src/pages/index.astro src/components/BillMock.astro src/components/TicketRail.astro src/components/AskPanel.astro
git commit -m "feat: redesign premium product-launch home page"
```

### Task 4: Carry the system through supporting sales routes

**Files:**
- Modify: `src/pages/product.astro:45-185`
- Modify: `src/pages/pricing.astro:69-166`
- Modify: `src/pages/about.astro:10-111`
- Modify: `src/pages/design-partners.astro:51-167`
- Modify: `src/pages/for/[slug].astro`
- Test: production build and route review

**Step 1: Confirm no route currently fails**

Run: `bun run build`

Expected: PASS.

**Step 2: Remove route-level soft-card patterns**

For each route, replace decorative `.docket` card shells with either a clean product/image surface, a ruled list, or a full-width field. Keep card framing only where it communicates an actual bounded object, such as `ProofDocket` or a product mock.

**Step 3: Standardise page openings and bands**

Use a consistent generous opening rhythm, restrained section dividers and clear product/proof hierarchy. Preserve all existing copy, data loops, links and application actions; this task is structure and presentation, not a marketing rewrite.

**Step 4: Preserve vertical-page photography**

On `src/pages/for/[slug].astro`, retain images and alt text but show them in clean editorial crops rather than elevated card containers. Verify the image remains correctly sized at mobile and desktop widths.

**Step 5: Verify every primary route**

Run: `bun run build`

Expected: PASS.

Manually review `/product`, `/pricing`, `/about`, `/design-partners`, and one `/for/<slug>` route at 390px and desktop width. Confirm no embedded surface is clipped and every CTA remains keyboard reachable.

**Step 6: Commit**

```bash
git add src/pages/product.astro src/pages/pricing.astro src/pages/about.astro src/pages/design-partners.astro src/pages/for/[slug].astro
git commit -m "style: extend premium system across sales pages"
```

### Task 5: Perform final quality and accessibility review

**Files:**
- Modify only if findings require it: `src/styles/global.css`, `src/layouts/Layout.astro`, or the affected component/page
- Test: `bun run build` and browser review

**Step 1: Validate the production build**

Run: `bun run build`

Expected: PASS with all routes generated.

**Step 2: Check the essential states**

Review the home page, the application form and mobile navigation with keyboard-only interaction. Confirm visible focus, 44px targets, contrast-compliant text, no motion-gated content and no layout shift caused by images.

**Step 3: Check contrast-sensitive pairs**

Verify `--ink-soft` on the page canvas, `--brand-ink` on light surfaces, and button text against its button background meet their intended contrast requirements. Adjust tokens rather than applying one-off colour overrides.

**Step 4: Apply only scoped fixes**

Correct any discovered overflow, clipping, contrast or focus issue in the relevant shared primitive or route; do not reopen the approved visual direction with new decorative elements.

**Step 5: Build and commit final fixes**

Run: `bun run build`

Expected: PASS.

```bash
git add src
git commit -m "fix: polish premium marketing redesign"
```
