# Theme options (palette)

Four palettes are in `packages/ui/src/styles.css`: **Luna** (the default since 2026-10-13), Ledger, Graphite and Stone. **The palette belongs to the business, not the device** (decision 2026-10-06; PRD 00 `FND-FR-120`, PRD 02 `ONB-FR-32`):

- The owner picks it in the setup review (Appearance) and later in Settings → Appearance. Luna is listed first and marked "Default".
- The server sets `<html data-palette>` from the business on tenant pages; everything else (sign-in, the account area, a business that never chose) uses the default.
- Light/dark stays a per-device choice.
- Any element can carry `data-palette`, which is how the swatches preview each palette.
- In development, `?palette=` previews a palette on any page.

**Default: Luna** (`DEFAULT_BUSINESS_PALETTE` in `packages/domain/src/palettes.ts`). `:root` / `.dark` carry the same values as `[data-palette='luna']`, so a page with no palette attribute is Luna too. A stored `settings.palette` is only written when an owner saves one, so "unset" and "chose Ledger" are distinguishable; unset businesses get Luna, and an explicit Ledger (or Graphite, Stone) stays.

## Luna (default)

The product is Luna by Ocopus Labs. The palette is built from the brand's four colours:

| Brand | Hex | OKLCH | Role |
|---|---|---|---|
| Ink | `#151719` | `oklch(0.203 0.005 248)` | light: text, the accent panel; dark: the page |
| Lime | `#C9F36A` | `oklch(0.907 0.17 124)` | the primary **fill** in both modes (Ink text on it); dark: also every accent mark |
| Chalk | `#F5F5F0` | `oklch(0.969 0.007 106)` | light: the hue of the surfaces; dark: text |
| Slate | `#777D83` | `oklch(0.587 0.012 248)` | the hue of the cool greys (muted text, input borders) |

**Primary is a fill; `primary-ink` is the mark.** Lime on a light surface is about 1.3:1, so it can never be a text, icon, border or focus colour there. The token system expresses this once, not per component:

- `--primary` is the fill (`bg-primary`, always with `text-primary-foreground`).
- `--primary-ink` is the same accent as a mark: a lime-olive `oklch(0.47 0.115 130)` (`#456714`) in light mode, the lime itself in dark mode. In Ledger, Graphite and Stone it equals `--primary`, so they look exactly as before.
- In `@theme`, Tailwind's per-utility namespaces (`--text-color-primary`, `--border-color-primary`, `--ring-color-primary`, `--outline-color-primary`, `--stroke-primary`, `--text-decoration-color-primary`, `--caret-color-primary`, `--accent-color-primary`) all point at `--primary-ink`. So every existing `text-primary`, `border-primary`, `ring-primary/30`, `stroke-primary`, … (≈150 uses) became legible without touching them. `bg-primary` and SVG `fill-primary` (a shape's surface, like the brand tile or a seated chair) stay the lime.
- Indicator fills that carry no label (progress fills, the switch track, the tab underline, the "now" line, status dots, row rules) use `bg-primary-ink`. A checked radio is a lime fill with an Ink dot, like the checkbox.
- `--ring` is a lime-olive `oklch(0.5 0.12 130)` in light mode (5.5:1 on the page) and the lime in dark mode (14:1).

| Token | Light | Dark |
|---|---|---|
| background | `oklch(0.983 0.003 106)` `#fafaf7` | Ink `oklch(0.203 0.005 248)` |
| foreground | Ink | Chalk |
| canvas / card / popover | 0.945 / 0.997 / 0.997, hue 106 | 0.163 / 0.222 / 0.25, hue 248 |
| muted / muted-foreground | 0.957 / `oklch(0.49 0.011 248)` | 0.25 / `oklch(0.72 0.01 248)` |
| border / input | 0.907 / `oklch(0.64 0.01 248)` | 0.285 / `oklch(0.54 0.01 248)` |
| primary / primary-foreground | Lime / Ink | Lime / Ink |
| primary-ink / ring | `oklch(0.47 0.115 130)` / `oklch(0.5 0.12 130)` | Lime / Lime |
| accent / accent-foreground | pale lime `oklch(0.955 0.055 122)` / `oklch(0.37 0.08 128)` | `oklch(0.3 0.045 126)` / `oklch(0.92 0.12 124)` |
| accent-panel / -foreground / -raised | Ink / Chalk / near-white | `oklch(0.255 0.007 248)` / Chalk / 0.31 |

**Status colours stay off the lime.** Success moved from green (hue 155) to a teal-green (hue 172, `oklch(0.5 0.095 172)` light, `oklch(0.74 0.105 172)` dark) and warning is a warmer amber (hue 68). The check requires every status colour to be at least ΔE<sub>OK</sub> 0.12 from the primary in both modes (closest: warning, 0.18).

**Charts** (shared by every palette; names in `apps/web/src/lib/team/schedule.ts`): lime, amber, blue, pink, teal, coral, violet, slate. In light mode the lime is deeper (`oklch(0.63 0.165 131)`) so a lone series is 3:1 on the page; in dark mode it is the brand lime. Every series is ≥ 3:1 against the page; chart-1..5 stay ≥ ΔE<sub>OK</sub> 0.06 apart under simulated protanopia, deuteranopia and tritanopia (Machado 2009), and all eight ≥ 0.08 apart with typical vision. The old set had no lime and its teal/green pair was the one deuteranopes confused; stored category colours keep their slot (`chart-1` is now Lime, `chart-5` Teal).

**Contrast is a test.** `packages/ui/scripts/check-contrast.ts` reads `styles.css`, resolves each palette through the cascade (`:root` → `.dark` → palette light → palette dark) and checks every text pair (≥ 4.5:1), every control/focus/chart pair (≥ 3:1), the chart CVD distances and status-vs-primary. `pnpm --filter @ocopus/ui contrast` prints the table; `test/contrast.test.ts` runs it in `pnpm --filter @ocopus/ui test` and also asserts the brand hexes round-trip (Lime fill `#c9f36a`, Ink `#151719`, Chalk `#f5f5f0`). Luna's lowest values: muted text on canvas 5.3:1 (light), input borders 3.2:1 (light) / 3.4:1 (dark), lime-olive text on muted 5.8:1, focus ring 5.5:1 (light).

**Where else the default lives:** `DEFAULT_BUSINESS_PALETTE` (domain) feeds the API's `resolveBusinessPalette` (business list/context, storefront config, order board, waitlist and unsubscribe pages), client-core's parsers, the web `hooks.server.ts` fallback and the PWA (`apps/web/src/lib/pwa/manifest.ts`: `theme_color`/`background_color`, `/offline.html`, and the `theme-color` metas in `app.html`, all from `colors.generated.ts`; rerun `scripts/manifest-colors.mjs` after changing a palette). The PWA icons and favicon are brand assets (`packages/brand`) and were not regenerated here. The marketing site has its own tokens (`apps/marketing/src/styles/tokens.ts`); its accent now follows Luna (lime-olive on white, lime on the ink band).

Screens: `screens/theme-luna/` (1440 and 390, light and dark; `before/` holds the same views in the previous default, Ledger).

## Earlier palettes

The first theme (deep teal on cool grey) read as generic; Ledger, Graphite and Stone replaced it on 2026-10-06, and Ledger was the default until Luna.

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
