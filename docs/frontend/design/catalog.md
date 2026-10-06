# Design brief: the tenant shell and the catalog (`/[business]/[slug]/…`)

- **Scope:** the first in-business domain. The tenant shell (rail, switcher, bottom nav, More sheet, the owner's palette), the business home, and the catalog: items (list, editor, bulk), categories, modifier groups and the POS layout. Services, appointments, quick-group editing, import and publish are out of this pass (see §7).
- **Behaviour** comes from PRD 00 (§3–§6, §13) and PRD 08 (launch FRs). This brief decides how it looks, moves and reads. Where they disagree, the PRD wins.
- **Inherits everything** from [auth-onboarding.md](auth-onboarding.md) and [account-area.md](account-area.md): type, space, the Ledger palette, §5a minimal cards, §5b non-generic checklist, copy voice, validation timing, motion. Only what is new or different is here.
- **Screens:** `docs/frontend/design/screens/catalog/` (375 / 768 / 1280 px, light and dark), produced by `apps/web/tests/screens/catalog.shots.ts` against the real local API.
- **API:** the catalog batch (PR #50): typed responses, `q` / `categoryId` / `isAvailable` paging, bulk price and availability, the item ↔ modifier-group link, stable option ids, and the `menu` feature gate.

## 1. What we looked at, and what we took

Researched on Refero on 2026-10-06 (screens opened and studied, not just listed).

| Source | Took | Left |
|---|---|---|
| Shopify products ([page](https://refero.design/pages/abcfab7d-613f-4a4f-9411-f2d714747094)), bulk actions ([page](https://refero.design/pages/12ccbc4c-a6fc-4277-b791-6dad832efb69)) | A dense table with a checkbox column, status in its own column, search and filters on one row above it, and bulk actions that appear only once rows are selected | Status tabs (All / Active / Draft); our filters are server filters in the URL. Thumbnails on every row |
| Shopify add product ([page](https://refero.design/pages/5d4ec8b2-089b-4520-ae1b-44644b3db120)) | A full-page editor (not a modal) with a back link to the list, and a sticky save bar with "Unsaved changes" | The right column of stacked cards; we use label/field columns with hairlines (§5a) |
| Lemon Squeezy products ([page](https://refero.design/pages/8351d8f9-2d74-4996-8976-e0902aecbb54)) | A side sheet for a small record (categories and modifier groups) so the list stays in view behind it | The sheet for the item editor: an item has too many sections for a sheet |
| Square item library and categories ([page](https://refero.design/pages/5c9d9ef2-e667-4871-9f3f-c24c8a8084df)) | The catalog's own sections: Items, Categories, Modifiers side by side as one area | Square's left sub-nav; we use link tabs under the page title |
| Fourthwall archive ([flow](https://refero.design/flows/7291)), Marathon bulk edit ([flow](https://refero.design/flows/4863)) | A selection bar that appears with the count and the bulk actions, and the list updating from the response | The bottom-of-screen full-width panel; ours floats inside the content column, above the bottom nav |
| The Leap product order ([flow](https://refero.design/flows/4560)), Superlist ([page](https://refero.design/pages/a911f457-0798-456c-9aa7-343e350ff5aa)) | Drag handles at the start of the row, and an explicit "Save order" after reordering instead of a request per move | The live preview |
| Understory booking limits ([page](https://refero.design/pages/14a05124-2131-4ee1-baa2-d7025ea5083e)) | Min and max side by side, with the rule restated in a sentence under them | The full-width Save inside a tiny modal |

## 2. Principles (in addition to the earlier briefs)

1. **The till's view of the menu.** The order of categories is the order of the POS tabs, and the page says so where it matters. Copy talks about the POS, the bill and the online menu, never "products".
2. **Rows, not tiles.** Items are a dense table with hairlines; categories, modifier groups and POS tabs are plain divided rows. The only filled panel inside a business is the setup-progress panel on the home page.
3. **Money is typed, never computed.** Prices are decimal strings end to end (`MoneyInput`, `formatMoney`, `en-IN`). Bulk price is bigint arithmetic in minor units, rounded half-up to the paisa and floored at zero, and the dialog shows old → new before anything is sent.
4. **One schema for create and edit** (`@ocopus/validation`), and the edit is a diff: untouched fields are absent, a cleared field is `null`. A field the server didn't keep is an error, never a success toast.
5. **Show what the role can do, nothing more.** Write controls come from the capability map on the server. A reader gets the same pages with one quiet line under the title saying what they can and can't do.

## 3. The tenant shell

- **Same planes as the account area.** `ShellPlanes` is now shared by AccountShell and TenantShell: a tinted canvas, the rail as one rounded plane and the page as another, with the scrollbar gutter and the `min-w-0` column from #49. The tenant content column is wider (`max-w-6xl`) than the account one, because tables need it; every catalog tab shares it, so the h1 sits at the same left edge on each tab (an e2e asserts this at 375, 768 and 1280).
- **Rail:** the wordmark with the owner's plan badge beside it, then the business switcher (a tinted row with the business initial and the caller's role), then the capability-filtered nav, then the plan card (only when the plan needs attention) and the user menu at the foot. The switcher moved from the foot to the top: it is the context for everything below it.
- **Palette:** the business's palette paints the first response (`<html data-palette>` from the server) and follows client navigation; outside a business it falls back to Ledger.
- **Below `md`:** a top bar with the business initial and name, the plan badge and the user menu; the bottom nav (three slots from the role's preference list, then More); More opens identity, the switcher and the full nav.

## 4. Screen decisions

### Business home
- The business name as the title, today's date in the business zone under it.
- **Setup panel** (the one accent panel) while setup is unfinished, for roles that can read onboarding: "1 of 5" at 40 px, the steps still to do in a sentence, a hatched progress bar and "Continue setup".
- **Menu:** one line ("11 items in 4 categories") and "Open menu".
- **Today:** a hairline row of Sales, Orders and Average bill, each with a hatched placeholder and "No orders yet". The copy says why there are no zeros. No sample charts.

### Items
- Toolbar: search (server-side, debounced, in the URL), category filter, availability filter, and the primary "Add item" at the right.
- Table: select, item (veg / non-veg mark, name as the row's link, a Combo badge, the description muted under it), category, price (right-aligned, tabular), and availability. Photo thumbnails show only when some item on the page has a photo; a column of letter tiles was noise.
- Availability: a switch for roles that may change it; otherwise "Available" as plain text and "Sold out" as a warning badge, so the eye goes to the exception.
- Selection persists across pages by item id; the selection bar offers Mark available, Mark sold out and Change prices… (old → new preview, only changed rows sent).
- Paging: "1–50 of 66" and previous/next.

### Item editor
- One page for new, edit and duplicate (`?from=`). Sections as label/field columns: Basics, Food type (veg / non-veg / not marked, with the FSSAI symbol), Photo, Options (sizes, add-ons, spice levels with a default for pick-one lists; "can be left out" chips), Modifier groups (linked, ordered by drag or keyboard), Combo, Tax (HSN/SAC, an optional GST rate and the rate in effect, never a CGST/SGST split), Kitchen and stock (prep time, barcode with a duplicate check), Availability, and Delete.
- The sticky bar says "Unsaved changes" / "All changes saved"; leaving with unsaved changes asks first.
- Readers see the same page with every field disabled and no save bar.

### Categories, modifier groups, POS layout
- **Categories:** numbered rows in POS order; drag or keyboard (Space to pick up, arrows, Space to drop, Alt+arrows to nudge), then "Save order". A side sheet edits name, description, "Show on the POS and menu" and "Send to the kitchen". Deleting a category that still has items explains the next step instead of showing the raw 400.
- **Modifier groups:** rows with the options in a line ("Mint, Tamarind +₹10") and the rule ("Pick 1–2"). The sheet states the rule in words under the min/max fields and refuses impossible rules before sending.
- **POS layout:** "On the POS" (ordered) and "Not on the POS", with tabs for deleted categories flagged and dropped on save. With no saved layout the page says what the POS does by default.

## 5. States

Every section renders one state (`SectionView`): a skeleton mirroring the rows, an error with Retry (never an empty list), forbidden, feature off ("Menu is turned off" with Open Settings for owners), an empty state that teaches with one action, or the data. A filtered list with no matches offers to clear the filters rather than teaching from scratch.

## 6. New primitives (packages/ui)

- **MoneyInput:** decimal-safe, currency-aware (symbol prefix, minor digits from `Intl`), never parses to a float.
- **Table:** dense rows, numeric cells, roving row focus (arrows, Home/End, Enter opens the row link).
- **createTable:** TanStack table-core (v8) under Svelte runes, the state layer for tables; the full **DataTable** builds on it.
- **ReorderList:** drag by handle and full keyboard reordering with live announcements.
- **EmptyState `align="start"`**, and icons: drag, edit, barcode, filter, tag, percent, arrow up/down, layers, leaf.

## 7. Open items

- **Category item counts:** the categories list doesn't return a count, so rows can't show one and "delete is disabled with N items" can only be explained after the server refuses.
- **Quick groups, import, publish:** the API has them; their screens are not in this pass. The POS layout shows quick groups but doesn't edit them.
- **Items order:** `GET items` orders by item `sortOrder` across categories; a category-then-item order would read better on the list.
- **GST rate in effect** reads the business tax settings; when GST isn't set up the editor says so rather than showing 0 %.
