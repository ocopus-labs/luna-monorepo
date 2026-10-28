# Page archetypes (UI-1)

Every staff, HQ and admin page is one of five archetypes: **Overview**, **Report**, **List**, **Detail** and **Settings form**. Each is built only from the shared parts in `packages/ui/src/page/`, so a new page looks right because of how it's built. Guest pages and the POS till/KDS have their own visual direction and are out of scope, except where they reuse the table, empty and figure parts.

Status: **draft for approval** (UI-1, plan `tmp-inv/ui-system-plan.md`). The reference pages are Storybook stories under `packages/ui/src/reference/` (*Reference/…*). UI-2 hardens the parts and UI-4..n move pages onto them. Before/after shots: `tmp-inv/ui1/index.md`.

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
| Table rows | 56 px (`h-14`), so 40 px targets fit at 1280 × 800. A pointer-only dense mode (40 px) is UI-2's `density="compact"`. |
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

The reference pages use the `Table` primitives plus `Cell`. UI-2 builds these behaviours into `DataTable` v2 so that pages just turn them on.

- **Sticky first column** (the record's name, plus the select checkbox on a List): `sticky left-0 bg-background`, and on a selected row `in-data-[selected]:bg-accent`.
- **Numbers are right-aligned and tabular**, header included (`numeric`). Units go in the value ("38 pcs") or the header, never in a column of their own.
- **One value per cell, plus an optional sub-line.** The sub-line is 12 px muted ("2 POs · 1 late", "since 21 Oct"). Three stacked lines is a design bug: split the column or move the text to the row's detail.
- **Zeros are quiet, all-zero rows are folded.** A `0`/`₹0` in a row that has other figures is shown as a muted "—". A row with nothing at all leaves the table and goes into the section footnote as one sentence naming the rows. This replaces walls of `₹0.00`.
- **No dead columns.** A column that holds the same value on every row (`Completed`, `No recipe`, `Food cost —`, the one warehouse) is removed, and the value goes into the section description. A status column holds **exceptions only**: Sold out, Hidden, Refunded. Normal rows leave it blank.
- **Row actions** go in the row's `RowActions` menu: a 36 px button with a 44 px hit area and the label "Actions for {name}". Destructive actions go last, after a separator. The row's name is the link. Bare text actions like "Orders" and "Payables" become menu items.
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

## 8. Parts (UI-1 drafts, `packages/ui/src/page/`)

| Part | Replaces (from UI-0) |
|---|---|
| `PageHeader` | `account/PageHeader`, `hq/CoverageHeader`, `inventory/InventoryHeader`, `catalog/EditorHeader`, … |
| `KpiGrid`, `Kpi`, `MiniBar` | `StatStrip` on summary pages, `analytics/OutletsStrip`, `reviews/ReviewSummaryStrip`, hand-made KPI rows in `hq/*View` and books |
| `Section` | `account/SettingsSection`, `onboarding/FormSection`, per-domain sections |
| `Cell` | 3-line cells, hand-rolled sub-lines |
| `BucketBar` | ageing / days-on-the-road text tiles |
| `PageEmpty` | `billing/PlanLockedNotice`, `hq/HqPlanNotice`, `hq/NotCoveredList`, `admin/list/ListEmpty`, `*Notice` |
| `FilterBar` | `admin/list/ListToolbar` (search, filters, count) |
| `FactList` | the facts grids on PO and Return detail |
| `ActionList` | the dashboard "Now" list, the GST action list. The sentence takes the full width and the verb goes on its own line under it, so a 19 rem column never squeezes the text |
| `SettingsGroup`, `SettingRow`, `FormFooter` | `settings/*` form layouts, the PO new sticky footer |
| `moneyText`, `countText`, `allZero` | per-domain `money()` / `count()` display helpers (formatting only; the app's `formatMoney` stays the source of currency rules) |

UI-2 keeps their APIs where possible. It adds `DataTable` v2 presets (sticky first column, folded zero rows, exceptions-only status column, bulk bar in the filter row) and tests, and promotes `section/StateNotice` and `SectionView` into `packages/ui`.
