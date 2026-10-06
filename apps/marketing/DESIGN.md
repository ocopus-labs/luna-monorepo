# Design

## Theme

Light, and not by default. The scene: a café owner standing at the pass at 4pm, phone in one hand, sunlight coming through the front window, deciding whether to give a stranger their number. Any dark surface loses that fight — it's unreadable in that light and it signals "developer tool" to someone who is not a developer. The canvas is light because the room is.

The visual anchor is the **docket** — the thermal receipt, the kitchen ticket, the printed bill. It is the one physical object every one of these businesses touches a hundred times a day, and it is what ocopus actually produces. So the page is built from it: perforated panel edges, dashed tear-line rules, tabular figures, itemised rows that total. This is the signature, and it is the reason the page can't be mistaken for a generic light-mode SaaS template.

Warmth is carried by the accent, the copy and the photography — never by tinting the background toward cream. The body is a true neutral off-white at chroma 0, inherited from the app.

## Color

Strategy: **Committed.** Burnt orange is not a 5% accent — it carries the CTA band, the docket edges, the active states and the vertical accents. Reference: Klim's `#ff4500` orange drench, dialled back to a working-surface level of restraint. Everything else is a true neutral ramp so the orange never has to fight another hue.

All values OKLCH. The brand and the neutral ramp are inherited verbatim from `frontend/src/app.css` — identity preservation. The site and the app are one system.

| Token | Value | Role | Contrast |
|---|---|---|---|
| `--bg` | `oklch(0.985 0 0)` | Page canvas. True off-white, chroma 0 — deliberately not cream. | — |
| `--surface` | `oklch(1 0 0)` | Dockets, cards, raised panels. | — |
| `--surface-sunk` | `oklch(0.967 0 0)` | Inset wells, table headers, code. | — |
| `--ink` | `oklch(0.191 0.002 106.6)` | Headings and body. | 16.9:1 on `--bg` |
| `--ink-soft` | `oklch(0.44 0.004 106.6)` | Secondary body, descriptions. | 8.0:1 on `--bg` |
| `--ink-faint` | `oklch(0.556 0.004 106.6)` | Labels ≥14px bold only. Never body. | 4.8:1 on `--bg` |
| `--rule` | `oklch(0.922 0 0)` | Hairlines, dividers, tear lines. | — |
| `--brand` | `oklch(0.6848 0.1832 41.87)` | Fills, edges, focus ring, active. Never small text. | 3.1:1 — large/UI only |
| `--brand-ink` | `oklch(0.505 0.155 41.87)` | Orange *text* on light. The only orange allowed at body size. | 6.5:1 on `--bg` |
| `--brand-wash` | `oklch(0.967 0.016 42.4)` | Tinted panels, hover beds. | — |
| `--night` | `oklch(0.185 0.012 41.87)` | Inverted bands. Near-black tinted 0.012 toward brand hue, not toward warm-by-default. | — |
| `--night-ink` | `oklch(0.97 0.004 41.87)` | Text on `--night`. | 16.2:1 |

Semantic status (`--ok`, `--warn`, `--stop`) mirror the app's success/warning/destructive and appear only inside product surfaces, where they mean what they mean in the product.

Rule: colour never carries meaning alone. Every status has a glyph or a word beside it.

## Typography

One family: **Archivo Variable** (`wght` 100–900, `wdth` 62–125), self-hosted via `astro:fonts`.

Chosen against the reflex. The three brand words were *sturdy, unfussy, warm-blooded*; the reflex picks were Inter, Plus Jakarta and Fraunces — all on the reject list, and Inter is what the app uses as a functional default rather than a decision. Archivo comes from signage and newsprint: workmanlike, slightly squarish, with figures that hold up in a table. Its width axis does the work a second family would otherwise do, so the page gets real display contrast without pairing two grotesques against each other — a pairing that always reads as an accident.

- Display: `wght 700`, `wdth 88–95`, tracking `-0.03em` (never below `-0.04em`).
- Headings: `wght 600`, tracking `-0.02em`, `text-wrap: balance`.
- Body: `wght 400`, `1.65` leading, `text-wrap: pretty`, measure capped at `68ch`.
- Figures: `font-variant-numeric: tabular-nums` globally on anything in a column. Non-negotiable — the docket motif depends on numerals aligning.
- Labels: `wght 600` at 13–14px. Not all-caps-tracked as section grammar; caps appear only on genuine field labels inside product surfaces.

Scale (ratio ≈ 1.3, fluid): 13 · 14 · 16 · 18 · 21 · 27 · 35 · 45 · 58 · clamp to 76px max on display. Ceiling well under the 96px shout line.

## Layout

- Container 1200px, gutter `clamp(20px, 5vw, 40px)`.
- Section rhythm is varied, not uniform: `clamp(64px, 9vw, 120px)` standard, tightened to 48px where two sections are one thought, opened to 160px before a band change.
- Flexbox for one-dimensional runs; grid only where two axes are real. Breakpoint-free card runs use `repeat(auto-fit, minmax(280px, 1fr))`.
- Asymmetry is used deliberately: the hero is a 7/5 split, not centred; the module catalogue is a two-column list, not a card grid; the founder section is offset.
- Identical card grids are banned. Where three things must sit together they differ in size, weight or treatment.
- z-index is a named scale: `--z-sticky: 100`, `--z-overlay: 200`, `--z-modal: 300`, `--z-toast: 400`. No arbitrary 999.

## Components

**Docket** — the signature primitive. White surface, 1px hairline rule, radius 4px, and a perforated top/bottom edge produced with a `mask` of repeating radial gradients. Used for the hero product surface, the proof itemisation and the design-partner offer. Never nested.

**Product surfaces** — POS bill, kitchen ticket rail, order queue. Hand-built in the app's tokens, not screenshots and not illustrations. These are the page's imagery.

**Buttons** — solid `--brand` (primary), hairline (secondary), text-with-underline (tertiary). Radius 6px. Never `border` + wide `box-shadow` on the same element; the primary gets a defined 0 2px 6px shadow and no border, the secondary gets a border and no shadow.

**Rules** — dashed 1px `--rule` for tear lines, solid 1px for structural dividers. The dashed rule is the section separator; it replaces the eyebrow-label habit as the page's cadence device.

Radius ceiling: 12px on panels, 6px on controls, pill only on tags. Nothing at 24px+.

## Motion

Quiet and orchestrated once. A single staggered hero entrance on load (60ms increments, 500ms `cubic-bezier(0.16, 1, 0.3, 1)`), and below the fold nothing moves on scroll except two deliberate reveals — the module list and the proof docket — both of which enhance content that is already visible by default. Nothing is gated behind a class-triggered transition; JavaScript off, the page is finished.

Hover: 120ms, transform and colour only. No parallax, no scroll-jacking, no entrance animation on every section — that uniform reflex is the tell.

`@media (prefers-reduced-motion: reduce)` collapses every transition to an instant state change; the stagger becomes a single 1-frame fade.

## Imagery

Two kinds, both real:

1. **Product surfaces** built in HTML/CSS from the app's tokens. This is the primary imagery and it carries the "show, don't tell" principle.
2. **Photography** on the vertical pages — actual Indian service businesses at work, sourced from Unsplash with verified URLs. Searched as physical scenes ("steel thali counter mid-service", "barber's chair in a Mumbai salon"), never as categories ("restaurant", "gym"). Alt text is written as voice, not as a label.

No hand-drawn SVG, no sketchy illustration, no abstract blobs, no decorative grid overlays, no stock handshakes.
