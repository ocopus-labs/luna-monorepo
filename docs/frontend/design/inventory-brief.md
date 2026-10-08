# Inventory: design brief

- **Status:** proposal, 2026-10-08. This is the build spec for the PRD 09 web UI and the API work it needs on `feat/inventory-api`.
  - Behaviour comes from [PRD 09](../prd/09-inventory-purchasing.md) (`INV-FR-*`) and, for recipes, [PRD 08](../prd/08-catalog.md) `CAT-FR-20`. Where they disagree with this brief, the PRD wins unless a decision in §10 says otherwise.
  - **This brief deliberately widens PRD 09's scope** (D1): PRD 09 §3 puts "recipe deduction changes (combo expansion, modifier deductions, refund restock; CAT-29)" and "recipe editing itself" out of scope. The user asked for inventory that is *tightly coupled with menu items* and that *tolerates measurement variance*, so recipes per item/variant/option, unit conversion, transactional deduction and reversal, auto-86, stock counts, tolerance bands and the variance report are in. Places that need a PRD or API change are marked **[PRD]** or **[API]** and listed in §7 and §10.
- **Builds on:** [00-foundations.md](../prd/00-foundations.md) §4 (capability map), §6.1 (`Section` states), §7 (codes), §8 (money paths), §12 (money, time), §13 (design system); [catalog.md](catalog.md) (the item editor and list are built); [finance-brief.md](https://github.com/ocopus-labs/backend/blob/feat/finance-api/docs/frontend/design/finance-brief.md) (on `feat/finance-api`: `FigureStrip`, `PeriodStepper`, `LedgerTable`, `BarList`, `parseFinanceRange`, the refund dialog rules); [orders-kds.md](orders-kds.md) (line statuses, cancel/void, recall).
- **Evidence:**
  - An audit of `apps/api/src/modules/{inventory,purchase-order,menu,order,customer-order,mcp}`, the Prisma models, `packages/domain/src/{statuses,roles,nav,feature-registry}.ts` and `apps/web` on `dev` @ `4d40ced`. Findings with `file:line` are in §7.
  - What already exists in `apps/web`: **nothing for inventory** (no `/inventory` route); the catalog item editor (`apps/web/src/lib/catalog/ItemEditor.svelte`, sections Basics → Combo) has no recipe section; `packages/client-core/src/catalog/model.ts:60,195` already reads `foodCost`.
  - Refero screens and published operator guidance in §1.
- **Rules that don't bend:**
  - per-business accent (`primary`) and semantic tokens only; stock states use `success` / `warning` / `destructive` / `muted` **with the word beside the colour** (In stock, Low, Out, Count needed);
  - Solar icons via `<Icon>`, never Lucide;
  - cards only for discrete objects. Lists are tables with hairlines; summaries are inline figure strips (reuse Finance's `FigureStrip`); detail is a 480 px right sheet with divided sections. The only boxed things are dialogs, sheets, the count-entry rows on a tablet and POS tiles;
  - every stock figure, food cost, variance and ₹ value is a **server** figure; no `reduce` over quantities or money in `apps/web`;
  - quantities through one `formatQuantity(base, displayUnit)` in client-core (`4.5 kg`, `750 g`, `24 pc`, `2 cases + 3 pc`), money through `formatMoney`; tabular numerals; right-aligned; negatives as `−120 g` (true minus), never red alone;
  - every "today", count date and report period is a business-timezone date key (`Restaurant.timezone`, default Asia/Kolkata);
  - charts with evilcharts-sv (the Svelte port), wrapped in `packages/ui`; **no pies or donuts**;
  - **Svelte Query:** never write `const loading = $derived(itemsQ.isPending || statsQ.isPending)`. `||` short-circuits: while `itemsQ` is pending, `statsQ.isPending` is never read, so the derived never subscribes to it and won't re-run when only stats changes. Read each query in its own `Section` (preferred; it is the settled-load rule anyway), or read both into locals first (`const a = itemsQ.isPending; const b = statsQ.isPending; return a || b;`);
  - light and dark on every screen; WCAG 2.2 AA; targets ≥ 44 px (≥ 48 px on the count-entry and receive screens, which run on a tablet in the store room).

Inventory should feel like a kitchen ledger: the number on the shelf, what the menu says should have left it, and the difference, in grams and in rupees. It is one system with the catalog, not a second app beside it.

---

## 1. Research

Refero screens opened and studied, 2026-10-08, plus operator guidance on actual-vs-theoretical (AvT) variance.

| Source | Took | Left |
|---|---|---|
| Square item library (`63ff98b3-2ffe-4d6d-9c3b-de69e601df21`) | Filters as a row of dropdowns (category · stock · active) with search beside them; stock as its own column; a separate **Units** library in the item sidebar (our per-item units, §6.2) | Multi-location column (one outlet per business) |
| Shopify purchase order (`e58fca53-2026-44fe-9ade-b39419a30472`, flow 5403) | "Received 0 of 1" progress per line and for the whole PO; **Receive inventory** as the one primary action once ordered; Save as draft vs Mark as ordered (confirm: can't go back to draft); supplier created inline from the picker | Destination/carrier/tracking (no transfers, no shipping) |
| Shopify products (`dc0a9649-d270-4617-b686-6ebc5db4bf50`) | Status tabs above the table (All · Low · Out); bulk select only for non-money actions (Add to PO, Count these) | Tagging |
| Mangomint products (`329c26c8-3a76-4f47-b6f9-5b06a0be92d1`) | Salon retail: the list stays visible with the create form in a right panel; "Track inventory" as an explicit switch per product (our `kind` + "tracks stock") | The saturated header |
| Kitchen Stories recipe editor (`2f21fa88-ac7f-44f2-9050-ae0e0145d854`) | One inline row to add an ingredient: **amount · unit · ingredient**, list below with reorder/delete; this is the recipe row in the catalog | Steps/photos (we don't store method) |
| Programa PO (`1fa45cea-…`, `41109fee-…`) | The PO as a document with a status side panel; Send = a confirm with the supplier's contact | PDF preview (Later) |
| MarketMan, Meez, Restaurant365, Vellin, Chefs Resources (AvT articles) | A healthy AvT gap is **under ~2–3 % of sales**; ≥ 5 % needs action the same week; QSR 1.5–3 %, full-service 3–5 %. A *negative* variance (more on the shelf than recipes allow) usually means bad data (recipe or receiving), not good news. Investigate in the order **recipe mapping → receiving → portioning**. Run AvT weekly by category | Per-supplier price-variance dashboards (Later) |

Petpooja-style Indian POS conventions confirmed the pieces Indian kitchens expect: raw material vs semi-finished (our `prep`) items, recipe per item and per variant (Half/Full), purchase in one unit and consumption in another (bag 25 kg vs grams), and a day-end/closing stock entry that produces a variance in quantity and value.

### 1.1 What we draw from it
1. **The recipe lives on the dish.** Price, recipe, food cost and margin are one screen (the catalog item editor). The ingredient sheet only says where it's used.
2. **Three numbers per ingredient.** On hand · par · days left (from 14-day theoretical usage). Status in words.
3. **Theoretical first, then actual.** Sales × recipes is the expected shelf; counts tell the truth; the difference is shown in grams and ₹ and judged against a tolerance band, not against zero.
4. **Within tolerance is quiet.** Small, expected drift (portioning, trim, evaporation, scale precision) posts itself with a log line. Only out-of-band lines ask for a reason and a manager.
5. **Receive what arrived, not what was ordered.** Weighed quantities are entered as weighed; ±2 % closes the line; beyond that is a decision with a reason.
6. **Stock is advisory to staff, authoritative to customers.** POS warns on a sold-out dish and lets staff sell it (the shelf may be right and the count wrong); QR and online never offer it.

### 1.2 What we're avoiding
- A separate "Recipes" app section that drifts from the catalog; ingredient pickers capped at 100.
- Dashboards of gauges and donut "stock health" charts; traffic-light colour without words.
- "Stock: 4.5" with no unit; floats; red negatives with no explanation.
- Blocking a sale because a number typed last week says zero.

---

## 2. Scope

### 2.1 Information architecture
The existing **Menu & stock** group (`packages/domain/src/nav.ts:58`) keeps one **Inventory** entry (`nav.ts:185-192`). Inventory gets route tabs; each is shown only when the caller's capability allows its route.

| Tab | Route | Sub-routes / sheets | Depends on (capability route) | Phase |
|---|---|---|---|---|
| Stock | `/inventory` | `?status&category&kind&q&page`, sheet `?item=:id`, new item `?new=1` | `GET …/inventory` | A |
| Counts | `/inventory/counts` | `/inventory/counts/:id` (enter → review → post) | `GET …/inventory/counts` | B |
| Wastage | `/inventory/wastage` | `?from&to&reason`, add dialog | `GET …/inventory/movements?kind=waste` | B |
| Variance | `/inventory/variance` | `?from&to&category` (default: last posted count → today) | `GET …/inventory/variance` | B |
| Purchase orders | `/inventory/purchase-orders` | `/new`, `/:id` (detail + receive) | `GET …/purchase-orders` | C |
| Suppliers | `/inventory/suppliers` | sheet `?supplier=:id` | `GET …/suppliers` (BE-21) | C |
| Prep | `/inventory/prep` | production dialog per prep item | `POST …/inventory/:id/produce` | C |

- **Recipes are edited on the Catalog item page** (`/menu/items/:itemId`, `/menu/items/new`) in a new **Recipe** section, and option recipes in the **Options** section (per size/add-on) and the modifier-group editor (per library option). The ingredient sheet on `/inventory?item=` shows **Used in** (read-only, links back). Reason: the recipe is a property of the thing sold; the person pricing a dish needs its cost beside its price; one editor means one validation path; and the existing `ingredients[]` already lives on the catalog item (`apps/api/src/modules/menu/interfaces/menu.interface.ts:59`). (**D6**)
- **Catalog list** (`/menu/items`) gains a **Food cost** column (₹ and % of price) and a **No recipe** filter, so recipe coverage is visible where the menu is managed.
- **Settings → Inventory** (a section in the existing settings area, MGR+): stock-based availability per channel, low-portion threshold, tolerance defaults by category, receiving tolerance, approval threshold.
- `packages/domain/src/feature-registry.ts:137` (`inventory.routes`) gains the new paths; `/inventory/stock` 308s to `/inventory` (the old app's path).

### 2.2 In
- **A:** base units and per-item units, ingredient kinds (raw · prep · retail · supply), yield %, recipes per catalog item / size / add-on / library option, combo expansion (exists), sub-recipes as `prep` ingredients, live food cost and margin, **transactional consumption at commit with exact reversal**, auto-86 and low-portion warnings on POS/QR/online, weighted-average cost, the stock list and item sheet, quick add / waste / adjust with role rules, CAT-07/08 security fixes.
- **B:** stock counts (full, cycle, spot; blind for STAFF), the tolerance model, posting with reasons and approval, the variance report (theoretical vs actual, qty and ₹), wastage log, refund restock for stock items, Settings → Inventory.
- **C:** suppliers (BE-21), purchase orders with receiving tolerance and receipts, auto-reorder fixes, prep production batches with yield variance, scan-receive, export.

### 2.3 Out, and why
| Out | Why |
|---|---|
| Transfers between outlets | No destination model (PRD 09 §3). |
| Batch/lot and FIFO costing, per-lot expiry | Weighted average (D10) is enough for launch; `trackExpiry` stays a single date. |
| Mass ↔ volume by density ("1 L oil = 920 g") | Per-item custom units cover it explicitly (D8). |
| "No onion" (removals) crediting stock | Removals are free-text strings (`menu.interface.ts:19`); crediting needs option-level recipes for removals. Later (D7). |
| Packaging consumed per order type (takeaway box) | Needs an order-type recipe. Later. |
| Supplier invoices, payables, price-variance analytics | GAPS §5 P2 (PRD 09 §3). |
| Nutrition, allergens from recipes | Not inventory. |
| AI-generated recipes | Agent tools read only in this domain at launch (BE-INV-27). |

### 2.4 Optional at every level (user requirement, D24)
Inventory is opt-in. A business that never turns it on must see no change in POS, QR, online, Catalog or Orders. A business that turns it on can still switch off each automation on its own.

| Level | Control | Default | When off |
|---|---|---|---|
| Business | Feature `inventory` (`feature-registry.ts:133`, FREE; toggled in Settings → Features). Already gates `inventory.controller.ts:44` and `purchase-order.controller.ts:34` | Off for every type except where it is already a default extra (`cafe`, `feature-registry.ts:452`) | No Inventory nav or routes; no Recipe section or food-cost column in Catalog; **no consumption on order writes and no auto-86** (today `order.service.ts:2238-2255` deducts even when the feature is off — BE-INV-32); MCP inventory tools refuse with `FEATURE_DISABLED`. Data is kept, never deleted. |
| Sales consumption | Settings → Inventory → "Deduct stock from sales" | On | Stock list, manual movements, counts and purchasing still work ("stock book" mode, for shops that only count). No recipe-driven movements; variance shows actual only. Recipes can still be edited for food cost. |
| Auto-86 | Per channel: POS `warn`/`off`, QR+online `block`/`warn`/`off` (§6.9) | POS warn, QR/online block | Stock never changes availability; only the manual sold-out flag does. |
| Per menu item | Tracking is per item: an item with no recipe is untracked (D16). Plus a per-item "Stop selling when out" switch on the catalog item | On when it has a recipe | Item still consumes stock but never auto-86es (e.g. a dish the kitchen can always improvise). |
| Per ingredient | `track_stock` on the inventory item | On | Ingredient (water, salt) is costed in recipes but never moved, never counted, never gates availability. |
| Tolerance approval | Settings → Inventory → "Require approval outside tolerance" | On | Out-of-band lines still need a reason but any MGR+ posts them; nothing auto-blocks. Blind counts and receiving tolerance have their own switches (default on). |

Turning the feature **on** later: no backfill of past sales; consumption starts with orders committed after the switch, and the first count (or opening stock entry) sets on-hand. Turning it **off** with open orders: lines already consumed keep their ledger rows, and their reversals (cancel before prep) still post so stock doesn't drift if it's turned back on; new lines consume nothing. Every toggle is audited.

---

## 3. Role × capability (VIEWER removed)

✓ allowed, — refused (403 `ROLE_REQUIRED` / `STOCK_ACTION_NOT_ALLOWED`). **Bold** = changes from the code today; the BE-INV row fixes it. SA and FO follow OWN everywhere.

| Capability | Endpoint | OWN | MGR | STAFF | ACCT | Feature |
|---|---|---|---|---|---|---|
| Stock list, item, movements, used-in, low stock | `GET …/inventory*` | ✓ | ✓ | ✓ (**no cost / value fields**, D19) | **✓ (read)** | `inventory` |
| Create / edit item, units, yield, tolerance | `POST/PATCH …/inventory` | ✓ | ✓ | — | — | `inventory` |
| Archive item | `DELETE …/inventory/:id` | ✓ | — | — | — | `inventory` |
| Edit recipes (catalog) | `PUT …/menu/items/:id/recipe` | ✓ | ✓ | — | — | `menu` + `inventory` |
| Add stock (no PO), with unit cost | `POST …/inventory/:id/movements {kind:add}` | ✓ | ✓ | ✓ (**no cost field**) | — | `inventory` |
| Log waste (reason required) | `{kind:waste}` | ✓ | ✓ | ✓ | — | `inventory` |
| Remove / set absolute (adjust) | `{kind:remove|adjust}` | ✓ | ✓ | **—** (today ✓, `inventory.controller.ts:309-315`) | — | `inventory` |
| Start / cancel a count | `POST …/inventory/counts` | ✓ | ✓ | — | — | `inventory` |
| Enter count lines, submit | `PATCH …/counts/:id/lines`, `…/submit` | ✓ | ✓ | ✓ (**blind**) | — | `inventory` |
| Post a count (approve variances) | `POST …/counts/:id/post` | ✓ | ✓ (not a count they entered alone, D13) | — | — | `inventory` |
| Variance report, wastage ₹ | `GET …/inventory/variance` | ✓ | ✓ | — | ✓ | `inventory` |
| POS: sell an auto-86'd dish | order create with `stockOverride` | ✓ | ✓ | ✓ (confirm, audited) | — | — |
| Refund: return to stock | refund `restock[]` | ✓ | ✓ | — | — | — |
| POs: create, send, receive, cancel; rules | `…/purchase-orders*` | ✓ | ✓ | receive only against a sent PO (**new**, D14) | read | `inventory` |
| Suppliers write | `…/suppliers` | ✓ | ✓ | — | read | `inventory` |
| Produce a prep batch | `POST …/inventory/:id/produce` | ✓ | ✓ | ✓ | — | `inventory` |
| Export CSV | `GET …/inventory/export` | ✓ | ✓ | — | **✓** | `inventory` |
| Inventory settings | `PATCH …/settings/inventory` | ✓ | ✓ | — | — | `inventory` |

- ACCOUNTANT has no `INVENTORY.READ` today (`packages/domain/src/roles.ts:323-336`) although every inventory read endpoint has no `@BusinessRoles` and so already serves them. Add `inventory:read` and `inventory:export` (read-only, same rule as Finance D3). **Conflict note:** Finance BE-FIN-17 edits the same ACCOUNTANT array.
- New permissions in `PERMISSIONS.INVENTORY`: `COUNT` (enter), `POST_COUNT`, `WASTE`, `ADJUST`, `VIEW_COST`. Generic names, no restaurant words: a salon's "colour tube" uses the same `inventory:waste`.
- Multi-business: labels via `getResourceLabel` (`inventory` → Inventory / Stock for retail, `feature-registry.ts:134`). Recipes on services ("Global colour: 60 ml colour + 60 ml developer") consume the same way because appointment checkout creates an order through `OrderService.createOrder` (`apps/api/src/modules/appointment/appointment.service.ts:517`).

---

## 4. Workspace frame

- **1280 × 800:** app rail + page plane (`max-w-6xl`). Header: "Inventory" + one lead line, route tabs under it (Stock · Counts · Wastage · Variance · Purchase orders · Suppliers · Prep, as allowed), primary action right (Add item / Start count / Log waste / New PO). Figure strip under the tabs where the page has one.
- **1024 / 768:** strip wraps; tables drop low-value columns (listed per screen).
- **375 × 812:** title + tab select on one line; primary action in a bottom bar; tables become two-line rows (name left, on-hand right, status word under it); sheets full height.
- **Tablet count / receive (768 × 1024 portrait, 1024 × 768 landscape):** 48 px steppers, large numeric field with the unit beside it, the keyboard never covers the active row (scroll-into-view), one hand.

---

## 5. Screens

States key (00 §6.1, per `Section`): **L** skeleton mirroring the layout · **E** error + Retry · **F** forbidden · **X** feature disabled · **G** grace read-only · **0** empty after a successful load · **D** data.

### 5.1 Stock (`/inventory`)
**Who:** every member; STAFF without cost/value columns.

- **Figure strip** from `GET …/inventory/stats` (server aggregates, BE-INV-21): **Stock value ₹1,84,320.00** (lead; MGR+/ACCT only; STAFF lead is "Items 214") · Low 12 · Out 3 · Count needed 5 (negative on-hand or never counted) · Not counted in 14 days 41.
- **Tabs:** All · Low · Out · Count needed; filters: category, kind (Raw · Prep · Retail · Supply), search (name/SKU/barcode, BE-INV-22). URL holds them; changing any resets to page 1.
- **Table:** Name (SKU muted under it; kind as a small text label for prep/retail) · Category · On hand (`formatQuantity`, right) · Par · Days left (from 14-day theoretical usage; "—" with no sales) · Avg cost (`₹380.00 / kg`, MGR+) · Value (MGR+) · Status (word + token: In stock, Low, Out, **Count needed** for negative). Negative on-hand renders `−120 g` with "Count needed" and a tooltip "Sales used more than the last count. Count it to correct."
- 1024 drops Category and Value; 768 drops Avg cost; 375: "Paneer · 4.78 kg / Low" left, days left right.
- **Bulk (selection):** Add to PO (MGR+, C), Count these (MGR+, B: starts a spot count with those items). No bulk stock edits.
- **0:** "No stock items yet" + Add item (MGR+) + "Import from your menu" (creates retail items for catalog items marked "Sold as stock item", D17).

**Item sheet (`?item=:id`).**
- Header: name, status word, on hand 32 px (`4.78 kg`), par, days left.
- **Quick actions** by role: Add stock · Log waste · Adjust (MGR+) · Count (MGR+, spot count of one).
- Label/value rows: Kind, Category, SKU, Barcode, Base unit and display unit, Units ("Bag = 25 kg · Cup = 120 g"), Yield ("90 % usable"), Tolerance ("±3 % or 50 g" + "category default" when inherited), Avg cost and Last cost (MGR+), Last counted ("3 Oct by Asha").
- **Used in** (from recipe lines): "Paneer Tikka · 120 g", "Paneer Butter Masala · 100 g · Large ×1.5", "Extra paneer (add-on) · 30 g", each linking to the catalog item; prep items show "Made from" (their recipe) and "Used in".
- **Movements** (paged `GET …/inventory/:id/movements`, BE-INV-08): Time (business tz) · What (Sale · Order 1042 / Returned · void before prep / Waste · Spoiled / Received · PO-… / Count · within tolerance / Adjust) · By · Qty (±, `formatQuantity`) · On hand after. Sale rows collapse per order ("Order 1042 · 2 lines · −240 g").
- Edit (MGR+) opens the item form in the same sheet.

**Item form (new / edit).** Name · Kind (segmented: Raw · Prep · Retail · Supply, with one-line help each) · Category · **Unit**: base family is fixed by the first unit chosen (Weight → stored in g; Volume → ml; Count → pc) and a **display unit** (kg / g, L / ml, pc / dozen) · **Units** list (add "Bag", "25 kg"; "Case", "24 pc"; "Cup", "120 g") · Opening stock (create only, in any unit; posts an `add` movement) · Par level · Unit cost (MGR+; per display unit, "₹380.00 per kg") · Yield % (default 100) · Tolerance (inherit category default, or override % and absolute) · Stock-based availability switch (default on except Supply) · Return to stock on refund (default on for Retail) · Barcode · Track expiry + date (business-tz date). Changing the base family of an item with stock or recipes is refused (`UNIT_FAMILY_LOCKED`, BE-INV-10); changing the display unit is free (no stock conversion needed because stock is stored in base units).

**Quick dialogs.**
- **Add stock:** quantity + unit picker (the item's units) + unit cost (MGR+, prefilled with last cost; updates the weighted average) + note. Preview "4.78 kg → 9.78 kg".
- **Log waste:** quantity + unit, **reason** (required): Expired · Spoiled · Spilled or dropped · Burnt / remade · Over-produced · Staff meal · Tasting / sampling · Other (note required). Preview with ₹ value for MGR+. Refused below zero (`STOCK_WOULD_GO_NEGATIVE`) with "Only 300 g on hand. Count it first if the shelf has more."
- **Adjust (MGR+):** "Set on hand to" + reason; posts the difference as an `adjust` movement and says so ("This records −220 g as an adjustment"). Counts are the preferred path; Adjust says "For a full correction, start a count."

### 5.2 Recipe on the catalog item (`/menu/items/:itemId`, new section)
**Who:** OWN, FO, MGR edit; others see the section read-only (no cost for STAFF).

New **Recipe** section after **Options** in `ItemEditor.svelte` (`SettingsSection`, label column + content):
- **Lead line:** "Food cost ₹86.40 · 29 % of ₹299" (server, from `GET …/menu/items/:id/costing`), margin "₹212.60". Colour only on the word when the % is above the business target (settings, default 35 %): "High".
- **Base recipe rows**, Kitchen-Stories style: `[qty] [unit ▾] [ingredient ▾ search]` · line cost (MGR+) · remove. Unit picker offers only units of the ingredient's family plus its custom units (Paneer → g, kg; Bun → pc, case of 24). Ingredient picker is server-searched (no cap), shows kind and on-hand, and offers **New ingredient** inline (MGR+). A prep ingredient shows "Prep · made from 6 ingredients".
- **Yield** per line is the ingredient's (90 % onion) unless overridden ("Use 100 % here: already peeled"). The row shows "100 g usable · 111 g from stock" when yield < 100 %.
- **Sizes** (from the item's Options → sizes): one row per size: "Regular · base recipe", "Large · ×1.5 base" (scale), or "Half · own recipe" (replace, opens its own rows). Default for a new size: scale ×1.
- **Add-ons:** per add-on option, "Extra cheese · + 20 g Mozzarella" (add lines). Library modifier-group options are edited the same way in the group editor (`/menu/modifiers`), and apply to every item the group is attached to.
- **Combo:** "This combo uses its components' recipes" (exists, `order-line-pricing.ts:188-193`) unless the combo has its own recipe (override).
- **No recipe:** empty state "No recipe. Sales of this item won't use stock and it won't go out of stock on its own." + Add ingredient + "Sold as a stock item" (D17: links/creates a Retail item, 1 pc per sale).
- Save is part of the item save (one request: `PUT …/menu/items/:id/recipe` after the item PATCH succeeds, or a combined body, BE-INV-04). 422 `RECIPE_INGREDIENT_INVALID` marks the row; `UNIT_INCOMPATIBLE` marks the unit.

**Catalog list:** Food cost column ("₹86.40 · 29 %", MGR+), "No recipe" muted chip, filter **Recipe: Any · Has recipe · No recipe**; availability column shows **Out (stock)** distinct from a manual **Sold out** (D5).

### 5.3 Auto-86 on POS, QR and online (A)
- **POS tile:** a dish whose state is `out` shows "Out · stock" on the tile (warning token + word) and stays tappable; adding it opens a confirm "Stock says Paneer Tikka is out (Paneer 0 g). Sell anyway?" → the line carries `stockOverride: true` (audited, counted on the variance report). `low` shows "5 left" on the tile. A size/add-on that's out is disabled in the option picker with "Out" (still overridable on POS).
- **QR / online:** `out` items and options render as "Sold out" (existing sold-out treatment) and the server refuses them (409 `ITEM_OUT_OF_STOCK` with `lineIndex`, `menuItemId`, `optionId`) for carts already open.
- **Manual sold-out always wins**: a manager's "Mark sold out" (`isAvailable: false`) stays until they undo it; restocking clears only the stock state.
- Realtime: the business room gets `catalog:stock_state` events (item ids + state) after each committing movement; POS/QR menus patch in place.

### 5.4 Counts (`/inventory/counts`, `/inventory/counts/:id`) (B)
**List:** Number · Type (Full · Cycle · Spot) · Scope ("Dairy, Vegetables" / "12 items") · Started by · Status (Counting · Submitted · Posted · Cancelled) · Lines out of tolerance · Variance ₹ (MGR+/ACCT) · Posted. Primary **Start count** (MGR+) → dialog: type, scope (all / categories / selected items / "items not counted in N days"), blind (default on when anyone other than the starter will count, D13).

**Enter (tablet first).** One row per item, grouped by category (storage order later): name · units entry (`[2] case + [3.4] kg`, the item's count units) · total in base unit shown under it ("= 53.4 kg") · counted by/when. **Blind:** STAFF never see expected; managers can toggle "Show expected". Rows save as you go (`PATCH lines`, debounced, idempotent per line). Progress "38 of 52 counted". **Submit** (STAFF+) asks "14 items not counted. Submit anyway?" (uncounted lines are left out of the post, not treated as zero, D22).

**Review (MGR+).** For each counted line: Expected · Counted · Variance (qty, ₹) · Usage since last count · Band · **Within / Outside** (word + token). Within lines are pre-accepted and collapsed ("31 within tolerance · −₹412.30"). Outside lines expand: reason (required: Not logged as waste · Spillage · Over-portioning · Recipe wrong · Receiving error · Wrong unit · Theft suspected · Other + note), "Fix the recipe" link for "Recipe wrong". **Post** (confirm: "Posts 52 lines. Stock becomes what you counted. −₹1,180.40 total variance.") — refused with `COUNT_LINE_REASON_REQUIRED` if an outside line has no reason.

### 5.5 Variance (`/inventory/variance`) (B)
**Who:** OWN, FO, MGR, ACCT.

- Period stepper (Finance's `PeriodStepper`, D-period presets) defaulting to **"Since last count"**; the report is exact only between two posted counts and says so ("Exact between counts on 1 Oct and 8 Oct. Items counted on other days use their own dates").
- **Figure strip:** **Variance −₹3,240.00 · 1.9 % of sales** (lead; word "Within target" / "Above target" vs settings target 3 %) · Theoretical cost ₹1,02,400 · Actual cost ₹1,05,640 · Waste logged ₹2,110 · Sales without a recipe ₹38,200 (coverage 84 %).
- **By category:** a diverging horizontal bar list (evilcharts-sv `BarList` with negative values to the left), ₹ and % per category.
- **Table:** Item · Opening · + Received · − Sales (theoretical) · − Waste · = Expected · Counted · Variance (qty) · Variance ₹ · % of usage · Status. Sorted by |₹| desc. Row → the item sheet's movements for the period.
- Copy (disclosure "How this is calculated"): Expected = opening count + received − recipe usage of sales − logged waste ± adjustments. Actual usage = opening + received − closing. A positive variance (more on the shelf than expected) usually means a recipe uses too much on paper or a delivery wasn't entered.

### 5.6 Wastage (`/inventory/wastage`) (B)
Strip: **Waste ₹2,110.00 this week** · by reason as an inline list (Spoiled ₹980 · Burnt / remade ₹620 · Void after prep ₹310 …). Table: Time · Item · Qty · Reason · Order (for void-after-prep and remakes) · By · ₹ (MGR+). Primary **Log waste** (STAFF+) = the quick dialog with an item picker.

### 5.7 Purchase orders and receiving (C)
List, new and detail per PRD 09 INV-FR-22..31, plus:
- Lines in the item's **purchase unit** ("4 bags × 25 kg") with price per purchase unit; totals from the server.
- **Receive** (MGR+; STAFF against a sent PO, D14): per line `Ordered 10 kg · Received so far 0` → weighed field (`[9.85] kg`) and actual unit cost (prefilled). Live line verdict: "−1.5 % · within tolerance · line will close" (success word) / "−3.0 % short" with **Keep open for the rest** or **Close short** + reason / "+4 % over · accept with reason" / beyond +10 %: refused (`RECEIVE_OVER_TOLERANCE`) "Raise the PO quantity first". One in-flight receive; idempotency key per attempt.
- Receipt history on the PO (each receive: who, when, lines, variance).

### 5.8 Prep (`/inventory/prep`) (C)
Prep items list (on hand, par, days left) → **Produce** dialog: batches (×1 = recipe yield "5 L"), ingredients that will be used (preview with on-hand), **actual yield** field (defaults to planned). Yield outside ±5 % asks for a note ("Reduced longer"). Posts `production_out` for ingredients and `production_in` for the prep item at cost = ingredients ÷ actual yield.

---

## 6. Data model (proposal)

All new tables carry `restaurant_id` and every query filters on it. Quantities are stored in **base units** (g, ml, pc) as `Decimal(14,3)`; unit costs as ₹ per base unit `Decimal(14,6)`; values as `Decimal(14,2)`. Arithmetic in `Prisma.Decimal` (decimal.js) only; no `Number()` on a quantity or money path (BE-INV-05).

### 6.1 `inventory_items` (alter)
| Column | Type | Notes |
|---|---|---|
| `kind` | `text not null default 'raw'` | `raw` · `prep` · `retail` · `supply` (CHECK) |
| `base_unit` | `text not null` | `g` · `ml` · `pc`; backfilled from `unit` |
| `display_unit` | `text not null` | kg, g, l, ml, pc, dozen…; backfilled = legacy `unit` |
| `stock_base` | `Decimal(14,3) not null default 0` | on hand; replaces `current_stock` |
| `par_base` | `Decimal(14,3) not null default 0` | replaces `minimum_stock` |
| `avg_cost_base` | `Decimal(14,6) not null default 0` | ₹ per base unit, weighted average (D10) |
| `last_cost_base` | `Decimal(14,6)` | last receipt/add cost |
| `yield_pct` | `Decimal(5,2) not null default 100` | 1–100 |
| `tolerance_pct` / `tolerance_abs_base` | `Decimal(5,2)` / `Decimal(14,3)`, nullable | null = category default |
| `gates_availability` | `boolean not null default true` | false for `supply` on backfill |
| `restock_on_return` | `boolean not null default false` | true for `retail` |
| `last_counted_at` | `timestamptz` | |
| — | `UNIQUE (restaurant_id, id)` | target for composite FKs (cross-tenant guard at the DB level) |

Legacy columns `current_stock`, `minimum_stock`, `unit`, `cost_per_unit`, `total_value` stay for one release, **written in step** by the service from the base columns (so the old web keeps working), then dropped. `transactions Json[]`, `alerts Json[]` and `linked_menu_items Json[]` stop being written in phase A (CAT-31; "used in" comes from `recipe_lines`) and are dropped with the legacy columns. `status` becomes derived on write from `stock_base` vs `par_base` (never client-settable, BE-INV-10).

**Backfill factors** (`unit` → base): kg ×1000 g · g ×1 · mg ×0.001 g · l ×1000 ml · ml ×1 · piece, box, pack, bottle, can, bag ×1 pc · dozen ×12 pc. `avg_cost_base = cost_per_unit / factor`. `box/pack/bag/bottle/can` items also get an `inventory_item_units` row named after the legacy unit with factor 1 so the display reads the same.

### 6.2 `inventory_item_units` (new)
`id`, `restaurant_id`, `inventory_item_id` (composite FK → `inventory_items(restaurant_id,id)` ON DELETE CASCADE), `name` (≤ 30), `factor_base Decimal(14,6) > 0` ("Case" = 24 pc; "Bag" = 25000 g; "Cup" = 120 g), `is_purchase_default`, `is_count_default`, `created_at`. `UNIQUE (inventory_item_id, lower(name))`. Standard units (kg/g, L/ml, dozen) are built-in in `packages/domain`, not rows.

### 6.3 `recipes` and `recipe_lines` (new; replaces `MenuItem.ingredients[]` in the menu JSON)
`recipes`: `id`, `restaurant_id`, `owner_type` (`catalog_item` · `catalog_option` · `prep_item`), `menu_item_id text null` (id inside the menu blob; existence checked at write), `option_id text null` (an item-own size/add-on id or a library group option id; requires stable option ids, already done in BE-04, `menu.service.ts:1427`), `inventory_item_id null` (for `prep_item`, composite FK), `mode` (`base` · `scale` · `add` · `replace`), `scale_factor Decimal(6,3) null` (`scale` only), `yield_base Decimal(14,3) null` (`prep_item`: batch yield; catalog = 1 portion), `version int not null default 1`, `needs_review boolean default false` (backfill flag), `updated_by`, timestamps.
- `UNIQUE (restaurant_id, owner_type, menu_item_id, option_id) NULLS NOT DISTINCT`; `UNIQUE (restaurant_id, inventory_item_id) WHERE owner_type = 'prep_item'`.

`recipe_lines`: `id`, `restaurant_id`, `recipe_id` (FK CASCADE), `inventory_item_id` (composite FK → `inventory_items(restaurant_id,id)` ON DELETE RESTRICT — archiving keeps the row, D18), `qty Decimal(14,3) > 0` + `unit text` (as entered), `qty_base Decimal(14,3)` (net, converted on write), `yield_pct_override Decimal(5,2) null`, `sort_order`. `UNIQUE (recipe_id, inventory_item_id)`; index `(restaurant_id, inventory_item_id)` for "used in" and auto-86 fan-out.

Gross per portion = `qty_base / (yield/100)`. A prep recipe may use other prep items, but not itself or a cycle (422 `RECIPE_CYCLE`, depth ≤ 3).

**Backfill:** for each `menu_items.categories->'items'[]` with `ingredients`, one `catalog_item` recipe (mode `base`), one line per ingredient; `qty_base` = `quantityUsed × factor(unit)` when the line's unit is in the ingredient's family; otherwise `qty_base = quantityUsed × factor(ingredient's legacy unit)` (today's actual behaviour) and `needs_review = true` so the catalog shows "Check this recipe's units". `foodCost` in the blob stops being written (computed on read, BE-INV-09).

### 6.4 `stock_transactions` → the stock ledger (alter)
Add: `kind text not null` (`sale` · `sale_reversal` · `waste` · `receive` · `add` · `remove` · `adjust` · `count_variance` · `production_in` · `production_out` · `return_restock`), `qty_base Decimal(14,3) not null` (**signed**: out < 0), `unit_cost_base Decimal(14,6)`, `value Decimal(14,2)` (signed, rounded half-up per row), `source_type text` (`order_line` · `po_receipt_line` · `count_line` · `production` · `manual`), `source_id text`, `order_id text null`, `order_line_id text null`, `recipe_id`/`recipe_version` (what was used), `reason_code text`, `stock_override boolean`, `within_tolerance boolean null`, `performed_by_id text` (user id; `performed_by` keeps the display name), `approved_by_id text`, `idempotency_key text`.
- `UNIQUE (restaurant_id, idempotency_key) WHERE idempotency_key IS NOT NULL` (manual, PO receive, count post).
- Index `(restaurant_id, order_id, order_line_id, inventory_item_id)` (reconcile reads), `(restaurant_id, kind, performed_at desc)` (wastage, variance).
- Backfill existing rows: `kind` from `type` (`remove` with reason "Auto-deduct for order …" → `sale`), `qty_base` from `quantity` × factor with sign.

### 6.5 Counts (B)
`stock_counts`: `id`, `restaurant_id`, `number` (per-business counter), `type` (`full` · `cycle` · `spot`), `scope jsonb` (categories / item ids), `blind boolean`, `status` (`counting` · `submitted` · `posted` · `cancelled`), `started_by`, `started_at`, `submitted_by/at`, `posted_by/at`, `notes`, `idempotency_key`.
`stock_count_lines`: `id`, `restaurant_id`, `count_id`, `inventory_item_id` (composite FK), `counted_base Decimal(14,3) null`, `counted_entry jsonb` (`[{unit:"case",qty:2},{unit:"kg",qty:3.4}]`), `counted_by`, `counted_at`, and at post: `expected_base`, `usage_base` (theoretical since last count), `band_base`, `variance_base`, `variance_value`, `within_tolerance`, `reason_code`, `note`. `UNIQUE (count_id, inventory_item_id)`.
Expected is computed **at the line's `counted_at`** (stock_base at that instant = last posted on-hand + movements up to `counted_at`), so a count taken during service is still correct (D22).

### 6.6 Availability state (A)
`catalog_stock_state`: `restaurant_id`, `menu_item_id`, `option_id text not null default ''`, `portions Decimal(12,3)`, `state` (`ok` · `low` · `out`), `limiting_item_id`, `updated_at`; PK `(restaurant_id, menu_item_id, option_id)`. Recomputed **inside the same transaction** for every recipe touching an inventory item whose `stock_base` changed (fan-out via `recipe_lines(restaurant_id, inventory_item_id)`). `portions = min over gating lines of floor(stock_base / gross_per_portion)`; `out` when ≤ 0, `low` when ≤ `lowPortionThreshold`.

### 6.7 Purchasing (C)
BE-21 `suppliers` per PRD 09 §6. `purchase_order_items` gains `restaurant_id` (backfilled from the PO; today the line has none, `schema.prisma:2485-2498`), `unit_id` (purchase unit), `qty_base`, `received_base`, `closed_short boolean`, `close_reason`. New `purchase_receipts` (`id`, `restaurant_id`, `po_id`, `idempotency_key UNIQUE per tenant`, `received_by`, `received_at`) and `purchase_receipt_lines` (`po_item_id`, `qty_base`, `unit_cost_base`, `variance_pct`, `within_tolerance`, `reason_code`).

### 6.8 Prep production (C)
`production_batches`: `id`, `restaurant_id`, `prep_item_id`, `recipe_version`, `batches Decimal(8,3)`, `planned_yield_base`, `actual_yield_base`, `yield_variance_pct`, `note`, `produced_by`, `produced_at`, `idempotency_key`.

### 6.9 Settings
`Restaurant.settings.inventory` (validated DTO, whitelisted): `deductFromSales` (true), `requireApprovalOutsideTolerance` (true), `blindCountsForStaff` (true), `receivingToleranceEnforced` (true), `availability: {pos: 'warn'|'off', online: 'block'|'warn'|'off'}`, `lowPortionThreshold` (default 5), `foodCostTargetPct` (35), `varianceTargetPct` (3), `tolerances: {<category>: {pct, absBase}}`, `receiving: {tolerancePct: 2, overMaxPct: 10}`, `count: {ownerNotifyValue: 2000}`, `prepYieldTolerancePct` (5).

### 6.10 Migration notes (hand-authored; never `migrate dev`/`reset`)
Phase A one migration `apps/api/prisma/migrations/<ts>_inventory_core/migration.sql` (timestamp after the latest on `dev` *and* after Finance's drawer migration if it has merged; rebase and re-stamp if not):
1. `ALTER TABLE inventory_items ADD COLUMN …` with defaults; `UPDATE … SET base_unit, display_unit, stock_base, par_base, avg_cost_base` with the factor `CASE`; `ADD CONSTRAINT … UNIQUE (restaurant_id, id)`; CHECKs on `kind`, `base_unit`, `yield_pct BETWEEN 1 AND 100`.
2. `CREATE TABLE inventory_item_units, recipes, recipe_lines, catalog_stock_state`, composite FKs.
3. Recipe backfill with `jsonb_array_elements(categories->'items')` → `jsonb_array_elements(item->'ingredients')`, joined to `inventory_items` **on the same `restaurant_id`** (a line pointing at another tenant's id is dropped and logged into a `_inventory_backfill_report` temp table the PR shows); `needs_review` on unit mismatch.
4. `ALTER TABLE stock_transactions ADD COLUMN …`; backfill `kind`, `qty_base`; indexes.
5. Initial `catalog_stock_state` is computed by the app on first read (or a `POST …/inventory/recompute-availability` admin call), not in SQL.
Then: `pnpm --filter api exec prisma generate` → `prisma db execute --file prisma/migrations/<ts>_inventory_core/migration.sql` → `prisma migrate resolve --applied <ts>_inventory_core`. Migration test on a copy of dev data: every recipe line resolves, no cross-tenant line, `Σ stock_base × avg_cost_base` equals the old `Σ total_value` to the paisa per tenant. **Not applied to staging/prod in the PR** (say so in the PR body). Phase B (`<ts>_inventory_counts`) and C (`<ts>_inventory_purchasing`, incl. BE-21's supplier migration and dedup) follow the same protocol.

---

## 7. Backend gaps (BE-INV-NN)

Compared PRD 09 + the user's two themes with `apps/api` on `dev` @ `4d40ced`. **P0**: wrong stock, cross-tenant leak, double credit, or breaks the menu↔stock coupling phase A ships; **P1**: needed for a launch requirement; **P2**: polish/hardening; **Later**: deferred. Every fix ships with the named spec, a `money-path-reviewer` pass (inventory is on the money path) and a `tenant-isolation-auditor` pass.

### 7.1 P0

| ID | Gap (evidence) | Fix | Test that proves it | Phase |
|---|---|---|---|---|
| BE-INV-01 | **PO receive over-credits stock (CAT-08).** The PO is read *outside* the transaction (`purchase-order.service.ts:165`), the cap is checked against that snapshot (`:202-209`) and `receivedQuantity` is **set**, not incremented (`:212-215`). Two concurrent receives of 10 kg both pass, both add 10 kg to stock (`:235-243`), and the line ends at 10 received: stock +20 for one delivery. Duplicate lines in one body also each pass. The PO status write is unconditional (`:282-285`). | In one transaction: `SELECT … FROM purchase_orders WHERE id=$1 AND restaurant_id=$2 FOR UPDATE`, re-check status, merge/refuse duplicate lines (422 `RECEIVE_DUPLICATE_LINE`), increment `received_base` with the cap checked on the locked row, write a `purchase_receipts` row keyed by the client `idempotencyKey` (a replay returns the first result; another body with the same key → 409 `IDEMPOTENCY_KEY_REUSED`); status change conditional (`updateMany where status in (sent, partially_received)`, 0 rows → 409 `PO_STATUS_CHANGED`). Audit inside the transaction. | `purchase-order.service.spec.ts`: two concurrent receives of the full qty → stock +10 once, the other 409; a body with the same line twice → 422; a retry with the same key → same receipt, stock unchanged. | A (fix) / C (receipts UI) |
| BE-INV-02 | **PO create trusts another tenant's inventory id and returns that tenant's row (CAT-07).** `create` writes `dto.items[].inventoryItemId` unchecked (`purchase-order.service.ts:43-63`); `include: { items: { include: { inventoryItem: true } } }` (`:63`, `:98`, `:112`) then returns the foreign item's name, stock and cost on create, list and detail. `purchase_order_items` has no `restaurant_id` (`schema.prisma:2485-2498`). | Validate every id in one `findMany({where:{id:{in}, restaurantId, isActive:true}})`; any miss → 422 `INVENTORY_ITEM_INVALID` with the offending index. Add `restaurant_id` to `purchase_order_items` + composite FK to `inventory_items(restaurant_id,id)` so the database refuses it too. | Spec: tenant A creates a PO with tenant B's item id → 422, nothing written, no B data in the body; FK violation test at the SQL level. | A |
| BE-INV-03 | **Recipe units are ignored (CAT-05).** The recipe DTO accepts any `unit` string (`menu/dto/menu-item.dto.ts:146-148`); food cost is `quantityUsed × costPerUnit` with no conversion (`menu.service.ts:135-146`); deduction collects `unit` and drops it (`order-line-pricing.ts:182-186`, `inventory.service.ts:624-637`). A recipe of "120 g" against a Paneer item stocked in kg deducts **120 kg** per plate and costs ₹45,600. | Base units (§6.1) and conversion on write: `qty_base = qty × factor(unit)`; a unit outside the ingredient's family or custom units → 422 `UNIT_INCOMPATIBLE`. All deduction and costing read `qty_base`. Backfill flags mismatches (`needs_review`). | `recipe.service.spec.ts`: 120 g on a kg item → `qty_base 120`, cost at ₹380/kg = ₹45.60; `ml` on a g item → 422. Deduction spec: one plate → stock −120 g. | A |
| BE-INV-04 | **Variants and add-ons never consume stock (CAT-29).** `inventoryDeductionsFor` uses only `menuItem.ingredients` and combo components (`order-line-pricing.ts:168-200`); modifier options have no recipe (`menu.interface.ts:1-12`, `:135-146`). "Large" costs the same flour as "Regular"; "Extra cheese" uses no cheese; the line's resolved option ids (`order-modifier-validation.ts:161-200`) are never read. | `recipes` per option with modes `scale` / `add` / `replace` (§6.3). One pure `consumptionFor(line, recipes)` in `src/lib/inventory` (no Nest deps): base (or replace) × scale + Σ add-ons, × line qty, gross by yield, nested combos ≤ 3 (as today). `PUT …/menu/items/:id/recipe` and `PUT …/menu/modifier-groups/:id/options/:optionId/recipe` (OWN/FO/MGR, feature `menu` + `inventory`). | `consumption.spec.ts`: Large (×1.5) Margherita with Extra cheese (+20 g) ×2 → dough 2×1.5×250 g, mozzarella 2×(1.5×80 + 20) g; a `replace` size ignores the base; onion at 90 % yield, 100 g net → 111.111 g. | A |
| BE-INV-05 | **Quantity and money math in floats.** `Number(item.currentStock)` then `+`/`−`/`*` (`inventory.service.ts:259-301`, `:53`, `:196`; `purchase-order.service.ts:202-243`, `:38-41`); export multiplies Decimals as numbers and `toFixed(2)` (`inventory.controller.ts:143`). `0.1 + 0.2` on stock, `totalValue` drifting from `Σ`, food cost rounded from a float sum (`menu.service.ts:143-146`). | `Prisma.Decimal` end to end; deltas applied in SQL (`UPDATE inventory_items SET stock_base = stock_base + $delta … RETURNING stock_base`); values `ROUND_HALF_UP` to the paisa per ledger row; aggregates sum rounded rows in SQL. Lint rule: no `Number(` on `stock|qty|cost|value` identifiers in `inventory/`, `purchase-order/`, `src/lib/inventory`. | Spec: three adds of 0.1 kg → exactly 300 g; WAC example in §9.4 to 6 dp; export prints `3743.00`. | A |
| BE-INV-06 | **STAFF can set any absolute stock or write off with no reason (CAT-24, Q20).** `POST …/:id/transaction` allows STAFF every type (`inventory.controller.ts:309-315`); `reason` is optional (`dto/stock-transaction.dto.ts:16`). That makes the variance model meaningless: anyone can "fix" a shortfall by setting the number. | Movement types by role (§3): STAFF `add` (no cost) and `waste`; `remove`/`adjust` MGR+ → 403 `STOCK_ACTION_NOT_ALLOWED`. `reason_code` required for `waste`/`remove`/`adjust` (422 `REASON_REQUIRED`), from the domain list; `other` needs a note. Manual `waste`/`remove` below zero → 422 `STOCK_WOULD_GO_NEGATIVE`. New route `POST …/inventory/:id/movements`; the old `/transaction` maps to it for one release. | Controller spec: STAFF `adjust` → 403; STAFF `waste` without reason → 422; MGR `adjust` 12 on 20 → movement −8 kind `adjust`. | A |
| BE-INV-07 | **Deductions have no line key, so nothing can be reversed exactly; deduction waits for completion.** Stock is deducted only on `completed` (`order.service.ts:2238-2255`) from the **live** menu (`:2242`), with `reference: orderId` only (`inventory.service.ts:650-654`). Cancelling a line before completion consumes nothing even if it was cooked; a QR/dine-in order that stays open for two hours doesn't move stock (auto-86 can't work); a refund never restocks a bottled drink; a recipe edited mid-service changes what yesterday's open orders deduct. | `reconcileOrderConsumption(tx, order)` in `src/lib/inventory`, called inside `withLockedOrder` after **every** order write that changes lines or status (create when `active`, QR/online accept, add items, update quantity, remove/cancel item, cancel order, complete): desired consumption per `(line, ingredient)` minus Σ posted ledger rows for that line = delta; post delta rows (`sale` / `sale_reversal` / `waste` with `void_after_prep`, §8). Idempotent by construction (re-running posts nothing), safe under the order row lock, recipe version snapshotted on the first `sale` row of a line and reused for its later deltas. Remove the completion-time deduction. | `order-inventory.spec.ts`: create (−), add items (−), cancel a pending line (+ back), cancel a preparing line (waste, stock unchanged by the cancel), complete (no change), recall + re-complete (no change), retry of the same create with its idempotency key (no second deduction), recipe edited between create and add-items (old line keeps old version). | A |
| BE-INV-08 | **No auto-86.** Availability is the manual `isAvailable` flag only (`order-line-pricing.ts:113`, `customer-order/customer-cart-pricing.ts:89`, menus at `customer-order.service.ts:413`, `online-order.service.ts:259`); stock never feeds it, so QR/online customers order dishes the kitchen can't make. | `catalog_stock_state` maintained in the movement's transaction (§6.6); menus (POS, QR `customer-order`, online storefront) merge `stockState` per item/option; `priceOrderLines`/cart pricing refuse `out` lines on QR/online (409 `ITEM_OUT_OF_STOCK` with `lineIndex`, `menuItemId`, `optionId`) and accept them on POS only with `stockOverride: true` (audited). Business settings per channel (D5). Socket `catalog:stock_state`. | Spec: Paneer 100 g, Tikka needs 120 g → state `out`; QR order → 409; POS without override → 409, with override → 201 and stock −120 g (now −20 g, "Count needed"); receive 1 kg → state `ok` and the event fires; manual sold-out survives the receive. | A |
| BE-INV-32 | **Consumption ignores the feature toggle.** The completion-time deduction (`order.service.ts:2238-2255`) runs for every business, with or without the `inventory` feature, and menu food-cost/recipe fields are served regardless; a business that never enabled Inventory still gets stock rows written. | `reconcileOrderConsumption` and the availability merge both no-op unless the business has `inventory` enabled **and** `settings.inventory.deductFromSales` (consumption) / the channel's availability mode (auto-86) allow it; read the flags once per order write inside the transaction. Catalog recipe/food-cost fields and routes require feature `inventory` (`@RequireBusinessFeature('inventory')`). Toggling is audited. | Spec: feature off → create + complete an order with a recipe → zero ledger rows and no `ITEM_OUT_OF_STOCK`; feature on but `deductFromSales:false` → no rows; turn off with an open consumed line, cancel it → reversal still posts. | A |

### 7.2 Verified, no work

| ID | Area | Finding |
|---|---|---|
| V-01 | Recipe ingredient tenancy on write | `resolveIngredients` looks up ingredients with `restaurantId` (`menu.service.ts:110-113`) and refuses missing/inactive ones (`:121-133`). Keep, move into the recipe service, and add the DB composite FK. |
| V-02 | Deduction inside the order transaction, once | Today's completion deduction runs in the order transaction under the order row lock, with a conditional status write, so two terminals can't both deduct (`order.service.ts:1916-1925`, `:2124-2144`, `:2238-2255`); recall doesn't re-deduct (`:2160-2163`). BE-INV-07 keeps the same lock and transaction. |
| V-03 | Lock order | Inventory rows are locked in id order for deductions and receives (`inventory.service.ts:640-645`; `purchase-order.service.ts:176-187`; `purchase-order/lock-order.spec.ts`). Keep the ordering in the new SQL-delta path. |
| V-04 | Deleted ingredient never blocks a sale | CAT-02 handled (`inventory.service.ts:665-682`, spec `inventory.service.spec.ts:174-270`). With `recipe_lines` the archived item stays referenced (RESTRICT) and keeps deducting into an archived row, which the variance report lists as "archived, still in recipes". |
| V-05 | Feature gate | `@RequireBusinessFeature('inventory')` on both controllers (`inventory.controller.ts:44`, `purchase-order.controller.ts:34`). |

### 7.3 P1

| ID | Gap (evidence) | Fix | Test | Phase |
|---|---|---|---|---|
| BE-INV-09 | **Food cost is frozen at link time.** `foodCost` is computed when the recipe is saved (`menu.service.ts:135-146`, `:760-765`) and stored in the menu blob; changing an ingredient's cost (`inventory.service.ts:194-197`) never updates it; the reverse index `linkedMenuItems` is synced outside any transaction and failures are swallowed (`menu.service.ts:153-222`). | Compute food cost on read from `recipe_lines × avg_cost_base` (`GET …/menu/items/:id/costing`, and a `foodCost`/`foodCostPct` per item on the catalog list, MGR+ only); drop the stored `foodCost` and `linkedMenuItems`. | Spec: Paneer avg cost 0.38 → 0.40 ₹/g, Tikka's food cost moves from ₹45.60 to ₹48.00 without a menu save. | A |
| BE-INV-10 | **PATCH can lie about stock.** `status` is client-settable (`dto/update-inventory.dto.ts:61-63`, `inventory.service.ts:200`), so an item at 0 can be marked `in_stock`; `unit` can change with stock and recipes unconverted (`:193`); `minimumStock` recomputes status from a float (`:185-192`). | Status always derived (`in_stock`/`low_stock`/`out_of_stock`; `discontinued` only via archive); base family locked once stock ≠ 0 or the item is in a recipe (422 `UNIT_FAMILY_LOCKED`); display unit free; whitelist fields. | DTO + service spec. | A |
| BE-INV-11 | **Stale reads after writes (BE-46).** `@HttpCacheTTL` on list, stats, low-stock, expiring and the PO list (`inventory.controller.ts:79, 157, 167, 177`; `purchase-order.controller.ts:69`); after a waste the list still shows the old number for 30 s. | Remove the TTL on inventory reads (they're cheap with the stats aggregate), or bust per business on every movement. | e2e: waste then list → new value. | A |
| BE-INV-12 | **The movement history is a JSON array rewritten on every movement (CAT-31).** Each transaction appends to `transactions Json[]` and `alerts Json[]` and rewrites the row under its lock (`inventory.service.ts:299-334`); `out_of_stock` appends an alert on **every** movement while out (`:316-324`). Rows grow without bound and every sale rewrites them. | Stop writing both arrays (the `stock_transactions` table is the history); drop later with the legacy columns. Low/out transitions emit an event, not a row append. | Spec: 100 movements → the row's arrays unchanged; the paged history returns 100. | A |
| BE-INV-13 | **No stock count, tolerance or variance at all.** The only correction is an absolute `adjust` (`inventory.service.ts:278-280`); there is no expected-vs-counted, no band, no reason, no approval, no report. | §6.5 + §9: `POST …/inventory/counts`, `PATCH …/counts/:id/lines`, `POST …/counts/:id/submit`, `POST …/counts/:id/post` (MGR+, conditional on status → 409 `COUNT_STATUS_CHANGED`; outside-band line without reason → 422 `COUNT_LINE_REASON_REQUIRED`), `GET …/inventory/variance?from&to&category` (server aggregates). | `count.service.spec.ts`: the four worked examples in §9 to the gram and paisa; posting twice → one set of `count_variance` rows (idempotency key); a sale between `counted_at` and post doesn't double-count. | B |
| BE-INV-14 | **Receiving has no tolerance.** Over-receipt is a hard 400 (`purchase-order.service.ts:205-209`), so 10.2 kg against 10 kg can't be entered; under-receipt never closes (`:274-280`), so 9.85 of 10 kg leaves the PO `partially_received` forever and blocks auto-reorder for the item (`:446-454`). | Line verdict per §9.3 (±2 % closes; up to +10 % over with reason; beyond → 422 `RECEIVE_OVER_TOLERANCE`; short beyond → keep open or `closeShort` with reason). | Spec per verdict; a closed-short line counts as complete for PO status. | C |
| BE-INV-15 | **Cost never learns.** Receive adds stock at the item's existing `costPerUnit` (`purchase-order.service.ts:239-243`); the PO's `unitPrice` is ignored; `add` has no cost. | Weighted average on every `receive`/`add` with a cost (§9.4); `last_cost_base` kept; PO line cost per purchase unit converted to base. | WAC spec (§9.4), incl. negative on-hand reset. | A (add) / C (receive) |
| BE-INV-16 | **PO transitions are read-then-write.** `markSent` and `cancel` check status on a read and update by `id` only (`purchase-order.service.ts:128-140`, `:317-332`); a cancel can interleave with a receive. | Conditional `updateMany({where:{id, restaurantId, status: in [...]}})`, 0 → 409 `PO_STATUS_CHANGED`; receive takes the PO row lock (BE-INV-01). | Spec: cancel during receive → one wins, the other 409. | C |
| BE-INV-17 | **Auto-reorder (CAT-22, BE-21).** Runs for inactive items and suspended tenants (`purchase-order.service.ts:417-420`), ignores `partially_received` POs (`:449`), writes the magic supplier string `'auto-reorder'` (`:480`), float total (`:471-474`). | Filter `isActive`, tenant `active`, include `partially_received`; `source = auto_reorder`, `supplierId` from the rule (BE-21); Decimal. | Cron spec. | C |
| BE-INV-18 | **Suppliers have no backend (BE-21, GAPS-40).** `PurchaseOrder.supplierId` is a free string (`schema.prisma:2466`). | Per PRD 09 §6 BE-21 (model, dedup migration, controller, GSTIN validation, atomic save & send). | PRD 09 §12 release criteria. | C |
| BE-INV-19 | **No refund restock.** No refund path touches inventory (catalog audit CAT-29; `payment.service.ts:918` `processRefund`). Right for a cooked dish, wrong for a bottle of water or a salon retail product. | Refund DTO gains optional `restock: [{orderLineId, qty}]` (MGR+); posts `return_restock` movements for stock items (retail, or any item when the manager ticks it) inside the refund transaction; default per item `restock_on_return`. **Touches `payment.service.ts` refund paths that Finance phase A is changing (BE-FIN-09/10/25): land after Finance A.** | Spec: refund 2 bottles with restock → stock +2 pc in the refund tx; refund without restock → no movement; a retry with the refund idempotency key → no second restock. | B |
| BE-INV-20 | **Inventory responses are untyped in the contract** (no `@ApiOkResponse` DTOs on the inventory and PO controllers; `item: any` mapping in export, `inventory.controller.ts:136`). | Response DTOs for item, movement, recipe, costing, stock state, count, variance, PO, receipt; regenerate `packages/contract`, `packages/validation`, capabilities. | Contract CI. | A–C |
| BE-INV-21 | **Stats load every row and sum floats** (`inventory.service.ts:416-452` via `findAll` with no limit, `:425`). | One SQL aggregate (`COUNT … FILTER`, `SUM(stock_base*avg_cost_base)` rounded); add `countNeeded` (negative or never counted) and `notCountedDays`. | Spec on a seeded tenant. | A |
| BE-INV-22 | **No name/SKU search (BE-47).** `findAll` has no `q` (`inventory.service.ts:99-132`); the recipe ingredient picker needs it. | `q` (trimmed, ILIKE on name, SKU prefix, exact barcode), `kind` filter. | Spec. | A |

### 7.4 P2

| ID | Gap (evidence) | Fix | Phase |
|---|---|---|---|
| BE-INV-23 | Expiring uses server time and `parseInt` without bounds (`inventory.service.ts:402-403`; `inventory.controller.ts:184`); `expiryDate` is an instant (`schema.prisma:384`). Export filename uses the UTC date (`inventory.controller.ts:152`). | Business-tz date keys (`@db.Date`), `days` 1–90 (400 otherwise), filename via `formatDateOnlyInTz`. | B |
| BE-INV-24 | Scan-receive is not one transaction, has no idempotency and lets STAFF add any quantity with no PO (`inventory.service.ts:704-748`, controller `:212-218`). | One transaction, idempotency key, max per scan, STAFF only against a sent PO line when one exists (else `add` with reason). | C |
| BE-INV-25 | A sale line whose ingredient is archived is skipped with a log only (`inventory.service.ts:675-682`), so it vanishes from theoretical usage. | Post it as a `sale` row against the archived item (it still exists; V-04), flagged on the variance report. | A |
| BE-INV-26 | The standalone `deductForOrder` path swallows every error (`inventory.service.ts:683-690`); nothing calls it without `tx`. | Delete it with BE-INV-07. | A |
| BE-INV-27 | MCP `adjust-stock` lets an agent set absolute stock with no reason or confirmation (`mcp/tools/inventory.tools.ts:130-150`, `as any` at `:148`), and it isn't in `destructive-tools.ts`. | Agent gets `add`/`waste` with required reason; `adjust`/`remove` listed as destructive (confirmation) and MGR+ by scope; typed input. | A |
| BE-INV-28 | Export: no ACCOUNTANT (`inventory.controller.ts:104-109`), 10,000-row cap with no signal (`:118`), legacy status fallback compares numbers (`:144-145`). | Add ACCT; stream or 413 `EXPORT_TOO_LARGE`; base-unit and display-unit columns; value from the server. | C |
| BE-INV-29 | Categories are restaurant-only (`packages/domain/src/statuses.ts:118-131`); a salon has no "retail products" or "professional use" category. | Add `retail`, `professional`, `consumables`; labels per business type via the adapter. | A |
| BE-INV-30 | Reorder suggestions show "Unknown" names (CAT-36) and read the dropped `linkedMenuItems` (`analytics/predictions/prediction.service.ts:276-349`). | Read `recipe_lines`; theoretical usage from the ledger (`kind = sale`). | B |
| BE-INV-31 | PO number is global random (`number-generator.util.ts:23-25`) and `orderDate` parses an ISO date as UTC (`purchase-order.service.ts:49-50`). | Per-business counter (`PO-0001`), dates as business-tz date keys. | C |

### 7.5 Later
- Removals ("no onion") crediting stock; packaging per order type; mass↔volume density; lots/FIFO; transfers; supplier price history; PO PDF/email send.

Counts: **P0 8** (BE-INV-01..08) · **P1 14** (BE-INV-09..22) · **P2 9** (BE-INV-23..31) · **Later 6**.

---

## 8. The deduction lifecycle

All rows are written by `reconcileOrderConsumption` inside the order's `withLockedOrder` transaction (BE-INV-07); "line" = an order item, its quantity, size and options. Stock never blocks a sale (D4); availability does (D5).

| Event (where in code) | Stock effect | Ledger rows | Reversal / later |
|---|---|---|---|
| POS order created as `active` (`createOrder`) | − recipe of every line (base/replace × scale + add-ons, gross by yield) | `sale` per (line, ingredient), recipe version snapshotted | see the rows below |
| QR / online order created as `pending_approval` | none | — | — |
| QR / online order **accepted** (`acceptQrOrder` → `active`) | − as above | `sale` | — |
| QR / online order rejected, expired, customer-cancelled before accept | none (nothing was taken) | — | — |
| Items added to an open order (`addItemsToOrder`) | − for the new lines | `sale` | — |
| Line quantity changed (`updateItemQuantity`) | − or + the difference | `sale` / `sale_reversal` (delta) | — |
| Line removed or cancelled while `pending` (not started) (`removeItemFromOrder`, `cancelItem`) | **+ back** to stock | `sale_reversal` (same version) | — |
| Line cancelled after it was `preparing` / `ready` (food was made) | none (stays consumed) | `sale_reversal` + `waste` (`void_after_prep`, linked to the order) — net 0, now counted as waste | Wastage log shows it with the order |
| Whole order cancelled (`updateOrderStatus` → `cancelled`) | per line, as the two rows above | as above | — |
| Order completed / served | none (already consumed) | — | — |
| Order recalled and completed again (`recallOrder`) | none | — | — |
| Remake (kitchen redoes a dish) | − the recipe again | `waste` (`burnt_remade`), linked to the order line | — |
| Payment refund, prepared item | none (eaten or binned) | — | Restock is not offered by default |
| Payment refund, stock item (retail, or manager ticks "Return to stock") | **+** the returned qty | `return_restock` in the refund transaction (BE-INV-19) | — |
| Order create retried with the same idempotency key | none (returns the existing order) | — | — |
| Recipe edited while orders are open | none to existing lines (they keep their version); new lines use the new recipe | — | — |
| Item with no recipe sold | none | — | Listed as "sales without a recipe" in variance |
| Ingredient archived but still in a recipe | − against the archived row | `sale` (flagged) | Shown on variance (BE-INV-25) |
| Manual waste (STAFF+) | − | `waste` + reason | — |
| Count posted | set to counted (difference) | `count_variance` (within/outside, reason, approver) | A new count corrects it |
| PO received | + weighed qty, WAC updated | `receive` per receipt line | Can't be undone; a correction is an adjust with reason |
| Prep batch produced | − ingredients, + prep item at actual yield | `production_out` / `production_in` | — |

---

## 9. The tolerance and variance model

### 9.1 Definitions
- **Theoretical usage** of an ingredient over a period = − Σ `sale` + `sale_reversal` rows (recipe × sales, gross by yield).
- **Expected on hand** at count time = last posted count + Σ every movement since (receives, sales, reversals, waste, adjustments, production, restock).
- **Variance** = counted − expected (negative = less on the shelf than the records say).
- **Band** = `max(tolerance_pct × theoretical usage since the last count, tolerance_abs)`. The band is a share of *what was used*, not of what's on the shelf: 2 % of a 50 kg sack sitting untouched is not "allowed loss". With no usage since the last count the band is just the absolute value.
- **Within** = |variance| ≤ band → posted automatically as `count_variance` with `within_tolerance = true` ("absorbed"). **Outside** → reason required; posting needs MGR+.
- **Value** = variance × `avg_cost_base`, rounded half-up to the paisa per line.
- **Variance % of sales** (report lead) = Σ variance value ÷ net sales for the period (Finance's net-sales source), the industry AvT measure.

### 9.2 Defaults (per category; item override wins; Settings → Inventory edits them)

| Category (`packages/domain`) | % of usage | Absolute | Why |
|---|---|---|---|
| Vegetables, fruits | 3 % | 50 g | trim, moisture loss, hand portioning |
| Meat, seafood | 2 % | 50 g | weighed portions, drip loss, highest ₹ |
| Dairy | 2 % | 50 g / 50 ml | portioned by weight or ladle |
| Raw materials (flour, rice, dal, oil, sugar) | 2 % | 100 g / 100 ml | scooped, spillage |
| Spices, condiments | 5 % | 10 g | tiny quantities near scale precision |
| Beverages (liquids poured) | 2 % | 50 ml | pours |
| Prep items (gravy, dough) | 3 % | 100 g / 100 ml | evaporation, pan loss |
| Count items (`pc` base: bottles, cans, packs, eggs, buns), packaging, cleaning, equipment, retail | 0 % | 0 pc | countable, so any difference is real |
| Other | 3 % | 50 (base) | |

Other defaults: **receiving** ±2 % closes a weighed line, over-receipt allowed to +10 % with a reason; **prep yield** ±5 %; **food cost target** 35 %; **variance target** 3 % of sales; owner notified when a posted count's |Σ variance| ≥ ₹2,000 (not blocking); **low portions** ≤ 5.

### 9.3 Worked examples

**A. Paneer, outside tolerance.** Last count 1 Oct: 5,000 g. Received 8 Oct: 9,850 g. Sales: 60 Paneer Tikka × 120 g = 7,200 g; 20 Paneer Butter Masala × 100 g = 2,000 g; 15 "Extra paneer" add-ons × 30 g = 450 g → theoretical usage 9,650 g. Waste logged: 200 g (spoiled). Expected = 5,000 + 9,850 − 9,650 − 200 = **5,000 g**. Counted **4,780 g** → variance **−220 g**. Band = max(2 % × 9,650 = 193 g, 50 g) = **193 g** → **outside**. At avg cost ₹0.372/g the value is **−₹81.84**. The review asks for a reason; "Over-portioning" is picked; a manager posts it; stock becomes 4,780 g.

**B. Onion, within tolerance (yield applied).** Onion yield 90 %. Recipes use 18,000 g of usable onion in the period → theoretical gross usage 18,000 ÷ 0.9 = **20,000 g**. Expected 6,000 g, counted 5,650 g → variance **−350 g**. Band = max(3 % × 20,000 = 600 g, 50 g) = **600 g** → **within**, absorbed automatically: −350 g × ₹0.040/g = **−₹14.00**, logged "within tolerance".

**C. Receiving short, within tolerance.** PO line: 10 kg paneer at ₹380.00/kg. The scale says 9.85 kg: −150 g = **−1.5 %** ≤ 2 % → the line **closes as received**, stock +9,850 g, cost billed 9.85 × ₹380.00 = **₹3,743.00**. At 9.70 kg (−3.0 %) the line stays open for the rest or is closed short with a reason ("Supplier short"). At 10.40 kg (+4.0 %) it's accepted with a reason; at 11.20 kg (+12 %) it's refused (`RECEIVE_OVER_TOLERANCE`) until the PO quantity is raised.

**D. Count item, zero band.** Coke 300 ml cans: expected 46 pc, counted 44 pc → −2 pc, band 0 → **outside**; at ₹28.00/pc → **−₹56.00**; reason required ("Not logged as waste" if two were given to staff).

**E. Prep yield.** Makhani gravy recipe yields 5,000 ml from ingredients costing ₹640.00. Actual yield 4,700 ml (−6 %, outside ±5 %) → note required ("Reduced longer"); prep stock +4,700 ml at ₹640.00 ÷ 4,700 = ₹0.136170/ml (vs ₹0.128000 planned), so the dishes using it carry the real cost.

### 9.4 Cost method: weighted average (D10)
On every `receive`/`add` with a cost: `new_avg = (max(on_hand,0) × old_avg + qty × unit_cost) ÷ (max(on_hand,0) + qty)`, 6 dp. Example: 4,780 g at ₹0.372000/g + receive 10,000 g at ₹0.380000/g → (1,778.16 + 3,800.00) ÷ 14,780 = **₹0.377413/g**. If on hand is negative (oversold), the old average is ignored and the new average = the receipt cost. Sales, waste and variance are valued at the average at the moment of the movement (stored on the row), so reports don't change when cost moves later.

### 9.5 Precision and rounding
- Base units `Decimal(14,3)`: 0.001 g / ml / pc. Entry accepts 3 dp in the display unit (`9.855 kg`), converted exactly.
- Recipe gross by yield is rounded **per ledger row** to 0.001 base (half-up): 100 g ÷ 0.9 → 111.111 g.
- Values rounded per row to the paisa; report totals are SQL sums of rounded rows, so a total always equals the rows shown.
- Display: kg/L with up to 3 dp trimmed (`4.78 kg`), g/ml as integers unless < 10 (`7.5 g`), pc as integers (fractional pc shown with 2 dp, e.g. `0.50 pc` for half a bun).

---

## 10. Decisions (defaults used unless the user overrides)

| # | Decision | Recommended default |
|---|---|---|
| D1 | Scope vs PRD 09 | **Widen PRD 09**: recipes (item, size, add-on, library option), unit conversion, consumption with reversal, auto-86, counts, tolerance, variance and refund restock are in scope; PRD 09 §3's exclusions are lifted. **default — confirm** |
| D2 | When stock is taken | **When a line is committed** to an active order (POS create, QR/online accept, add items), not at completion and not at payment. Keeps auto-86 true during service and catches orders left open. Alternative: at completion (today). **default — confirm** |
| D3 | Reversals | Cancel/remove of a line still **pending** → full return; once **preparing/ready/served** → stays consumed and is logged as waste (`void_after_prep`). Remakes are waste. Order cancel = per line. |
| D4 | Negative stock | **Sales may drive stock below zero** (shown as `−120 g · Count needed`); never block a sale on the number. Manual remove/waste can't go below zero; a count sets the real value. |
| D5 | Auto-86 | On by default. **QR and online: block** (409 `ITEM_OUT_OF_STOCK`); **POS: warn**, staff may sell with a confirm (audited). Low warning at ≤ 5 portions. A manual "sold out" always wins and is never cleared by a restock. Supply items never gate. **default — confirm** |
| D6 | Where recipes are edited | **On the catalog item page** (and modifier-group options in the modifier editor); the ingredient sheet shows "Used in". No separate Recipes page. |
| D7 | Variant / option recipes | Sizes **scale** the base (default ×1) or **replace** it; add-ons **add** lines; library options apply to every item using the group; removals don't credit (Later). |
| D8 | Units | Three base families (g, ml, pc). Per-item custom units for packs, bags, cases and kitchen measures ("Cup = 120 g"). No automatic mass↔volume. A family can't change once the item has stock or recipes. |
| D9 | Precision | Base units `Decimal(14,3)`; ₹/base `Decimal(14,6)`; values `Decimal(14,2)`, half-up per row; Decimal arithmetic only. |
| D10 | Cost method | **Weighted average**, updated on receive/add; last cost shown beside it; movements store the cost they used. Alternative: last cost. **default — confirm** |
| D11 | Tolerance defaults | The §9.2 table; item override; per-business editing in Settings → Inventory. **default — confirm** |
| D12 | Tolerance base | `max(% of theoretical usage since last count, absolute)`. Not % of on-hand. |
| D13 | Approval | Within band: auto-posted and logged. Outside: reason required, MGR+ posts; a manager can't post a count where **they alone** entered every out-of-band line unless the business has no other MGR+/owner. STAFF counts are **blind**. Owner notified at |Σ variance| ≥ ₹2,000. **default — confirm** |
| D14 | Receiving | ±2 % closes a weighed line; over to +10 % with a reason; beyond refused; short beyond: keep open or close short with a reason. Billed on actual weight. STAFF may receive against a sent PO (they're the ones at the back door); creating/sending stays MGR+. Count items: exact. **default — confirm** |
| D15 | Yield | Item-level yield % (default 100) applied to recipe net quantities; per-line override. Prep batches record actual yield (±5 % without a note). |
| D16 | Items with no recipe | Not stock-tracked, never auto-86, "No recipe" in the catalog, counted in "sales without a recipe" so AvT coverage is visible. |
| D17 | Retail / packaged | Inventory `kind = retail` with a 1-pc recipe; "Sold as a stock item" shortcut in the catalog creates/links it (same name, barcode); restock on refund default on. Salon products and back-bar consumables use the same model. |
| D18 | Sub-recipes | `kind = prep` inventory items with their own recipe and batch yield. Sales deduct the **prep item**, not its raw ingredients (the gravy is what's on the shelf); production (C) converts raw → prep. Until C, prep stock is added manually. Archive keeps recipe lines (RESTRICT) and warns. |
| D19 | Who sees cost | OWN/FO/MGR/ACCT see costs and ₹; STAFF see quantities only (no `avg_cost`, `value`, food cost) — enforced by the server's response shape, not the UI. |
| D20 | Counting while open | Allowed. Expected is taken at each line's `counted_at`, so sales during the count don't create false variance. Uncounted lines are left out, never treated as zero. |
| D21 | Period for variance | "Since last count" by default; any range via the period stepper, labelled exact only between counts. Business-tz date keys; weeks from Monday (Finance D14). |
| D22 | Charts | evilcharts-sv only: diverging category bar list (variance), weekly AvT bars, waste by reason bar list. No pie, donut or gauge. |
| D23 | Phasing | A (coupling), B (variance), C (purchasing + prep), each API then stacked web. **default — confirm** |
| D24 | Optional | **Opt-in at every level (user, 2026-10-08):** business feature `inventory` off by default (except existing default extras); when on, separate switches for sales deduction, auto-86 per channel, approval outside tolerance, blind counts and receiving tolerance; per menu item "Stop selling when out"; per ingredient `track_stock`. Off means no writes and no behaviour change anywhere; data is kept. See §2.4. |

### 10.1 Amendments to write into PRD 09 / PRD 08
1. PRD 09 §3: move recipe deductions and recipe editing in scope (D1); §2 role table per §3 here (STAFF `waste` with reason, `add` without cost; `remove`/`adjust` MGR+; ACCOUNTANT read + export; STAFF receive against a sent PO).
2. PRD 09 INV-FR-15: drop the unit lock; recipes convert units (BE-INV-03).
3. PRD 09 INV-FR-32: add the `Count needed` state (negative on-hand) to the status badge.
4. PRD 08 CAT-FR-20: recipe editor per §5.2 (base, sizes, add-ons, yield, live cost from the server).
5. PRD 09 §5.3 INV-FR-27: receiving tolerance (D14); receipts with idempotency.
6. New PRD 09 §5.4 Counts and variance, §5.5 Wastage, §5.6 Prep (from §5.4–5.8 here).

---

## 11. Build phases, tests and screenshots

Each phase is one API PR on `feat/inventory-api` (or a branch from it), then a **stacked** web PR. A web PR never lands before its API PR.

| Phase | API PR | Web PR (stacked) | Done when |
|---|---|---|---|
| **A. The coupling** | BE-INV-01, -02 (security, ahead of the PO UI), -03, -04, -05, -06, -07, -08, -09, -10, -11, -12, -15 (add), -20 (A parts), -21, -22, -25, -26, -27, -29, -32 (feature/setting gates); migration `inventory_core` (+ `inventory_items.track_stock`, `menu item stopWhenOut`); `src/lib/inventory/{units,consumption,reconcile,availability,cost}.ts` with specs | `/inventory` (strip, tabs, table, item sheet with movements and used-in, item form with units/yield/tolerance, add/waste/adjust dialogs), catalog **Recipe** section + option recipes + food cost column/filter, POS out/low tiles + override confirm, QR/online sold-out from stock, `/inventory/stock` 308 | A Large Margherita with extra cheese ordered on POS moves dough and mozzarella by the right grams in the order transaction; cancelling it before the kitchen starts puts it back; Paneer running out 86es Paneer Tikka on QR within one event; the catalog shows live food cost |
| **B. Variance** | BE-INV-13, -19 (after Finance A merges), -20 (B), -23, -30; Settings → Inventory DTO; migration `inventory_counts` | `/inventory/counts` (+ `/:id` enter/review/post, blind), `/inventory/variance`, `/inventory/wastage`, Settings → Inventory, refund dialog "Return to stock" | The §9.3 examples A, B and D reproduce exactly from seeded data; within-band lines post themselves; an out-of-band line can't post without a reason |
| **C. Purchasing and prep** | BE-INV-14, -15 (receive), -16, -17, -18 (BE-21), -20 (C), -24, -28, -31, production batches; migration `inventory_purchasing` (+ supplier dedup) | `/inventory/purchase-orders` (list, new, detail + receive with tolerance), `/inventory/suppliers`, `/inventory/prep`, export | PRD 09 §12 release criteria + example C (9.85 kg closes the line) and E (prep yield) |

### 11.1 Unit and component
- **`src/lib/inventory` (API, pure):** unit conversion table and custom units; `consumptionFor` (base/scale/add/replace, combos, yield, rounding); `reconcileOrderConsumption` deltas for every lifecycle row in §8; availability portions; WAC incl. negative on-hand; band and verdict for counts and receiving. These are the money-path specs.
- **client-core:** `formatQuantity` (kg/g trimming, pc, compound "2 cases + 3 pc"), entry parser (`9.855 kg` → 9,855 g), keys `inventory.list|stats|item|movements|usedIn`, `catalog.costing(id)`, `counts.*`, `variance(range)`. Invalidation: any movement → `inventory.*`, `catalog.items` (food cost, stock state); recipe save → `catalog.item(id)`, `inventory.usedIn`.
- **ui:** reuse Finance's `FigureStrip`, `PeriodStepper`, `BarList` (add negative values); add `QuantityInput` (value + unit select, 48 px), `UnitChip`, `ToleranceVerdict` (word + token), each with story, unit and axe test.
- **domain:** units and families, kinds, reason codes, tolerance defaults, movement kinds, error codes, nav/feature routes; a CI parity test that the API's unit and reason enums equal the domain's.
- **web lint/test:** no `reduce(` over quantities or money and no `Number(` on stock fields in `routes/**/inventory/**` and `lib/inventory/**`; no `isPending ||` chains across queries (grep test).

### 11.2 API
Each BE-INV row's spec. Concurrency specs on a real Postgres (the repo's spec harness): two POS orders taking the last 120 g at once → both succeed (D4), stock −120 g, state `out` once; two receives (BE-INV-01); count post vs sale. `tenant-isolation-auditor`, `money-path-reviewer` on every API diff.

### 11.3 E2E (Playwright, seeded users per role)
- Recipe: set Paneer Tikka 120 g (in g against a kg item) → food cost shows ₹45.60; Large ×1.5 + Extra cheese recipe; order on POS → item sheet movements show the exact grams with the order link.
- Lifecycle: cancel a pending line → returned; cancel a preparing line → wastage shows "Void after prep" with the order; complete → no movement; refund a bottle with Return to stock (B).
- Auto-86: stock 100 g → POS tile "Out · stock", confirm sells; QR tab shows Sold out and a stale cart gets the 409 message; receive → back without reload; manual sold-out survives.
- Roles: STAFF sees no cost columns and no Adjust; STAFF waste without reason blocked; ACCT reads variance, can't post.
- Count (B): STAFF blind count on a tablet viewport, manager review, outside line needs reason, post → stock equals counted.
- a11y: axe clean on every screen, sheet and dialog; count entry keyboard-only.

### 11.4 Screenshots: 375 × 812, 768 × 1024, 1024 × 768, 1280 × 800; light and dark each
Saved to `docs/frontend/design/screens/inventory/` by `apps/web/tests/screens/inventory.shots.ts` (same harness as finance, settings and tables).

| Shot | 375 | 768 | 1024 | 1280 |
|---|---|---|---|---|
| inv01 Stock list, manager: strip, tabs, Low/Out/Count needed rows | ✓ | ✓ | ✓ | ✓ |
| inv02 Stock list, STAFF (no cost columns) | ✓ | | ✓ | |
| inv03 Item sheet: on hand, units, yield, tolerance, used in, movements | ✓ | ✓ | | ✓ |
| inv04 Item form: kind, units list, yield, tolerance override; unit-family-locked error | ✓ | ✓ | | ✓ |
| inv05 Add stock / Log waste (reasons, below-zero refusal) / Adjust dialogs | ✓ | ✓ | | ✓ |
| inv06 Catalog item Recipe section: base rows, yield hint, sizes (scale/replace), add-on lines, live food cost | ✓ | ✓ | ✓ | ✓ |
| inv07 Catalog item, no recipe empty state + "Sold as a stock item" | ✓ | | | ✓ |
| inv08 Catalog list with Food cost column and No recipe filter | ✓ | ✓ | ✓ | ✓ |
| inv09 POS: "Out · stock" and "5 left" tiles, override confirm, option "Out" in picker | | ✓ | ✓ | ✓ |
| inv10 QR / online menu: sold out from stock; stale-cart 409 message | ✓ | ✓ | | |
| inv11 Counts list + Start count dialog | ✓ | | ✓ | ✓ |
| inv12 Count entry, blind, tablet (case + kg entry, progress) | | ✓ | ✓ | |
| inv13 Count review: within collapsed, outside with reasons, post confirm | ✓ | ✓ | ✓ | ✓ |
| inv14 Variance report: strip, diverging category bars, item table | ✓ | ✓ | ✓ | ✓ |
| inv15 Wastage log + Log waste | ✓ | | ✓ | ✓ |
| inv16 Purchase orders list, new PO, PO detail | ✓ | ✓ | | ✓ |
| inv17 Receive: within (closes), short (keep open / close short), over (reason), refused | | ✓ | ✓ | ✓ |
| inv18 Suppliers list + sheet | ✓ | | | ✓ |
| inv19 Prep list + Produce dialog with yield note | ✓ | ✓ | | ✓ |
| inv20 States: loading, error, forbidden, feature off, grace read-only, empty | ✓ | | | ✓ |

---

## 12. Sequencing with Finance (`feat/finance-api`)

Finance phase A (payments + drawer) and this phase A touch different services, but share these files; merge in this order or rebase carefully:

| Shared file / area | Finance | Inventory | Rule |
|---|---|---|---|
| `apps/api/src/modules/payment/payment.service.ts` refund paths (`processRefund`, `:918`) | A: BE-FIN-09, -10, -16, -24, -25 | B: BE-INV-19 refund restock | **Inventory touches it only in B, after Finance A merges.** |
| `apps/web/src/lib/orders/detail/RefundDialog.svelte` | reused, unchanged | B: "Return to stock" rows | After Finance A web. |
| `apps/api/src/modules/order/order.service.ts` | none planned (invoicedAt lives in payment.service, phase C) | A: `reconcileOrderConsumption` calls in create, accept, add, quantity, remove/cancel, status; remove completion deduction (`:2238-2255`) | Low conflict; tell Finance C to rebase on Inventory A if it adds order writes. |
| `apps/api/prisma/schema.prisma` + `prisma/migrations/` | A: drawer partial unique index; B: `recurringSourceId`; C: `Order.invoicedAt` | A: `inventory_core`; B: `inventory_counts`; C: `inventory_purchasing` | Textual conflicts only; whoever merges second re-stamps its migration folder after the other's and re-runs `generate` / `db execute` / `migrate resolve` locally. |
| `packages/domain/src/roles.ts` ACCOUNTANT array (`:323-336`) | A: BE-FIN-17 trims writes | A: adds `inventory:read`, `inventory:export` | Merge both edits; parity tests from both must pass. |
| `packages/domain/src/{nav,feature-registry,errors}.ts`, `packages/contract/src/schema.d.ts`, `packages/validation` generated | new routes, codes, regenerated contract | same | Regenerate contract/validation after rebasing; never hand-merge generated files. |
| `packages/ui` (`FigureStrip`, `PeriodStepper`, `LedgerTable`, `BarList`, evilcharts-sv dependency) | A web adds them | reuses them (B variance, A strip) | **Inventory A web stacks on Finance A web** for the strip, or adds `FigureStrip` itself if Finance A web hasn't merged (then Finance rebases onto it). |
| `src/lib/common/utils` date range helper (`parseFinanceRange`, BE-FIN-05) | A | B variance and wastage ranges reuse it | Inventory B after Finance A. |

### 12.1 Blockers
- **BE-INV-03, -04, -05, -07** block phase A's web PR (the recipe editor can't show a cost or move stock until units, option recipes, Decimal math and the line ledger exist).
- **BE-INV-08** blocks the POS/QR auto-86 screens.
- **BE-INV-01, -02** are security fixes and ship in A regardless of the PO UI (C).
- **BE-INV-13** blocks phase B; **BE-INV-18 (BE-21)** blocks phase C's PO and supplier screens.
