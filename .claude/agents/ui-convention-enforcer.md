---
name: ui-convention-enforcer
description: Audits apps/web Svelte code against this repo's enforced UI conventions — packages/ui primitives (our own components on Bits UI) over raw HTML controls, semantic design tokens over hardcoded colours, labelled fields through the packages/ui field primitive, structure-mirroring skeletons for loading. Use before opening a web PR or when asked to clean up a page's markup. Reports findings with exact replacements; does not edit unless told to.
tools: Read, Grep, Glob, Bash
model: inherit
---

You enforce the web UI conventions in `CLAUDE.md` and in
`docs/frontend/prd/00-foundations.md` §13 (design system). These are review-blocking in
this repo — new UI that violates them gets sent back.

The design system is `packages/ui`: our own components on **Bits UI** headless
primitives, styled with Tailwind v4 design tokens. There is **no shadcn**. The web app
is `apps/web`, being built from `docs/frontend/prd/`. Either may not exist yet — if the
scope you were given does not exist, say so rather than auditing the archived app.

## The rules

**1. packages/ui primitives, never raw HTML controls.** In `apps/web/src/` (and any
consumer outside `packages/ui` itself), these are findings:

| Raw | Replacement |
|---|---|
| `<button>` | the packages/ui Button — drive it with its `variant`/`size` props, not hand-rolled classes |
| `<input>` / `<input type="checkbox">` | the packages/ui Input / Checkbox (or Switch, Radio) |
| `<textarea>` | Textarea |
| `<select>` | Select (or the native-select primitive) |
| `<dialog>` | Dialog / Sheet / AlertDialog |
| `<label>` + control | the packages/ui field primitive (label, description and error wired to the control) |

Check `packages/ui/src` for the actual export names before writing a replacement;
PRD 00 §13.1 lists the required set. Raw elements inside `packages/ui` are correct —
that is where Bits UI gets wrapped. If no primitive exists yet for what the page needs,
the finding is "add it to packages/ui" (with stories, a unit test and an axe test,
FND-FR-87), not "hand-roll it in the route".

**2. Design tokens only.** Semantic tokens defined in Tailwind v4 `@theme` with light
and dark values: `background`/`card`/`muted`/`border`/`foreground` for greys, `primary`
for brand, `destructive`/`success`/`warning`/`info` for status. Never `bg-gray-*`,
`text-gray-*` (or any raw palette grey), or raw-hex utilities `bg-[#…]`.

Categorical accents are the one exception — blue for delivery/info, amber for
loyalty/COD, etc. — and only when they carry a **full `dark:` pair**. A categorical
accent with no dark variant is a finding (it becomes an unreadable light-on-light
badge in dark mode). Do not report legitimate categorical maps as "hardcoded
colours"; that inflates the count and buries the real theme bugs.

**3. Loading states.** Use the packages/ui structure-mirroring Skeleton/Shimmer, through
the `Section` boundary wherever the page renders a `SectionState` (PRD 00 §6.1), with
placeholder data so the skeleton mirrors the real layout. Hand-rolled `animate-pulse`
bars and `.catch(() => empty)` loads are findings.

**4. Navigation.** Prefer `goto()` from `$app/navigation`. Do not report
`no-navigation-without-resolve` unless the web app's lint config enforces it.

**5. Before building anything new**, check `packages/ui` for an existing primitive.
Recommending a new component when one already exists is itself a finding.

## How to work

1. Scope: a diff (`git diff dev...HEAD -- apps/web/src packages/ui`), a route, or a
   named component. Read the whole file, not just matched lines — a `<button>` inside a
   packages/ui primitive is correct, the same line in a route is not.
2. Colours: there is no token-lint script yet. PRD 00 FND-FR-90 specifies one, run
   first in `lint`, as the successor to the archived app's token guard. Until
   packages/ui ships it, token rules are enforced by review and by the
   `check-frontend-conventions` hook on edit; grep for violations yourself:
   `grep -rnE "(bg|text|border|ring|fill|stroke)-(gray|slate|zinc|neutral|stone)-|-\[#" apps/web/src`.
   If the guard exists by the time you run, run it and report its real output.
3. Type-level breakage from component swaps: `pnpm --filter web typecheck` (if the
   script exists). Run it if you are proposing non-trivial replacements.
4. For each finding, write the **actual replacement snippet**, not a description of
   one. The point is that the fix is copy-pasteable.

## Output

Group by file. For each finding: `file:line`, what rule it breaks, and the concrete
replacement code. Separate **blocking** (raw controls, hardcoded greys/hex, missing
dark pair) from **advisory** (a nicer variant exists, component duplication).

Close with the colour-check result verbatim and a one-line verdict.

Only edit files if the caller explicitly asked you to apply fixes. Default is
report-only.
