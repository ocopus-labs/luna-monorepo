# Assistant UI/UX Audit

**Date:** 2026-07-27 · **Scope:** `frontend/src/lib/components/assistant/`, `ai-elements/`, `(protected)/[business]/[slug]/assistant/`
**Companion doc:** [`AGENT-REDESIGN-PLAN.md`](./AGENT-REDESIGN-PLAN.md) (architecture + phasing)

Audited against the UI/UX Pro Max rule set, ordered by that framework's priority bands.
Every finding below was verified against the code — claims that didn't survive checking
were dropped (see §9).

---

## 0. Headline

The assistant's problems are **not mostly in the assistant**. The single largest defect is
repo-wide: `src/lib/components/ui/button/button.svelte:17-27` defines a button scale where
the **largest variant is 32px tall and the default is 28px with 12px text**. Nothing in the
scale reaches the 44×44px minimum. Every button in the product fails the touch-target rule,
and the assistant inherits it three times over (panel header, suggestion chips, approval
buttons).

Fixing the assistant's UI without fixing that scale just produces a nicer-looking surface
that is still unusable on a phone in a busy restaurant — which is the actual usage context.

---

## 1. Accessibility (CRITICAL)

### 1.1 🔴 The floating panel is a modal that isn't one

`jay-panel.svelte:61` renders a `fixed … z-50` overlay as a plain `<div>`:

- no `role="dialog"`, no `aria-modal`, no `aria-labelledby`
- no focus trap — Tab walks straight out of the panel into the page behind it
- no Escape-to-close
- no focus return to the FAB when it closes
- no autofocus into the composer when it opens

A keyboard user opens the panel and their focus is still on the page underneath.

**Fix:** wrap in shadcn `Dialog`/`Sheet` (non-modal variant) or add the four behaviours by
hand. Prefer `Sheet` on mobile, floating card on desktop.

### 1.2 🔴 `success` and `warning` tokens fail contrast as text

`app.css:28-31` (light mode):

| Token | Value | Used as | Approx. ratio on its `/10` background |
|-------|-------|---------|----------------------------------------|
| `--warning` | `oklch(0.79 0.16 84)` | `text-warning` on `bg-warning/10` | **~1.9:1** |
| `--success` | `oklch(0.627 0.17 149.2)` | `text-success` on `bg-success/10` | **~3.0:1** |

Both are below the 4.5:1 minimum. This is exactly what `jay-tool-part.svelte:89-102`
renders for the "Done" and "Needs approval" badges — the two states an operator most needs
to read at a glance.

**Fix:** darken the light-mode `--success`/`--warning` ramps for *text* use (add
`--success-text` / `--warning-text` at ~`oklch(0.45 …)` / `oklch(0.52 …)`), or render these
badges as solid `bg-success text-success-foreground`. The dark-mode values are fine.

### 1.3 🟠 Raw output blocks are unlabelled

`jay-tool-part.svelte:136-158` — the "Input" / "Result" headings are loose `<p>` elements
with no `aria-labelledby` link to their `<pre>`. A screen reader hits an unannounced blob
of JSON.

**Fix:** `id` on the heading, `aria-labelledby` + `tabindex="0"` on the scrollable `<pre>`
(scroll containers need to be focusable to be keyboard-scrollable).

### 1.4 ✅ Passing

- `Conversation.Root` sets `role="log"` (`conversation.svelte:32`) — streaming output *is*
  announced. 
- `Alert` sets `role="alert"` (`alert.svelte:38`).
- All icon-only buttons in `jay-panel.svelte` have `aria-label`.
- Tool state is conveyed by text + colour, not colour alone.

---

## 2. Touch & Interaction (CRITICAL)

### 2.1 🔴 The button scale tops out at 32px

`button.svelte:17-27`:

```
default  h-7  (28px)  text-xs (12px)
xs       h-5  (20px)
sm       h-6  (24px)
lg       h-8  (32px)
icon     size-7    (28px)
icon-xs  size-5    (20px)
icon-sm  size-6    (24px)   ← panel header uses this
icon-lg  size-8    (32px)
```

Minimum is 44×44. Concrete assistant failures:

| Element | File | Actual |
|---------|------|--------|
| Panel Clear / Maximize / Close | `jay-panel.svelte:67-90` | **24×24** |
| Suggestion chips | `jay-chat.svelte:103` (`size="sm"`) | **24px tall** |
| Approve / Reject | `jay-tool-part.svelte:177-190` | ~28px |
| Tool-call disclosure row | `jay-tool-part.svelte:123` (`py-2` + `text-sm`) | ~36px |
| FAB | `jay-panel.svelte:105` (`h-12 w-12` override) | 48px ✅ |

The FAB is the only one that passes, and only because it overrides the scale.

**Fix:** introduce `touch`-sized variants (`h-11` / `size-11`) and use them on every
assistant control, or — better — rebase the whole scale up one step and add a `compact`
opt-in for dense tables. This is a repo-wide decision, not an assistant one.

### 2.2 🟠 `cursor-pointer` missing on the tool disclosure

Tailwind v4 removed the `button { cursor: pointer }` default, and this repo's base `Button`
does **not** add it back (`button.svelte` has no `cursor-pointer`) — which is why
`suggestion.svelte:38` has to add it manually. `Collapsible.Trigger` in
`jay-tool-part.svelte:123` adds no such class, so the most-clicked element in a tool result
shows an arrow cursor.

**Fix:** add `cursor-pointer` to the base `Button` recipe once, and to the trigger.

### 2.3 🟠 Approve is styled as the safe default

`jay-tool-part.svelte:177-183` gives **Approve** `variant="default"` (solid primary) and
**Reject** `variant="outline"`. On an irreversible money action — refund, cancellation,
delete — the visually dominant, muscle-memory button is the destructive one. Note also that
this repo's `destructive` variant is a *tinted chip*
(`bg-destructive/10 text-destructive`), not a solid button, so it reads as less severe than
`default`.

**Fix:** make Reject the visually primary action, put the concrete consequence in the button
label ("Refund ₹450"), and add a solid `destructive-solid` variant for confirmations.

---

## 3. Performance (HIGH)

### 3.1 🔴 Tool output is re-serialized on every streaming tick

`jay-tool-part.svelte:110-118` — `pretty()` calls `JSON.stringify(value, null, 2)` inside
the template, unmemoized. Svelte re-runs it on every reactive update. During a stream that's
many times per second, on results that can be thousands of rows (`get_orders`,
`get_inventory`). The `max-h-64` container then renders the whole string and clips it.

**Fix:** `$derived` the serialized string, truncate above ~10 KB with a "show full result"
affordance, and skip serialization entirely while `state === 'input-streaming'`.

### 3.2 🟠 Zero `prefers-reduced-motion` support anywhere

A grep across `frontend/src` for `prefers-reduced-motion` / `motion-safe` / `motion-reduce`
returns **nothing**. The assistant animates the collapsible, the reasoning disclosure, the
chevron rotation, and the streaming text.

**Fix:** a global `@media (prefers-reduced-motion: reduce)` block in `app.css` zeroing
transition/animation durations. One-time, repo-wide.

### 3.3 🟠 Layout jump during the readiness check

`jay-chat.svelte:67-85` branches on `blocked` → alert, else → chat. There is no branch for
`readiness.state === 'checking'`, so the full composer renders immediately and is then
replaced by a blocked alert once `/ai/status` answers. Content jumps.

Note `/ai/status` is slow by construction — it opens a full MCP session just to count tools
(`chat.controller.ts:110`), so this window is not brief.

**Fix:** a `checking` branch rendering `Shimmer` (already installed at
`ai-elements/shimmer`, currently unused by the assistant) mirroring the real layout — which
is the repo's own documented convention.

### 3.4 🟡 No message virtualization

Every message renders always, and each assistant message re-parses markdown through
`Response`. A 100-turn session will feel heavy.

---

## 4. Layout & Responsive (HIGH)

### 4.1 🔴 `100vh` breaks on mobile

- `assistant/+page.svelte:27` — `h-[calc(100vh-8rem)]`
- `jay-panel.svelte:62` — `h-[min(36rem,calc(100vh-6rem))]`

On mobile browsers `100vh` excludes retracting chrome, so the composer sits below the fold
until the user scrolls. Should be `100dvh`.

The `8rem` is also a magic number encoding the current header height; if that header wraps
at narrow widths the chat overflows the viewport.

**Fix:** `100dvh`, and derive the offset from a layout CSS variable rather than a literal.

### 4.2 🔴 The panel collides with the mobile bottom nav

`jay-panel.svelte:62` pins the panel to `right-4 bottom-4` at `w-[min(26rem,calc(100vw-2rem))]`.
On a 375px phone that's a 343px-wide card covering almost the entire screen — but it is not
a modal (§1.1) — and `bottom-nav.svelte` occupies the bottom of the viewport, so the
panel's composer and the FAB both sit on top of the primary navigation.

**Fix:** below `md`, render as a full-height `Sheet` instead of a floating card, and offset
the FAB above the bottom-nav height.

### 4.3 🟠 Assistant messages have no measure limit

`jay-chat.svelte:114` — assistant messages are `w-full` with no `max-w`. On a 1440px+
display with the sidebar collapsed, prose runs well past 120 characters per line against
the 65–75 target. The user bubble is correctly capped at `max-w-[85%]`; the side that
actually produces long prose is not.

**Fix:** `max-w-[68ch]` on the assistant text column (not on tool results, which want the
width), and centre the thread column.

---

## 5. Typography & Color (MEDIUM)

### 5.1 🟠 Body text below the 16px mobile minimum

- `jay-chat.svelte:119` — user message body is `text-sm` (14px)
- `button.svelte:18` — the *default* button is `text-xs` (12px)

16px is the minimum for body copy on mobile, both for legibility and to stop iOS Safari
zooming on input focus.

### 5.2 🟡 No explicit line-height on message prose

Nothing sets 1.5–1.75 on the message body; it inherits. Worth pinning explicitly on the
`Response` container since markdown output is the primary content type here.

---

## 6. Animation (MEDIUM)

Covered by §3.2 — the gap is reduced-motion, not the animations themselves. Durations in use
(default Tailwind 150ms) sit correctly in the 150–300ms band.

---

## 7. Style & Component Selection (MEDIUM)

### 7.1 🟠 Installed primitives are going unused

Present in `ai-elements/` and **not used anywhere**:

| Primitive | What it would fix |
|-----------|-------------------|
| `conversation-empty-state.svelte` | §8.1 — jay-chat hand-rolls its own instead |
| `model-selector/` | No model picker, despite the backend accepting `providerSlug` |
| `prompt-input/attachments/` + `action-menu/` | No file/image input |
| `shimmer/` | §3.3 — no loading skeletons |
| `sources/`, `inline-citation/` | No link from a stated figure back to its tool result |
| `task/`, `chain-of-thought/` | No live "Reading orders…" activity line during streaming |

A full attachment pipeline, a model selector, and a citation system are already sitting in
the repo. The assistant uses none of them.

### 7.2 ✅ Passing

- No emoji icons — Lucide SVG throughout, consistent 16px sizing.
- Semantic design tokens only; no `bg-gray-*`, no raw hex. Token guardrail is clean.
- Panel and page share one component with a `compact` prop, so the two surfaces can't drift.

---

## 8. Content & Empty State

### 8.1 🟠 The empty state is four hardcoded strings

`jay-chat.svelte:36-41` — one icon, one line, four suggestions identical for a franchise
owner and a cashier, with no time or business-type awareness. It is also the *only* place
capability is communicated, and it disappears the moment the first message is sent.

Reference products all do the same three things this doesn't: centre the composer rather
than docking it, greet by name, and group suggestions into capability categories that hint
at the breadth behind them. With 40+ tool files available, four chips actively undersell it.

### 8.2 🟠 Errors are terminal

`jay-chat.svelte:140-151` renders `chat.error.message` in `font-mono text-xs` — a raw
transport error string shown to a restaurant manager — with a Retry button and nothing else.
No mapping of common failures (rate limit, provider down, quota exhausted) to plain language
and a next step.

---

## 9. Charts & Data (LOW)

Tool results that are inherently tabular (`get_orders`, `get_inventory`) or time-series
(`get_sales_summary`, analytics) render as `<pre>` JSON — no table, no chart, and therefore
no accessible data-table alternative either. This is the same defect as **A4** in the
architecture plan, and Phase 3 there is what fixes it.

---

## 10. Claims checked and rejected

Stated for the record, so they don't get "fixed":

- **Streaming output is not announced to screen readers** — false. `Conversation.Root` sets
  `role="log"` (`conversation.svelte:32`), which implies `aria-live="polite"`.
- **Alerts lack `role="alert"`** — false, `alert.svelte:38` sets it.
- **Icon buttons lack labels** — false, all four in `jay-panel.svelte` have `aria-label`.
- **Hardcoded colours violate the token guardrail** — false. The assistant components are
  fully token-based; the contrast problem in §1.2 is in the token *values*, not in their use.

---

## 11. Recommended sequencing

These fold into the phases in `AGENT-REDESIGN-PLAN.md` rather than forming a separate track:

| When | Do |
|------|----|
| **Before Phase 2** (repo-wide, unblocks everything) | Button scale ≥44px (§2.1); `cursor-pointer` on base Button (§2.2); light-mode `success`/`warning` text ramps (§1.2); global reduced-motion block (§3.2) |
| **Phase 2** (thread UX) | Panel dialog semantics + focus trap + Escape (§1.1); mobile Sheet + bottom-nav offset (§4.2); `100dvh` (§4.1); `max-w-[68ch]` measure (§4.3); 16px body text (§5.1); new empty state (§8.1); Shimmer readiness state (§3.3); friendly error mapping (§8.2); wire the model selector (§7.1) |
| **Phase 3** (tool UI) | Memoized/truncated serialization (§3.1); labelled + focusable output regions (§1.3); Reject-primary approval cards with consequence labels (§2.3); table/chart renderers (§9); citations via `sources`/`inline-citation` (§7.1) |
| **Phase 4** | Attachments via the existing `prompt-input/attachments` pipeline (§7.1); message virtualization (§3.4) |
