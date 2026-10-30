# Page archetypes (UI-1)

Every staff, HQ and admin page is one of five archetypes: **Overview**, **Report**, **List**, **Detail** and **Settings form**. Each is built only from the shared parts in `packages/ui/src/page/`, so a new page looks right because of how it's built. Guest pages and the POS till/KDS have their own visual direction and are out of scope, except where they reuse the table, empty and figure parts.

Status: **approved** (UI-1, user 2026-10-28) and **built** (UI-2: the parts below are the shared, tested components in `@ocopus/ui`). The reference pages are Storybook stories under `packages/ui/src/reference/` (*Reference/…*); every part has its own stories under *Page/…*. UI-4..n move pages onto them: follow §9, "How to build a page". Before/after shots: `tmp-inv/ui1/index.md`.

## 0. The look, and why it isn't generic

The shell stays as it is: a dark tinted canvas (`bg-canvas`), the sidebar as its own plane, and the content as an inset rounded surface (`bg-background`, R16). Inside that surface, five decisions give pages a character of their own:

1. **One answer per page, set big.** Every Overview and Report has a single *lead* figure at 44 px (`Kpi emphasis="lead"`). The next size down is 26 px. Labels are 13 px muted, so the step between a label and its figure is more than 3×. Nothing else on the page competes with the lead: section titles are 15 px.
2. **One raised surface.** The summary (`KpiGrid`) is the only bordered surface on a page. Everything else sits flat on the page surface, grouped by whitespace and hairlines, following the "minimal cards" rule in `CLAUDE.md`. There are no three equal cards and no card inside a card.
3. **Hatch means "not yet".** Secondary or pending data is hatched in its own tone (the `hatch` utility): not-yet-due money, last week's bars behind today's, stock at the DC that hasn't been sent on, a size that isn't sold. First-run previews are hatched sketches of what is coming. Solid colour is reserved for what is real now.
4. **One saturated accent.** Lime (`primary` / `chart-1`) marks only the thing that matters: today's bars, the selected cell, the primary button, this store's row. Status colour is used only for exceptions (overdue, sold out, unsaved), and always with words.
5. **Dense, crafted rows.** A table cell holds one value and at most one muted sub-line. Zeros are quiet, and rows that are all zero are folded into one sentence. Row actions sit in a menu.

What we leave out on purpose: eyebrow labels over sections, pill rows, gradients and glows, filler intros, KPI tiles for figures nobody acts on, and "New" as a comparison.

## Decisions (user 2026-10-28)

The open questions from the first review, answered "keep defaults":

1. **One raised surface.** The summary (`KpiGrid`) is the only bordered, raised surface on a page. Everything else stays flat, separated by thin dividers.
2. **Compact rupees in summaries only.** Summary figures use the compact form from ₹1 lakh up (₹21.1L, exact amount on hover and for screen readers). Tables always show whole rupees.
3. **Overview layout.** At 1280 px and wider, "Needs you" sits in a right-hand column, and the store's own sales come first on the left.
4. **Detail pages open read-first**, with an Edit button. The product page is not an always-open form.
5. **Lime as text in light mode.** Wherever lime is used as text, light mode uses the darker olive `primary-ink` token, which meets AA contrast. `text-primary` already maps to it. Lime stays for fills, bars and the primary button. Dark mode is unchanged.

## 1. The five archetypes

| Archetype | Use it when | Don't use it when | Reference story | Rebuilt from (UI-0 score) |
|---|---|---|---|---|
| **Overview** | A person lands here to see "how are we doing and what needs me" for one place (a store, the brand, the platform). | The page answers one question about one subject (that's a Report). | *Reference/Overview (Store dashboard)* | Store Dashboard (3) |
| **Report** | Figures about one subject across a dimension (outlets, suppliers, days), read and exported, rarely edited. | The rows are records you open and change (that's a List). | *Reference/Report (HQ Purchasing)* | HQ › Purchasing (1) |
| **List** | A collection of records to find, filter, select and open. | There are fewer than ~5 rows, always (put them on the parent's Detail page). | *Reference/List (Products)* | Products (2) |
| **Detail** | One record: its state, facts, parts and actions. | You only edit (that's a Settings form or an editor). | *Reference/Detail (Product)* | Product detail (2) |
| **Settings form** | Rules that change how the business works; saved together. | It's a one-off wizard (keep the wizard pattern from `business/setup`). | *Reference/Settings form (Inventory)* | Settings › Inventory (2) |

### Slot layout

All five use one vertical rhythm: `PageHeader`, then 40 px (`gap-10`), then the blocks. Detail and List pages use 24–32 px between header and body, because their body is one block.

```
Overview                         Report                           List
┌ PageHeader ───── [date][New]┐  ┌ PageHeader ──────── [Export]┐  ┌ PageHeader ─ [Import][Add]┐
│ ┌ KpiGrid: lead + 3 ┐ ┌Needs┐│  │ ┌ KpiGrid ─────────────────┐ │  │  tabs                     │
│ │ ₹48,395  ▂▃▅▄▃    │ │ you ││  │ │ lead ₹21.1L │ 4 figures  │ │  │ FilterBar: search·2·count │
│ └───────────────────┘ │list ││  │ │ BucketBar   │            │ │  │ Table (sticky name col)   │
│ Top products │ Recent └─────┘│  │ └──────────────────────────┘ │  │  ☐ ▢ Name     Cat  ₹  pcs ⋯│
│ (HQ) All outlets today       │  │ Section: By outlet [filter]  │  │ pager                     │
└──────────────────────────────┘  │  table + folded zero rows    │  └───────────────────────────┘
                                  │  footnote attached           │
Detail                           │ Section: secondary table     │  Settings form
┌ ← back                       ┐  └──────────────────────────────┘  ┌ nav │ PageHeader          ┐
│ PageHeader [status] [⋯][Edit]│                                    │     │ "What happens" box   │
│ FactList (4–5 facts)         │                                    │     │ Group │ rows         │
│ Section: primary parts       │                                    │     │ Group │ rows         │
│  (matrix / lines) + inline   │                                    │     │ sticky FormFooter    │
│  expanded row                │                                    └─────┴──────────────────────┘
│ Section: about / history     │
└──────────────────────────────┘
```

| Slot | Part | Rules |
|---|---|---|
| Header + actions | `PageHeader` | The title is 28/36 semibold, −0.02em. Then an optional description (one sentence, ≤ 62ch) and one `meta` line of plain words ("9 outlets · Updated 10:42") instead of chips. Actions go on the title line, secondary first and at most **one** primary. A destructive action goes in the overflow menu (`RowActions`), never as a red button in the header. Detail pages get a `back` link. Tabs (`PageTabs`) go in the `tabs` slot. |
| Summary | `KpiGrid` + `Kpi` | See §3. Overview and Report only. Detail uses `FactList` instead (figures at body size). List and Settings have no summary. |
| Primary content | `Section` + table / list / matrix | The thing the page is for. `Section` = title (15 px), optional count, description (13 px muted, ≤ 68ch), actions on the right (a filter, "View all"), content, footnote. |
| Secondary | `Section` | Supporting tables and lists, after the primary one. On an Overview at ≥ 1280 px the **action list** ("Needs you") sits in a 19 rem right column. |
| Footnotes | `Section footnote` / `SettingsGroup footnote` | Always directly under what they explain, never at the bottom of the page. This is also where zero rows are folded: "Nothing open at 6 outlets: Andheri, …". |
| Save | `FormFooter` | Settings forms and editors only. Sticky to the bottom of the content surface. One Save for the page, with Discard beside it and the state in words ("2 unsaved changes"). |

## 2. Spacing and type scale (tokens)

The type scale uses Tailwind sizes. Colours are the semantic tokens in `packages/ui/src/styles.css`.

| Role | Size / line | Weight | Colour |
|---|---|---|---|
| Lead figure | 44/48 (`text-[2.75rem]`), −0.035em | 600 | `foreground` |
| Page title | 28/36 (`text-[1.75rem]`), −0.02em | 600 | `foreground` |
| Figure | 26/32 (`text-[1.625rem]`), −0.02em | 600 | `foreground`; `muted-foreground` when quiet |
| Empty-state title | 18/28 | 600 | `foreground` |
| Section / group title | 15/24 | 600 | `foreground` |
| Fact value (Detail) | 16/24 | 600 | `foreground` |
| Body, table value | 14/20 | 400–500 | `foreground` |
| Label, description, meta | 13/18–20 | 400 | `muted-foreground` |
| Sub-line, legend, footnote | 12/16–18 | 400 | `muted-foreground` |

Numbers are always `tabular-nums` and `en-IN` in every language.

| Spacing | Value |
|---|---|
| Content column | `RefShell`/`ShellPlanes`: 48 px side padding at `lg`, 44 px top. Reports and Lists `max-w-[76rem]`; Detail `max-w-5xl`; Settings `max-w-[68rem]` including its 12 rem nav. |
| Between page blocks | 40 px (`gap-10`); List/Detail header → body 24–32 px |
| Inside a section | title → content 16 px; content → footnote 12 px |
| Summary surface | 24 px padding for the lead, 20 × 24 px for each figure cell, 1 px hairlines between cells, radius 18 px |
| Table rows | 56 px (`h-14`), so 40 px targets fit at 1280 × 800. A pointer-only dense mode (40 px) is `DataTable density="compact"`. |
| Settings rows | at least 48 px, 16 px vertical padding, hairline between rows; groups 32 px apart with a rule |

## 3. KPI rules

- **Four to six figures per page, one of them the lead.** More belong in a table. The lead answers the page's question ("How much do we owe?", "How are today's sales?"). The rest are figures a person acts on. A figure that is always zero, or that duplicates another (Money taken = Net sales), is dropped. Counts that explain a figure go in its `sub` line ("14 receipts · oldest 21 Oct") and don't get a tile of their own.
- **Never truncate a number, never wrap a label.** Figures and secondary labels are `whitespace-nowrap`. The grid reflows with container queries (`@container`, `auto-fit minmax(15rem, 1fr)`): a secondary tile is never narrower than 240 px. The lead sits beside the tiles only when it has a breakdown (a legend) **and** the tiles pair up: a lead and four figures go 1 + 2 × 2 at 1280 and 1440 px. When the lead is short (nothing past due), or the tile count is odd, the lead becomes a band across the top and the tiles flow in one even row under it, so there's never an empty column or a lone full-width tile. Under 44 rem the lead always stacks. A number is never shrunk with an ellipsis.
- **Compact INR from ₹1 lakh**, with the exact value on hover and for screen readers: `moneyText(v)` → `₹18.4L` / `₹3.4Cr`. The exact `₹18,41,206.50` is in a tooltip and `sr-only` text, and the figure has a dotted underline on hover so you can see it is shortened. Below ₹1 lakh show whole rupees (`₹98,450`), and paise only where they matter (average bill in its tooltip). **Tables show whole rupees, not the compact form** (`compactFrom: Infinity`), because a column has room and you compare digit by digit.
- **Primary vs secondary emphasis**: `emphasis="lead"` is 44 px with a foreground label and room for a visual (a bucket bar, hour bars, a sparkline). `default` is 26 px with a muted label. `tone="warning" | "destructive"` colours an exception figure (past due, waiting for you) and puts a status dot before its label. `subTone` colours only the sub-line when that line is the warning ("oldest 19 Sept, 39 days"). Warning words set straight on the page use `text-warning-ink`: an orange-brown in light mode (AA, 5.5:1 on the page) and the soft amber in dark. `warning-soft-foreground` is only for text on `bg-warning-soft` (badges), because on white it reads as grey.
- **Every secondary figure carries context**: at least one of a mini visual (`MiniBar`: the figure's parts in the same hatching language, e.g. receipts by age, purchase orders by state, advances under/over 30 days; or a `Sparkline`), a comparison (`delta`), or a status in warning/destructive. A bare number and a caption is not a tile.
- **Tiles use their full height**: label and figure at the top, the context visual and the `action` link pinned to the bottom (`Kpi action={{ href, label }}`: "Bill receipts ›", "Open purchase orders ›", "Review ›"). Every tile in a row ends level. An action appears only when there is something to do.
- **The zero rule**: a figure of zero that needs no action is never drawn big. It collapses into one quiet line across the grid (`Kpi quietLine="Nothing to approve"`), or is left out and the grid reflows. A zero that *is* news (no sales by 2 pm) stays a figure, with its context.
- **Deltas** are words plus an arrow plus a status colour ("↑ +18% vs last Wed at this time"). With no basis there is no delta: never "New", never "∞%".
- A figure whose own load failed shows "—" with *Couldn't load* and *Retry*, while the others render.
- **Buckets are one bar** (`BucketBar`): ageing, days on the road. The bar shows the proportions, and a legend under it carries the amount of every bucket **that isn't zero**. Not-yet-due is hatched; the overdue buckets go from warning to destructive. When only one bucket is left (nothing past due), the bar is drawn alone and the figure's line says "Nothing past due" once: never rows of "—". It replaces rows of equal text tiles.
- **Context needs data.** Several context bars on the reference pages use breakdowns the API doesn't return yet. They are marked `PROPOSED` in the story data: `HqPurchasingDto` receipts by age, POs by state, and advances over 30 days; the home DTO's bills by size and pieces returned. Each is a sum over rows the API already has. They ship with the page migration, as an API change in the same PR; until then a tile falls back to a comparison or a coloured status.

## 4. Table rules

These behaviours are built into the shared `DataTable` (v2, UI-2): a page turns them on with props and the figure-column helpers (§9). Hand-built `<table>`s are migration debt.

- **Sticky first column** (the record's name, plus the select checkbox on a List): `sticky left-0 bg-background`, and on a selected row `in-data-[selected]:bg-accent`.
- **Numbers are right-aligned and tabular**, header included (`numeric`). Units go in the value ("38 pcs") or the header, never in a column of their own.
- **One value per cell, plus an optional sub-line.** The sub-line is 12 px muted ("2 POs · 1 late", "since 21 Oct"). Three stacked lines is a design bug: split the column or move the text to the row's detail.
- **Zeros are quiet, all-zero rows are folded.** A `0`/`₹0` in a row that has other figures is shown as a muted "—". A row with nothing at all leaves the table and goes into the section footnote as one sentence naming the rows. This replaces walls of `₹0.00`.
- **No dead columns.** A column that holds the same value on every row (`Completed`, `No recipe`, `Food cost —`, the one warehouse) is removed, and the value goes into the section description. A status column holds **exceptions only**: Sold out, Hidden, Refunded. Normal rows leave it blank.
- **Row actions** go in the row's `RowActions` menu: a 40 px button (UI-4d; it was 36 px drawn, which the page-structure probe counted as a small target) with a 44 px hit area and the label "Actions for {name}". Destructive actions go last, after a separator. The row's name is the link. Bare text actions like "Orders" and "Payables" become menu items.
- **No sideways scroll at 1280 × 800** with the sidebar (about 890 px of content), unless the columns truly overflow (a 12-size variant grid). Then only the table scrolls, and the first column stays pinned. Width budget at 1280: name 200–300 px, each figure column 110–150 px, actions 48 px.
- Pagination: "1–25 of 350" and Previous/Next as 44 px buttons. Bulk selection replaces the filter bar with an accent bar ("3 selected · Print tags · Mark sold out · Move · Clear"), so the bar stays in the same place.

## 5. Empty, loading, error and locked states

`PageEmpty` has four kinds. A page is never a wall of zeros.

| State | When | What it shows | Part |
|---|---|---|---|
| **First run** | Nothing exists yet (no POs anywhere, no products, no sale ever) | What will appear here, in one sentence; the **one** next step (plus at most one quiet alternative); optionally a hatched `preview` of the coming layout, or a setup checklist on an Overview. The header's primary action is not repeated (the page shows the empty state *instead of* a toolbar). | `PageEmpty kind="first-run"` |
| **Filtered empty** | Rows exist, but the filter, search or date hides them all | One line that names the filter ("No products match "silk" in Kids") and **Clear filters**, or "Back to today" for a date. No illustration. | `kind="filtered"` |
| **Plan locked** | The plan doesn't include it | What it does, in the person's words, which plan has it, and *See plans*. Never "Enterprise only" chips or a count of outlets per plan. | `kind="locked"` |
| **Restricted** | The role can't see a part (STAFF, money for an area manager) | Who can see it, with no action. The rest of the page still renders, and the hidden columns are removed, not shown as "—". | `kind="restricted"` |
| **Loading** | First load | `Skeleton` blocks that mirror the real layout: the same KpiGrid with `Kpi loading`, table rows of the same height and columns, `aria-busy`. Never a spinner page. | `Kpi loading`, `Skeleton` |
| **Error** | The load failed | `ErrorState` with a title, a sentence that says what is still safe ("The product is still on sale at the till"), and Retry. If only one figure or section failed, only that part errors (`Kpi value={null} onRetry`). | `ErrorState` |
| **Save failed** | A write failed | `FormFooter error` in words, with the changes kept. | `FormFooter` |

## 6. Tablet (1280 × 800, TB-X306X) and touch

- Touch targets are **at least 40 px**, 44 px wherever there's room: buttons `md` (44 px), `sm` with a 44 px hit area, segmented controls 40 px or more, table rows 56 px, action-list rows 56 px, settings rows 48 px, variant cells 56 px.
- At 1280 the sidebar takes about 256 px, leaving about 890 px of content. Layouts reflow by **container width** (`@container`), not by viewport: the KpiGrid stacks its lead, the Overview's "Needs you" column drops below under `xl`, and settings groups stack their description column under 46 rem.
- Nothing may need hover: exact figures are also in `sr-only` text and reachable by focus, and row actions are a tap.
- The `FormFooter` is sticky, so Save is reachable without scrolling to the end of a long form.

## 7. Copy guide

- **No internal ids, env-var names or plan jargon.** Not "9 on Enterprise" but "9 outlets". Not "PAY-MVR7NALO-8106F15B" but "#23 · Kavya S." Not "Receipts to bill" but "Received, not billed yet". Not "2026-09:gstr1" but "GSTR-1 for September". `GROQ_API_KEY` never reaches a staff screen.
- **Vertical-neutral words through the noun helpers.** Use `noun(kind, vertical)` and per-vertical message variants (`packages/i18n` README, I18N-1) and `getResourceLabel()` for permission resources. A clothing store says Products, pieces, sizes and colours, alterations. A restaurant says Menu, dishes, portions, kitchen. Restaurant-only settings (food cost, prep yield, ingredient tolerance bands, Table QR) are hidden for verticals that don't have them, not relabelled.
- **Sentences for status, not label + zero.** "Nobody has clocked in", not "On duty 0". "48 products are out of stock. No reorder levels are set, so nothing is reordered on its own", not "Nothing to restock". An empty state names the real cause.
- **Settings say what happens**, and the "What happens" summary at the top repeats the saved rules as plain sentences.
- Every word in a `packages/ui` component goes through `@ocopus/i18n` (en + hi/mr drafts). Story data is literal.


## 8. Parts (`@ocopus/ui`, source in `packages/ui/src/page/` and `data-table/`)

Import everything from `@ocopus/ui`. Every word the parts draw themselves goes through `@ocopus/i18n` (en + hi/mr drafts); everything a page passes in is already translated.

| Part | Props (the ones that matter) | States it handles | Replaces |
|---|---|---|---|
| `PageHeader` | `title`, `description?`, `back?: {href,label}`; snippets `leading`, `status`, `meta`, `actions` (secondary first, one primary), `tabs` | — (one `h1` per page) | `account/PageHeader` (deleted in UI-2); `hq/CoverageHeader`, `inventory/InventoryHeader`, `catalog/EditorHeader`, `campaigns/CampaignsHeader`, `loyalty/LoyaltyHeader` in UI-4 |
| `KpiGrid` | `label`, snippet `lead`, children = `Kpi`s, `stack?`, `plain?`, `cellMin?` (15 rem), `loading?`, `error?: {message, onRetry?, retrying?}` | loading (busy and announced), whole-summary error | `StatStrip` on summary pages, `analytics/OutletsStrip`, `reviews/ReviewSummaryStrip`, hand-made KPI rows |
| `Kpi` | `label`; money: `amount` + `currency` (compact from ₹1L, exact on hover, focus and for screen readers) or a preformatted `value` + `exact`; `emphasis: 'lead' \| 'default'`, `sub`, `subTone`, `delta` (from `deltaText`), `tone`, `action: {href, label}`, children = the context visual | `loading`; its own failure (`value={null}` + `onRetry`); `restricted` (counts-only roles: "Shown to owners"); `quietLine` (a zero that needs nothing) | — |
| `MiniBar`, `BucketBar` | `label`, `segments` / `buckets` (`{id, label, value, display, exact?, tone, hatched?}`), `total` (BucketBar) | zero parts dropped; one part left = the bar alone, no legend | ageing and days-on-the-road text tiles |
| `Section` | `title?`, `count?`, `description?`, `level?`, `id?`; snippets `actions`, `footnote`, children | `loading` (busy and announced); `error` (partial error: this section only, its footnote hidden) | per-domain page sections |
| `PageEmpty` | `kind: 'first-run' \| 'filtered' \| 'locked' \| 'restricted'`, `title`, `description?`, `action?` and `secondary?` (`{label, href? or onclick?, icon?}`) or snippet `actions`, `onClear` (filtered), snippet `preview` (first-run, hatched) | the four empty kinds | `billing/PlanLockedNotice`, `hq/HqPlanNotice`, `admin/list/ListEmpty`, the `*Notice` parts (UI-4) |
| `DataTable` (v2) | `model` (`createDataTable`), `label`, `status`, `stickyFirstColumn`, `density`, `selectionPlacement: 'floating' \| 'toolbar'`, `folded`, `rowHref`; snippets `empty`, `noResults`, `selectionBar`, `toolbarEnd`; server mode = `mode: 'server'` + `rowCount` + `onStateChange` | loading rows (same columns and height), error + Retry, first run (`empty`), filtered (one `PageEmpty` line + Clear filters) | hand-built `<table>`s, the `admin/list/*` toolbar, sort and empty parts, `hq/HqOutletList` |
| `moneyColumn`, `countColumn`, `textColumn`, `actionsColumn` | money: `amount(row)` + `currency(row)`; count: `count(row)`, `unit`; all: `sub(row)`, `tone(row)`, `def` (extra column fields); text: `primary`, `tag(row)`; actions: items with `href` or `onSelect`, `variant: 'destructive'`, `separatorBefore` | zeros quiet ("—", read as "none"), whole units, sort on the raw number, CSV the exact decimal | 3-line cells, bare text row actions |
| `Cell` | `value` / `sub` / `exact`, or `amount` + `currency`, or `count` + `unit`; `tone`, `tag`, `strong`, `showZero` | zero quiet | hand-rolled sub-lines in custom cells |
| `FilterBar` | snippets `search`, `filters`, `end`, `bulk`; `count`, `selected`, `onClearSelection` | becomes the bulk bar while `selected > 0` | `admin/list/ListToolbar` (UI-4: it is bound to the admin list state) |
| `FactList` | `label`, `facts: {id, label, value, exact?, sub?, tone?}[]` | `loading` (`skeleton` facts) | the facts grids on PO and Return detail |
| `ActionList` | `label`, `items: {id, icon, title, detail?, tone?, href?, action?}[]` | `loading`, `empty` sentence | the dashboard "Now" list, the GST action list |
| `SettingsGroup`, `SettingRow`, `FormFooter` | group: `title`, `description?`, snippet `footnote`; row: `label`, `description?`, snippet `control`, `layout`, `indent`, `disabled`, `error`; footer: `changes`, `saving`, `error`, `onSave`, `onDiscard` | unsaved count in words, save failed, disabled dependants | `settings/*` form layouts, the PO new sticky footer |
| `TableSkeleton`, `ListSkeleton`, `FormSkeleton` | table: `headers` or `columns: {label?, numeric?}[]`, `rows`, `density`, `label?`; list: `rows`, `plain`, `mark`; form: `rows`, `toggles` | — | `admin/TableSkeleton`, `hq/HqRowsSkeleton`, `settings/FormSkeleton` (all deleted in UI-2) |
| Format helpers | `moneyText(v, currency, {compactFrom?, minor?})`, `cellMoneyText(v, currency)`, `countText`, `isZero`, `allZero`, `deltaText(current, basis, {vs, higherIsBetter?})`, `foldRows(rows, isEmpty)`, `namesText(names, max = 3)`, `kpiGridLayout()` (the KpiGrid rules as a function) | — | per-domain `money()` / `count()` display helpers (formatting only; `formatMoney` stays the source of currency rules) |

**Money is always in the outlet's own currency.** Every money helper takes the ISO code (`business.currency`); there is no ₹ default. INR compacts in lakh and crore (₹21.1L, ₹3.4Cr), other currencies in K, M and B (AED 150K, $1.3M), with the currency's own minor digits in the exact form (JPY 0, KWD 3). Digits are always `en-IN`. Summaries compact from one lakh (`moneyText`), tables never do (`cellMoneyText`, `moneyColumn`). Never sum across currencies on the client (the `currency-and-time` skill).

**Accessibility, built in.** Each `Kpi` is its own `<dl>` pair. A compact figure is a focusable span with the exact amount in a tooltip and in `sr-only` text. Sections are labelled regions. Loading parts are `aria-busy` with a spoken "Loading …", and skeletons are `aria-hidden`. Every control is at least 40 px (sort headers 40 px, the row menu 40 px drawn with a 44 px hit area, Retry 40 px). Motion is `motion-safe:` only (the skeleton pulse, spinners). Colour is never the only signal: a tone comes with a dot, an arrow or words.

**Not shared yet** (left for the UI-4 PRs, which migrate each domain): `section/StateNotice` and `section/SectionView` stay in the app. `SectionView` binds client-core's `SectionState` and the app's offline status, which `packages/ui` may not import. `StateNotice` maps onto a different `PageEmpty` kind at each call site (first run, locked or restricted), so each page picks its kind as it moves.

## 9. How to build a page

Every archetype is a `PageHeader`, then its blocks, 40 px apart (`flex flex-col gap-10`; 24–32 px on List and Detail). Data comes from client-core queries, and each block renders its own loading, error and empty state.

### Overview

```svelte
<script lang="ts">
  import { ActionList, Kpi, KpiGrid, PageHeader, Section, countText, deltaText } from '@ocopus/ui';
  const cur = $derived(business.currency);
  const vs = $derived(deltaText(today.netSales, lastWeek.netSales, { vs: m.home_vs_last_week() }));
</script>

<div class="flex flex-col gap-10">
  <PageHeader title={business.name}>
    {#snippet actions()}<Button href="{tenant}/pos">{m.home_new_sale()}</Button>{/snippet}
  </PageHeader>
  <div class="grid gap-10 xl:grid-cols-[minmax(0,1fr)_19rem]">
    <KpiGrid label={m.home_today()} stack loading={home.isPending}>
      {#snippet lead()}
        <Kpi emphasis="lead" label={m.home_net_sales()} amount={today.netSales} currency={cur}
             delta={vs} loading={home.isPending} />
      {/snippet}
      <Kpi label={m.home_bills()} value={countText(today.bills)} loading={home.isPending} />
      <!-- 3–5 tiles; each carries a MiniBar, a delta or a status -->
    </KpiGrid>
    <Section title={m.home_needs_you()}>
      <ActionList label={m.home_needs_you()} items={needs} loading={home.isPending}
                  empty={m.home_nothing_needs_you()} />
    </Section>
  </div>
</div>
```

### Report

```svelte
<script lang="ts">
  import {
    DataTable, KpiGrid, PageHeader, Section, actionsColumn, allZero, createDataTable,
    foldRows, moneyColumn, namesText, textColumn,
  } from '@ocopus/ui';
  const split = $derived(foldRows(outlets, (o) => allZero([o.balance, o.openPoValue])));
  const model = createDataTable<Outlet>({
    get data() { return split.rows; },
    getRowId: (o) => o.businessId,
    features: { sorting: true },
    columns: [
      textColumn({ id: 'name', header: m.hq_outlet(), value: (o) => o.name, sub: (o) => o.city, primary: true }),
      moneyColumn({ id: 'owed', header: m.hq_owed(), amount: (o) => o.balance, currency: (o) => o.currency }),
      moneyColumn({ id: 'overdue', header: m.hq_past_due(), amount: (o) => o.overdue, currency: (o) => o.currency,
                    tone: (o) => (Number(o.overdue) > 0 ? 'warning' : 'default') }),
      actionsColumn({ label: (o) => o.name,
                      actions: (o) => [{ label: m.hq_open_pos(), href: `/restaurant/${o.slug}/purchasing` }] }),
    ],
  });
</script>

<div class="flex flex-col gap-10">
  <PageHeader title={m.hq_purchasing()} description={m.hq_purchasing_lead()}>
    {#snippet meta()}{m.hq_outlets_updated({ count, time })}{/snippet}
  </PageHeader>
  <KpiGrid label={m.hq_purchasing_summary()} loading={q.isPending} error={summaryError}>…</KpiGrid>
  <Section title={m.hq_by_outlet()} count={split.rows.length}>
    <DataTable {model} label={m.hq_by_outlet()} stickyFirstColumn {status}
      folded={split.folded.length
        ? m.hq_nothing_open({ count: split.folded.length, names: namesText(split.folded.map((o) => o.name)) })
        : null} />
  </Section>
</div>
```

### List

```svelte
<div class="flex flex-col gap-6">
  <PageHeader title={m.catalog_products()}>
    {#snippet actions()}
      <Button variant="outline">{m.catalog_import()}</Button><Button>{m.catalog_add()}</Button>
    {/snippet}
  </PageHeader>
  <DataTable {model} label={m.catalog_products()} stickyFirstColumn selectionPlacement="toolbar"
             {status} rowHref={(p) => `${tenant}/menu/items/${p.id}`}>
    {#snippet empty()}
      <PageEmpty kind="first-run" title={m.catalog_empty_title()} description={m.catalog_empty_body()}
                 action={{ label: m.catalog_add(), href: `${tenant}/menu/items/new`, icon: 'plus' }} />
    {/snippet}
    {#snippet selectionBar({ ids })}
      <Button variant="ghost" size="sm" onclick={() => printTags(ids)}>{m.catalog_print_tags()}</Button>
    {/snippet}
  </DataTable>
</div>
```

Server lists: `createDataTable({ mode: 'server', rowCount: page.total, onStateChange: (next) => goto('?' + tableStateToSearchParams(next)) })`, and read the URL back with `searchParamsToTableState`.

### Detail

```svelte
<div class="flex flex-col gap-8">
  <PageHeader title={item.name} back={{ href: `${tenant}/menu/items`, label: m.catalog_products() }}>
    {#snippet status()}{#if item.hidden}<Badge>{m.catalog_hidden()}</Badge>{/if}{/snippet}
    {#snippet actions()}<Button href="{tenant}/menu/items/{item.id}/edit">{m.common_edit()}</Button>{/snippet}
  </PageHeader>
  <FactList label={m.catalog_facts()} {facts} loading={q.isPending} />
  <Section title={m.catalog_sizes_colours()}>
    {#if canSeeStock}
      <DataTable {model} label={m.catalog_sizes_colours()} stickyFirstColumn />
    {:else}
      <PageEmpty kind="restricted" title={m.catalog_stock_restricted()} />
    {/if}
  </Section>
</div>
```

### Settings form

```svelte
<div class="flex flex-col gap-10">
  <PageHeader title={m.settings_inventory()} description={m.settings_inventory_lead()} />
  {#if q.isPending}
    <FormSkeleton rows={4} toggles />
  {:else if locked}
    <PageEmpty kind="locked" title={m.settings_inventory_locked()}
               action={{ label: m.billing_see_plans(), href: `${tenant}/settings/billing` }} />
  {:else}
    <SettingsGroup title={m.settings_stock_on_sale()} description={m.settings_stock_on_sale_lead()}>
      <SettingRow label={m.settings_take_stock()} description={m.settings_take_stock_lead()}>
        {#snippet control()}<Switch bind:checked={form.deduct} />{/snippet}
      </SettingRow>
      <SettingRow indent disabled={!form.deduct} label={m.settings_low_at()} error={errors.low}>
        {#snippet control()}<Input inputmode="numeric" bind:value={form.low} class="w-20 text-right" />{/snippet}
      </SettingRow>
    </SettingsGroup>
    <FormFooter changes={form.changes} saving={save.isPending} error={saveError}
                onSave={submit} onDiscard={reset} />
  {/if}
</div>
```

Before a page ships: one `h1`; at most one primary action; 4–6 figures with one lead; no money without its currency; tables on `DataTable` with the figure columns; all-zero rows folded; every block has its loading, error and empty state; no sideways scroll at 1280 × 800; nothing under 40 px.

## 10. Guardrails

UI-3 adds three checks so pages can't drift away from the shared parts again. Two of them are ratchets: the debt that exists today is written down in a baseline file, a new violation fails, and the baseline may only shrink. When a UI-4 PR fixes something, the check prints **"baseline can shrink"**. Regenerate the baseline and commit the smaller file. Regenerating refuses to add or raise an entry, so the only way past a failure is to fix the code. Two PRs that both shrink the same baseline don't block each other: whoever merges second regenerates it after rebasing.

### Structure guard (`lint:guards`)

`apps/web/scripts/check-ui-structure.mjs` runs in `pnpm --filter web lint:guards`, which runs first in `lint`, right after `ocopus-guards`. Baseline: `apps/web/ui-structure-baseline.json`. The script header documents each heuristic.

| Rule | Fails on | Use instead | Baseline at UI-3 |
|---|---|---|---|
| <a id="raw-tables"></a>Raw tables | a `<table>` in `src/routes/**` or `src/lib/**` | `DataTable` with `moneyColumn` / `countColumn` / `textColumn` (§4, §8) | 29 tables in 25 files |
| <a id="page-headers"></a>Page headers | an `<h1>` in a staff, HQ or admin `+page.svelte` (not `(store)`, `(public)`, `(auth)` or the till) | `PageHeader` (§9) | 66 in 57 pages |
| <a id="private-copies"></a>Private copies | (1) a file on the list gains an importer; (2) a **new** `src/lib` component shaped like a shared part: `*PageHeader*`, a `*Header` that renders an `h1`, `*Skeleton*` (unless it only composes `TableSkeleton` / `ListSkeleton` / `FormSkeleton`), `*Empty*` or a plan/locked/state `*Notice`, `*Kpi*` or `*Strip`, `*Toolbar` | `PageHeader`, the shared skeletons, `PageEmpty`, `KpiGrid` + `Kpi`, `FilterBar` (§8) | 65 files, 343 importers (the UI-2 list; `section/SectionView` is exempt because it binds client-core `SectionState`) |
| <a id="kpi-count"></a>KPI count | a `KpiGrid` with more than 6 `Kpi` children | one lead and at most 5 more (§3) | none: always fails |

Fix it: use the part in the "Use instead" column, then `pnpm --filter web lint:ui-structure --update` and commit the smaller baseline. Never raise an entry by hand: the check compares the file with its copy on `origin/dev` (`UI_STRUCTURE_BASE_REF`) and fails with "baseline grew".

### Page structure (golden web)

`apps/web/tests/golden/page-structure.spec.ts` runs with the golden web suite (`tools/golden/run-golden.sh web`, pos_test only). It seeds its own Trendz demo copy (`RETAIL_DEMO_NS=ps`) if it's missing. It opens 17 pages: the five reference pages (HQ Purchasing, Store dashboard, Products, Product detail, Settings › Inventory) and 12 high-traffic ones from the UI-0 audit. It opens each at 1280 × 800 and 1440 × 900 and fails on:

- numeric or currency text cut by an ellipsis, a clip or a line clamp;
- the page, or any table's scroller, scrolling sideways;
- more targets under 40 px in the main area at 1280 × 800 than the page's count in `page-structure.baseline.json`.

The first two are meant to be zero. A page that fails them today is listed under `known` in the baseline, with the count its UI-4 PR has to take to zero. After a fix, run it with `PAGE_STRUCTURE_UPDATE=1` to lower the counts. A page added to the list gets its first entry that way too.

### Visual baselines (Storybook)

`packages/ui/test/visual/reference.visual.ts` screenshots every story of the five reference pages, *Page/KpiGrid and Kpi* and *Page/DataTable v2*, at 1280 × 800, full page. It shoots each in light and dark (a story pinned to dark is shot once), and compares the shots with the PNGs in `test/visual/__screenshots__/`. The tolerance is 100 pixels per shot (colour threshold 0.2). Repeat runs on one machine differ by 0 pixels, and a 0.01 em letter-spacing change in one page title is about 620 pixels, so it fails. The shots come from the **fast** static Storybook: `svelte-docgen` is off (it was 97 % of the 43-minute full build), and `--test` skips the docs pages. Everything else is the same build.

```bash
pnpm --filter @ocopus/ui build-storybook:fast   # ~1 min cold, ~30 s warm → storybook-static-fast/
pnpm --filter @ocopus/ui test:visual            # compare (serves the build on :6341)
pnpm --filter @ocopus/ui test:visual:update     # rewrite the PNGs after an intended change
```

Update the baselines only for an intended visual change. Rebuild the fast Storybook first, then look at the PNG diff in the PR before committing it. The baselines are per platform (`-win32` in the name), because font rasterising differs between systems; a Linux runner records its own set once with `test:visual:update`.
