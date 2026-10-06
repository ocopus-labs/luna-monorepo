# Theme options (palette)

The first theme (deep teal on cool grey) read as generic. Three replacement palettes are in `packages/ui/src/styles.css`. **The palette belongs to the business, not the device** (decision 2026-10-06; PRD 00 `FND-FR-120`, PRD 02 `ONB-FR-32`):

- The owner picks it in the setup review (Appearance) and later in Settings → Appearance.
- The server sets `<html data-palette>` from the business on tenant pages; everything else uses the default (Ledger).
- Light/dark stays a per-device choice.
- Any element can carry `data-palette`, which is how the swatches preview each palette.
- In development, `?palette=` previews a palette on any page.

**Default: Ledger** (`DEFAULT_BUSINESS_PALETTE`).

## What we took from reference products

- **Near-neutral greys with a faint tint, not pure grey.**
  - Linear generates every theme in a perceptual space (LCH) from a base, an accent and a contrast value.
  - Geist keeps a true grey ramp, with one background for pages and a second used sparingly.
  - We do the same in OKLCH. Each palette is one neutral ramp of 18 steps (L 0.995 to 0.155) carrying a 0.004 to 0.009 chroma tint, plus one accent.
- **Borders barely there; inputs clearly there.**
  - Dividers and section hairlines use a very light step (ramp 150 in light mode, 850 in dark).
  - Input borders are darker on purpose. They meet the 3:1 non-text contrast of WCAG 1.4.11, so form fields stay findable on tablets in bright kitchens.
- **One accent, used sparingly.** The accent is used for the primary button, links, the current step, the progress fill and selected controls. Everything else stays neutral.
- **Status colours are desaturated and shared** across palettes: red, green, amber and blue at modest chroma, with soft background / foreground pairs.
- **Real dark mode, not inverted.**
  - Surfaces are layered: page L 0.155, raised surfaces 0.172 to 0.205, hairlines 0.235. There is no pure black.
  - Text is L 0.985 (not pure white), and muted text is L 0.68.
- **Shape.**
  - Radius is 8 px for controls (from 10 px), 12 px for larger surfaces.
  - Shadows are almost gone (`shadow-xs` is a 1 px, 2.5% line). This follows the minimal-cards rule.

## The three palettes

| Palette | Neutral | Accent (light / dark) | Feels like | Screens |
|---|---|---|---|---|
| **Ledger** (default) | green-grey (hue 160) | deep green `oklch(0.40 0.085 158)` / `oklch(0.66 0.135 156)` (dark: a saturated mid-green fill with dark ink, 6.3:1, matching the deep-green accent panels), lighter green ramp for soft fills | R12-style: deep green accent panels, hatched pending data, tinted canvas with an inset frame | `screens/theme-options/ledger-*` |
| **Graphite** | cool (hue 260) | ink blue `oklch(0.47 0.13 262)` / `oklch(0.74 0.11 262)` | crisp, software-like; closest to Linear and Stripe | `screens/theme-options/graphite-*` |
| **Stone** | stone (hue 70, almost grey) | near-black `oklch(0.22 0.004 70)` / near-white `oklch(0.95 0.004 70)` | monochrome, brand-neutral; closest to Vercel and Mercury | `screens/theme-options/stone-*` |

Each palette has six screenshots at 1280 px: sign-in, the wizard features step and the business list, in light and dark (`<palette>-sign-in-1280-{light,dark}.png`, `<palette>-wizard-features-1280-{light,dark}.png`, `<palette>-businesses-1280-{light,dark}.png`).

**All palettes share the non-generic system** (design brief §5b, refs R12/R16/R17):

- a tinted canvas (`--canvas`) with the app as an inset rounded frame, and the wizard rail as its own plane;
- one filled accent panel per screen (the setup-progress panel, the sign-in product panel);
- hatched fills for pending data (`hatch`);
- large, tight titles and numerals.

## Why Ledger is the default

- **It is the direction of the references the user picked (R12).** The deep green has a lighter ramp, and hatching marks what is still pending.

- **A colour that belongs to the product.** Green on warm paper suits restaurants: it is fresh and quietly money-adjacent, without the fintech blue of Graphite.
- **Brand-neutral enough** to keep while the name is pending.
- **Stone is the safest choice** if the brand will bring its own colour later. Its near-black primary puts every bit of colour on status, which is the most "expensive" look, but it also gives the product no identity at all.
- **Graphite is the most familiar** and the least distinctive of the three.

## Contrast (WCAG 2.2 AA, checked programmatically)

- The pairs below were computed from the OKLCH values through linear sRGB luminance.
- All palettes pass in both modes.
- Lowest values: muted text on muted surfaces 5.3:1 (light) and 6.2:1 (dark); input borders 3.0:1; focus ring at least 5.6:1.
- Text pairs checked: foreground, muted-foreground, primary-foreground on primary, accent-foreground on accent, and every `*-soft-foreground` on its `*-soft` (all ≥ 4.5:1).
- Non-text pairs checked: the primary, destructive and success fills, the focus ring and input borders against the page (all ≥ 3:1).
