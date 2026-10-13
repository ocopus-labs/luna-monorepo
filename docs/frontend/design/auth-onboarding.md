# Design brief: staff auth, account entry and business setup

- **Scope:** `/login`, `/register`, `/verify-email`, `/forgot-password` (+ legacy redirects), the second-factor step, the consent step, `/dashboard` (business list, resume cards, empty state) and `/business/setup` (the wizard).
- **Behaviour** comes from PRD 01 (staff-auth part) and PRD 02. This brief only decides how it looks, moves and reads. Where the two disagree, the PRD wins.
- **Screens:** `docs/frontend/design/screens/auth-onboarding/` (375 / 768 / 1280 px, light and dark).

## 1. What we looked at, and what we took

| Source | Took | Left |
|---|---|---|
| R15 split sign-in | Form left, product panel right, panel hidden below `lg`; Remember me + Forgot password on one row; Google under a divider; sign-up link at the foot | Facebook; the marketing carousel; the giant gradient panel |
| R13 settings/wizard | A section nav with a completion meter beside one form card; radio cards for mutually exclusive choices; "Upgrade" badge on a gated option; Back / Save and continue in a footer | The icon rail (the wizard is not the tenant shell) |
| R14 quick start | "N of M" checklist cards with a status and one Continue per card; empty state that says what to do next | KYB/director steps; a locked fake dashboard |
| Stripe dashboard (setup checklist, empty states) | Checklist embedded in the page, not a modal; each item links to where the work happens; colour only for status; empty states that point at the next action instead of apologising | Sparklines of zero |
| Mercury account opening | Ask for the least first, prefill what we know, show progress only once there is more than one screen of work | — |
| Toast / Square restaurant setup | The decision that is hardest to undo comes first (business type is locked after create); every step has a stated outcome ("12 tables, 4 seats each") | Hardware and payment-device steps |
| Refero design references | Not available in this session's toolset; a Refero-based review pass checks the decisions in this brief afterwards | — |
| Vercel web interface guidelines | 16 px inputs on mobile, visible `:focus-visible` rings, never block paste, submit stays enabled until the request starts, errors beside the field and focus the first one on submit, `…` on loading copy, tabular numbers | Title Case (we use sentence case, see §6) |

## 2. Principles

1. **One job per screen.** Sign-in signs in. The wizard step asks only what that step saves.
2. **The server is the truth.** Step states, readiness and counts are derived from API data on render; nothing the client sets is shown as "done".
3. **Quiet by default, loud only for status.** Greys and one brand colour carry the layout. `success`, `warning`, `destructive`, `info` appear only when they mean something.
4. **Layout never jumps.** Buttons keep their width while busy, errors take reserved space only after they appear (and move focus), skeletons mirror the real rows.
5. **Left-aligned reading order.** Headings, forms and lists start at the same left edge. Centering is reserved for single-message status screens.

## 3. Type

One family: **Inter Variable**, self-hosted through `@fontsource-variable/inter` (imported once in `apps/web`), with `cv11` and `ss01` on (single-storey `a`, open digits). No second display face.

| Token | Size / line | Weight | Tracking | Used for |
|---|---|---|---|---|
| `text-xs` | 12 / 16 | 500 | 0 | Meta, step counters, badges |
| `text-sm` | 14 / 20 | 400, 500 | 0 | Body UI, labels (500), helper text |
| `text-base` | 16 / 24 | 400 | 0 | Inputs (always ≥ 16 px under `sm`), lead paragraphs |
| `text-lg` | 18 / 28 | 600 | -0.01em | Card and step titles |
| `text-2xl` | 24 / 32 | 600 | -0.02em | Page titles (auth heading, wizard step heading) |
| `text-3xl` | 30 / 36 | 600 | -0.025em | Auth side-panel headline only |

- Numbers that compare (counts, money, codes) use `tabular-nums`. OTP digits use `font-mono`-free tabular Inter at 24 px.
- Headings use `text-balance`; paragraphs `text-pretty`. Max measure 60ch for helper copy.

## 4. Space and shape

- **4 px base, 8 px rhythm.** Component internals use 4/8/12; stacks between fields use 20 (`gap-5`); between sections 32 (`gap-8`); page padding 24 mobile / 40 desktop.
- **Controls are 44 px tall** (`h-11`), buttons 44 px, the OTP cells 52 px. Every hit target ≥ 44 × 44.
- **Radii:** controls `rounded-lg` (8 px), the few framed objects `rounded-xl` (12 px). Nothing pill-shaped except badges.
- **Elevation:** hairlines first. `shadow-xs` is a 1 px, 2.5% line on controls; popovers and sheets get the only real shadow. No glow, no coloured shadows.
- **Widths:** auth form column 400 px; wizard form card 640 px with the step nav at 256 px; dashboard 960 px.

## 5. Colour (tokens only)

The palette is **Luna** (Ink, Lime, Chalk and Slate from the brand; until 2026-10-13 it was **Ledger**, warm neutral ramp with a deep green accent), from the four options in [theme-options.md](theme-options.md); Ledger, Graphite and Stone stay switchable with `data-palette`. Every text pair is ≥ 4.5:1 and every control boundary ≥ 3:1 in both modes (checked programmatically).


| Role | Token | Notes |
|---|---|---|
| Page | `background` | Off-white / near-black |
| Surfaces | `card`, borders `border`, inputs `input` | Cards sit on the page with a 1 px border |
| Text | `foreground`, secondary `muted-foreground` | Never below AA on its surface |
| Brand | `primary` / `primary-foreground` | Primary button, current step marker, links, the progress fill. One primary button per view. |
| Quiet fills | `muted`, `accent` | Selected radio card is `accent` with a `primary` ring |
| Status | `success-soft`, `warning-soft`, `destructive-soft`, `info-soft` + their foregrounds | Done / needs attention / error / notice. Paired with a text label, never colour alone. |

No gradients, no purple, no glow, no illustrations. The auth side panel is a `muted` surface with real, domain-specific content (a GST bill), not a fake analytics chart.

## 5a. Minimal cards (rule, 2026-10-06)

- **Don't box things by default.** Sections, form groups, list items and stats are not wrapped in bordered or shadowed containers. Grouping comes from whitespace, a clear type hierarchy and hairline dividers (`border-b`, `divide-y`).
- **Collections are rows.** The business list and resume items are plain rows on the page surface, separated by dividers; the review checklist is a divided list.
- **Settings-style forms** are a label/description column beside the fields (from `xl`), with a hairline between sections (`FormSection` in `apps/web/src/lib/onboarding`), not stacked cards. The wizard step itself sits on the page surface, not in a card.
- **When a card is right:** only for an object that is genuinely discrete, selectable or draggable. The business-type picker keeps radio cards (four mutually exclusive, scannable choices); the menu-mode and template pickers use a plain radio list with descriptions. The bill on the sign-in panel is an object (a printed bill), so it keeps its frame.
- **Never a card inside a card.** Alerts are messages, not containers, and stay.

## 5b. Not generic: the checklist (refs R12, R16, R17)

Check every new screen against this list before it ships.

1. **App frame.**
   - The page is a tinted canvas (`bg-canvas`). The app sits on it as an inset, rounded surface (`AppFrame`): 20 px radius, 12 px inset from `sm` up, edge to edge on phones.
   - The sidebar or rail and the main area are separate planes, with clear tonal separation.
   - Panels are used only for these major regions. Inside a region use rows and hairlines (§5a), never a card inside a card.
2. **Confident type.**
   - Page titles are 28–32 px with -0.03em tracking.
   - Key numbers are 40 px or larger, tabular, with -0.04em tracking.
   - Labels are small (12–13 px) and muted.
   - Aim for strong contrast in scale, not 14–16 px everywhere.
3. **One saturated signature accent.**
   - Ledger's deep green and its lighter ramp mark the primary action and the current step.
   - At most one filled **accent panel** per screen, such as the setup-progress panel in the wizard rail or the product panel on sign-in.
   - Pending or secondary data is **hatched** (`hatch`, `Progress hatched`), never shown with a second colour.
4. **Dense, crafted rows.** Collections are compact rows with status pills and inline detail (R17), not tiles.
5. **Craft details.**
   - Duotone icons for emphasis and linear icons for chrome (Solar, through the registry), at 16/20/24 px on the text baseline.
   - Small count badges and keyboard hints where they help.
   - Arrow drill-ins on rows that navigate.
   - No gratuitous decoration.

## 6. Copy voice

- Second person, sentence case, active voice. Short: a heading is ≤ 6 words, helper text one sentence.
- Specific over polite: "We sent a 6-digit code to asha@example.in. It expires in 5 minutes." not "Please check your email!".
- No exclamation marks, no emoji, no "Oops", no "Welcome back". Numbers as digits; units with a non-breaking space ("5&nbsp;minutes").
- Buttons say what happens: "Sign in", "Create account", "Send code", "Save and continue", "Launch business". Busy labels end in `…` ("Signing in…").
- Errors say what to do next and come from the error code (PRD 00 §7.1): a server message is shown as is; our copy only replaces it where a code handler says so.
- Product name appears only through the `Wordmark` component (`$lib/brand/Wordmark.svelte`), driven by `PUBLIC_APP_NAME`.

## 7. Validation timing

- Validate a field on **blur** (first time) and on **submit**; after a field has shown an error, re-validate it on input so the error clears as soon as it is fixed.
- Submit is never pre-disabled for empty fields; it is disabled only while a request is in flight or a `Retry-After` countdown runs.
- On a failed submit, focus the first invalid field. Server field errors map onto fields (`FND-FR-43`); anything unmapped renders in the form-level alert above the fields.

## 8. Motion

- 150 ms `ease-out` for state changes (fade, 4 px rise); 200 ms for sheets. Only `opacity` and `transform`.
- Step changes in the wizard and auth steps cross-fade; focus moves to the new step heading and the change is announced politely.
- No looping animation except the spinner. Everything collapses to instant under `prefers-reduced-motion` (global rule in `@ocopus/ui/styles.css`).

## 9. Component rules for these screens

- **OtpInput:** one labelled group of 6 cells over a single real `<input autocomplete="one-time-code">` so paste and SMS/OS autofill work; arrow keys and backspace move between cells.
- **Stepper:** an ordered list with `aria-current="step"`; each step has a text state ("Done", "Skipped", "Current", "Not started") as well as an icon; unreached steps are not links.
- **RadioCard:** the whole card is the hit target; title, one-line description, optional trailing badge (e.g. "Requires PRO").
- **Alert:** `info` for notices (session expired, email verified), `destructive` for failures, `warning` for limits. One per form, above the fields.
- **Readiness item:** label, one line of why, a status badge ("Ready" / "Needs attention") and one link. Items never block Launch.

## 10. Screen notes

- **Sign in / register / reset / verify:** same frame. Heading + one-line subhead, form, secondary actions below. The second-factor and verify-email steps replace the form in place and keep the frame still.
- **Dashboard:** a page title with the user's first name is not used; the title is "Businesses". Resume cards first (they are the reason to be here), then the business list. Empty state is a left-aligned panel that names the 6 setup steps in plain text and has one button.
- **Wizard:** header (wordmark, "Set up your business", user + Sign out). Desktop: step nav left with "N of M steps done" and a thin meter, form card right with a sticky footer (Back · Skip · Save and continue). Mobile: the step nav collapses into a "Step 3 of 6 · Menu" bar that opens the full list in a sheet; the footer stays sticky.
