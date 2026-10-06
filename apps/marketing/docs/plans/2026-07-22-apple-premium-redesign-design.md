# Apple-Premium Marketing Redesign — Design

## Intent

Make ocopus feel beautifully built before a visitor reads the product detail. The site should borrow Apple’s clarity, hierarchy and restraint—not its literal visual assets or copy. It remains a warm, credible pre-launch invitation for Indian service-business owners.

## Visual direction

- Use a quiet near-white canvas, near-black type and the existing burnt-orange brand colour only for meaningful actions and product states.
- Remove the soft-premium signals that make the current surface feel generic: large rounded cards, visible card grids, broad shadows, capsule-shaped controls and a decorative blurred header.
- Prefer generous white space, precise alignment, hairline dividers and shallow (or no) elevation.
- Keep corners compact: 6px controls and 8–12px product surfaces. Pill shapes are reserved for a genuinely compact status control, if one is needed.
- Keep motion almost imperceptible: opacity and small transforms only, with reduced-motion support.

## Page composition

### Header

An almost invisible sticky header: the wordmark at left, a small number of navigation links centred or right-aligned, and a single orange application action. It should not compete with the hero or look like a floating UI element.

### Hero

The hero is a deliberate 5/7 or 6/6 composition rather than a marketing-card cluster. One concise value statement sits beside a single large, real product surface. The product surface reads as a polished billing/order workspace at a glance; it is the primary image, not a supporting ornament. The pre-launch status moves into calm supporting text rather than a prominent capsule badge.

### Product story

Replace bento-style feature cells with three full-width product moments: billing, operations and insight. Each has one clear statement, one short explanation and one dedicated product surface. Alternate the visual weight and alignment so the page feels paced rather than tiled.

### Proof and offer

Present proof as a restrained dark specification band with concrete facts, not six floating cards. The design-partner offer is one spacious orange call-to-action field with concise terms and a single primary action—no nested white panels.

### Supporting routes

Apply the same system to product, pricing, about, design-partners and vertical pages: wide product imagery, succinct copy, quieter containers and an unbroken visual relationship with the home page. Vertical pages retain their real photography, but it should sit in clean editorial crops rather than card shells.

## Components and tokens

- Retain the existing Archivo-led type scale and orange identity; reduce the display/body-family distinction unless it materially improves hierarchy.
- Update global radius, elevation, border, button and chrome primitives first. Components should inherit these changes instead of carrying isolated styling rules.
- Keep `BillMock`, `TicketRail` and `AskPanel` as the source of product proof, then refine their framing and information density to look like a product launch asset.
- Rework section-specific layout in page files only after the shared primitives have a coherent new baseline.

## Accessibility and performance

- Preserve WCAG AA contrast, visible focus styles, 44px touch targets and reduced-motion behavior.
- Use native images with explicit dimensions and lazy loading below the fold; do not introduce large decorative assets, autoplay video or heavy animation libraries.
- Keep the site fast on a mid-range Android connection by relying on layout and existing HTML/CSS product surfaces.

## Validation

Review home and every major route at mobile, tablet and desktop widths. Confirm headings do not overflow, actions remain obvious, focus states remain visible, and every key claim is still backed by a product surface or concrete evidence.
