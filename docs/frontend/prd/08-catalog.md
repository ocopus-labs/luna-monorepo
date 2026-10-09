# PRD 08 — Catalog (menu, services, products)

- **Status:** Draft · **Owner:** product · **Last updated:** 2026-10-06
- **Scope:** parity with the current app plus every audit fix and launch decision. Planned features that don't exist yet are out of scope (see GAPS.md "Out of scope", including its 2026-10-06 update).
- **Builds on:** [00-foundations.md](00-foundations.md) for personas, roles, tenancy, errors, data-fetching, design system and shared packages. Don't restate those here; reference them by section. Shorthand used below: **F§2** roles & permissions, **F§4** capability map, **F§6** data fetching, **F§7** errors, **F§12** formatting/timezone, **F§13** design system.

## 1. Problem and goals

The catalog is the one list of everything a business sells: menu items for a restaurant, services for a salon/spa/clinic, products for retail/gym. At launch only the food types are offered (decision 2026-10-06: restaurant-only launch), so the catalog is a menu; the service and product shapes are deferred. Every order channel (POS, online, QR; appointment checkout post-launch) prices against it, so a catalog defect becomes a money defect. Today, creating a combo or service silently drops fields (CAT-03), a blank edit saves `price: null`, every modifier edit regenerates option ids and breaks open carts (BE-04), bulk price never works (FE-09), and a salon with inventory off sees an empty catalog.

| # | Goal (measurable at launch) |
|---|---|
| G1 | Every field the item form sends is present in the create **and** edit response (round-trip test per field, 0 dropped). |
| G2 | No catalog write ever stores a null or non-numeric price (validation tests on create, edit, bulk, import). |
| G3 | Editing a modifier group or item modifiers never invalidates an existing option id: a cart quoted before the edit quotes successfully after it. |
| G4 | A failure or `FEATURE_DISABLED` in any secondary call (inventory) never blanks the catalog list. |
| G5 | (Deferred at launch: restaurant-only.) Service verticals see their own vocabulary everywhere ("Services", never "Menu"). |

## 2. Personas and roles

> **VIEWER role removed (decision 2026-10-07).** The business `viewer` role no longer exists (existing members were migrated to `staff`). VIEWER columns, rows and criteria below are void; where a read-only rule also names ACCOUNTANT it still applies to ACCOUNTANT.

Personas per F§2. Backend roles (all routes under `business/:businessId/menu`; feature gate per CAT-FR-01):

| Capability | Backend `@BusinessRoles` | Rebuild UI |
|---|---|---|
| Read menu, items, categories, modifier groups, groups, POS layout, lookup | any member | every member with catalog access |
| Create/edit/delete items, categories, modifier groups, groups; reorder; seed; import; seed-template | SUPER_ADMIN, FRANCHISE_OWNER, BUSINESS_OWNER (`RESTAURANT_OWNER`), MANAGER (**MGR+**) | MGR+ only; read-only for STAFF, ACCOUNTANT |
| Toggle availability (86) of a single item | MGR+ today; STAFF+ via an availability-only permission (Q19, BE-CAT-03) | STAFF+ (MANAGER+ until BE-CAT-03 is deployed) |
| Bulk availability, bulk price | MGR+ | MGR+ |
| Publish | MGR+ | MGR+ |
| Save POS layout (`PUT pos-layout`) | MGR+ | MGR+ |
| Favorites (own list) | any member | any member who can open POS |
| Per-service commission override | RATE_ROLES only after SCH-06 lands (today any MGR+ via unvalidated spread) | **deferred at launch** (restaurant-only; CAT-FR-22): hidden for everyone |

Sources: [items](../current/pages/(protected)/[business]/[slug]/menu/items/page.md#access), [categories](../current/pages/(protected)/[business]/[slug]/menu/categories/page.md#access), [modifiers](../current/pages/(protected)/[business]/[slug]/menu/modifiers/page.md#access), [groups](../current/pages/(protected)/[business]/[slug]/menu/groups/page.md#access), [pos/new-order](../current/pages/(protected)/[business]/[slug]/pos/new-order/page.md) (Manage tabs, favorites). All gates resolve through `can(action)` from the capability map (F§4).

## 3. Scope

- **In:**
  - Items list and editor: [menu/items](../current/pages/(protected)/[business]/[slug]/menu/items/page.md) (also reached via `/menu`; the `/services` alias is deferred, CAT-FR-02).
  - Categories: [menu/categories](../current/pages/(protected)/[business]/[slug]/menu/categories/page.md).
  - Modifier-group library: [menu/modifiers](../current/pages/(protected)/[business]/[slug]/menu/modifiers/page.md) (conditional, CAT-FR-31).
  - POS quick groups: [menu/groups](../current/pages/(protected)/[business]/[slug]/menu/groups/page.md).
  - POS layout (tabs) editor and favorites (data and rules here; the POS surface is PRD 03).
  - Bulk price, bulk availability, import, publish, seed defaults.
  - Combos, tax/HSN fields and barcodes (launch scope, unchanged by the restaurant-only cut).
- **Out / non-goals:**
  - **Service-vertical catalog** (decision 2026-10-06: restaurant-only launch): the services vocabulary and per-vertical `catalogVocabulary` (CAT-FR-02, -03), the service booking fields `durationMinutes`, buffers, `eligibleStaffIds`, `requiresResource` and `eligibleResourceIds` (CAT-FR-17), the per-service commission override (CAT-FR-22) and the `services` gate slug (CAT-FR-01 gates on `menu` only). The launch business types (`restaurant`, `cafe`, `bar`, `food_truck`) are all food; the backend keeps every field and the any-of gate.
  - Concurrent-edit conflict detection (CAT-04 / `MENU-CATEGORIES-SA-03`, post-launch per GAPS §5).
  - Real draft/publish semantics (edits are live; CAT-40).
  - Category hierarchy, per-location price overrides, franchise menu push (PRD for franchise; BE-13).
  - Recipe deduction model changes (combo expansion, snapshotting; CAT-29) beyond what PRD 09 records.
  - POS cart re-resolution itself (PRD 03); this PRD guarantees the ids it relies on.
  - Non-GST tax regimes and non-INR currencies in the item editor: hidden at launch, code stays generic (FIX-LOG 2026-10-06, India-only launch; Q71).
  - Any catalog write for STAFF other than the single-item availability toggle (Q19).

## 4. User stories

- `CAT-US-01`: As a manager, I want to create a combo or a service once and have every field saved, so that it sells and books correctly.
- `CAT-US-02`: As a manager, I want to edit prices and modifiers without breaking orders already in progress.
- `CAT-US-03`: As a salon owner, I want the catalog to talk about services, durations, stylists and rooms, not dishes and kitchens. (Deferred at launch: restaurant-only.)
- `CAT-US-04`: As a manager, I want to change many prices or 86 many items in one action.
- `CAT-US-05`: As a manager, I want to import a catalog from a file and see which rows failed and why.
- `CAT-US-06`: As a manager, I want to order categories and POS tabs so the till matches how staff work.
- `CAT-US-07`: As staff, I want to see the catalog and keep personal favorites without being shown controls I can't use.
- `CAT-US-08`: As an owner, I want per-service commission overrides that only owners can set. (Deferred at launch: restaurant-only.)

## 5. Functional requirements

### 5.1 Gating, vocabulary and vertical shape

| ID | Requirement | Acceptance criteria (testable) | Traces to |
|---|---|---|---|
| `CAT-FR-01` | The catalog is gated on **`menu` only** at launch, resolved by the capability map (decision 2026-10-06: restaurant-only launch). The backend keeps its any-of `@RequireBusinessFeature('menu', 'services')` on menu routes (Q16), but the `services` slug is deferred: the capability map never resolves the catalog through it. (Post-launch, salon/spa/clinic gate on `services`.) | Given a restaurant with `menu` off, when any catalog route opens, then the feature-disabled state renders (no redirect loop, no list). Given a cafe with `menu` on, the catalog loads. Empty `enabledFeatures` = nothing enabled. A backend `FEATURE_DISABLED` on any menu call renders the same state. No launch surface reads or names the `services` slug (lint over `apps/web`). | FIX-LOG Decisions 2026-10-06 (menu gate); Q16; GAPS-36; cat X-10; F§4 |
| `CAT-FR-02` | **Deferred (decision 2026-10-06: restaurant-only launch).** One implementation for menu/services/products. Links come from `catalogPath()` in `packages/domain`; `/menu*` and `/services*` render the same pages. | At launch: the catalog uses the menu vocabulary for every launch business type ("Menu", "Item") and lives only under `/menu/*`; no `/services/*` link is rendered and `catalogVocabulary` returns the menu vocabulary. Post-launch: Salon nav links point to `/services/...`; restaurant to `/menu/...`; both URLs render identical data for the same business; there is one page component per screen. | items "Services alias"; SALON spec Phase 1; FIX-LOG 2026-10-06 (restaurant-only launch) |
| `CAT-FR-03` | **Deferred (decision 2026-10-06: restaurant-only launch).** All catalog copy (titles, nav, buttons, empty states, toasts, confirm dialogs) comes from `catalogVocabulary(businessType)`. | At launch: the catalog uses the menu vocabulary for every launch business type ("Menu", "Item") and lives only under `/menu/*`; no `/services/*` link is rendered and `catalogVocabulary` returns the menu vocabulary. Post-launch: Snapshot per type: salon shows "Services/Service", retail and gym "Products/Product", others "Items/Item"; the string "Menu" does not appear in a salon render. | `MENU-ITEMS-MF-11`, `MENU-CATEGORIES-MF-06`; GAPS-48; FIX-LOG 2026-10-06 (restaurant-only launch) |
| `CAT-FR-04` | Field sets by vertical: kitchen fields (`isVegetarian`, `isVegan`, `isGlutenFree`, `requiresKitchen`, `preparationTime`, spice levels, food cost) for food types, which at launch is every business type. The service fields (CAT-FR-17) are deferred (decision 2026-10-06: restaurant-only launch) and never rendered or sent at launch. Hidden fields are never sent. | Restaurant, cafe, bar and food-truck editors show the kitchen fields and no duration/buffers/staff/resource controls; the request body has no service-field keys. | SALON spec Phase 1; items "Service vertical" |
| `CAT-FR-05` | The inventory dependency never blanks the catalog. The ingredient picker loads separately, only when `inventory` is enabled and the role can read it; otherwise the recipe section is hidden. | With `inventory` off, the items page renders items and categories, no `GET /inventory` is made, and no recipe section shows. With `GET /inventory` returning 500, items render and the recipe section shows its own error with retry. | `MENU-ITEMS-MF-04`; GAPS-13, GAPS-36; cat X-01 |

### 5.2 Items list

| ID | Requirement | Acceptance criteria (testable) | Traces to |
|---|---|---|---|
| `CAT-FR-06` | Settled per-section loads (F§6): items, categories and inventory each render loading / error (retry) / forbidden / feature-disabled / empty / data independently. Seed prompts appear only after a **successful** load with zero categories. | Force `GET /menu/items` 500: error with retry, no "Use default categories". Force categories 500: items still render. | `MENU-ITEMS-MF-06`, `MENU-CATEGORIES-MF-01`; GAPS-13 |
| `CAT-FR-07` | Search, category filter and pagination run on the server and live in the URL (`?q=&categoryId=&page=&limit=`). | A matching item on page 2 is found by search; reload preserves filters; back/forward restores them. Name search needs BE-CAT-01 until then search is category + paging only, and the search box is hidden. | `MENU-ITEMS-MF-07`; GAPS-17; cat X-05 |
| `CAT-FR-08` | Write controls render only for MGR+ (§2), except the single-item availability toggle, which STAFF also get (CAT-FR-24, Q19). A 403 on any write is handled per F§7, not as a generic toast. | As STAFF: only the availability toggle; no add/edit/delete/bulk/import/publish controls. As ACCOUNTANT: no write controls; cards are read-only. As MANAGER: all shown. | `MENU-ITEMS-MF-05`, `MENU-CATEGORIES-MF-02`, `MENU-MODIFIERS-MF-05`, `MENU-GROUPS-MF-05`; GAPS-35 |
| `CAT-FR-09` | Card shows price (business currency, F§12: INR with `en-IN` grouping at launch), availability, category, and margin when food cost > 0. Currency never defaults to USD. The formatter stays currency-generic; other currencies are hidden at launch. | An INR business renders `₹1,23,456.50`; missing currency renders an error, not `$`. Unit test: the same formatter given a 0-decimal currency renders no decimals. | GAPS-45; items "Client state"; FIX-LOG 2026-10-06 (India-only launch) |

### 5.3 Item create and edit

| ID | Requirement | Acceptance criteria (testable) | Traces to |
|---|---|---|---|
| `CAT-FR-10` | One schema in `packages/validation` for create **and** edit, matching `CreateMenuItemDto`/`UpdateMenuItemDto`: name trimmed, non-empty; price required, finite number ≥ 0 with at most the currency's minor-unit decimals; category required. | Edit with a blank price or blank name: Save disabled with field errors; no request sent. `NaN`, `''`, `null` never serialised as a price. | `MENU-ITEMS-MF-02`; GAPS-41; cat X-06; BE-18 (`@IsNotEmpty` on update DTOs) |
| `CAT-FR-11` | Create round-trips every field the launch editor sends: `isCombo`, `comboComponents`, `taxCode`, `taxCategory`, `customTaxRate`, `barcode`, `barcodeFormat`, `isVegan`, `isGlutenFree`, `preparationTime`, `modifiers`, `ingredients`. (The service fields `durationMinutes`, `bufferBeforeMinutes`, `bufferAfterMinutes`, `eligibleStaffIds`, `requiresResource`, `eligibleResourceIds` join this list when CAT-FR-17 ships; deferred, restaurant-only launch.) The client compares the response with what it sent and reports any missing field as a failure, never success. | Contract test: create with every optional field set → response and `GET items/:id` contain all of them. With BE-18 not deployed, the UI shows "Saved, but these fields were not stored: …" as an error. | `MENU-ITEMS-MF-01`, `MENU-ITEMS-SA-02`, `-SA-03`; CAT-03; GAPS-42; BE-18 |
| `CAT-FR-12` | Edits send a diff: untouched fields are omitted, cleared optional fields are sent as `null`. Image has an explicit Remove. | Clearing `barcode` sends `barcode: null` and the response has no barcode; removing the image sends `image: null`; an untouched field is absent from the body. | `MENU-ITEMS-MF-08`; GAPS-42 |
| `CAT-FR-13` | Images are uploaded through the image endpoint (BE-CAT-02, Cloudinary) and stored as a URL; no base64 in item JSON. The client compresses to WebP with the long edge ≤ 1600 px before upload; files still over 5 MB after compression are refused with a message. | Given a 4 MB 4000 px JPEG, when it is attached, then one upload request carries a WebP ≤ 1600 px on the long edge and the item request carries only the returned URL. Given a file still > 5 MB after compression, the upload is refused with "Image must be under 5 MB" and no request is sent. Non-image types are refused client-side. | `MENU-ITEMS-MF-08`; Q18; FIX-LOG 2026-10-06 (Cloudinary, 5 MB, 1600 px WebP); BE-CAT-02 |
| `CAT-FR-14` | Duplicate copies exactly the source item (all fields except `id`, name + " (Copy)", barcode cleared) into a freshly reset form. | Duplicate an item with preparation time 15 after editing a combo: the form shows preparation time 15 and no combo state. | `MENU-ITEMS-MF-10` |
| `CAT-FR-15` | Per-item modifier editor for `modifiers.sizes[]`, `spiceLevels[]`, `addOns[]` (name 1–100, price ≥ 0) and `removals[]` (strings). Existing options are sent with their `id`; new options are sent without one and get a server id. The client never generates option ids. | Edit an item's "Large" price: the option keeps its id. Add an option: the response gives it a new id; no `crypto.randomUUID()` in catalog code (lint). | `MENU-ITEMS-SA-01`; BE-04; order-item contract "Option ids"; GAPS-25 |
| `CAT-FR-16` | **Stable option ids (BE high priority):** no catalog write may change an existing option id. This is a launch gate for this PRD. | E2E: quote a cart with item modifier and group options; edit the item and the group (rename, reprice, reorder, add an option); re-quote the same cart with the same ids → 200 (prices may differ; ids accepted). | BE-04; `MENU-MODIFIERS-MF-02`; FIX-LOG queue "Modifier option ids must be stable (high)"; order-item contract |
| `CAT-FR-17` | **Deferred (decision 2026-10-06: restaurant-only launch).** Service booking fields (service verticals): `durationMinutes` integer 1–1440 (required for the item to be bookable); buffers integers ≥ 0 with duration + buffers ≤ 1440; `eligibleStaffIds` picker of **active** team members (empty = anyone); `requiresResource` explicit toggle, default off; when on, `eligibleResourceIds` picker of active resources (empty = any active resource) and a link to Resources. | At launch: the item editor renders no duration, buffer, eligible-staff, `requiresResource` or eligible-resource control, and create/edit request bodies contain none of those keys. Post-launch: A service saved with requiresResource on and two rooms round-trips both; the booking for it is assigned one of those rooms (APT-FR-11). Duration 0 shows "not bookable" on the card. | `APPOINTMENTS-RESOURCES-SA-01`, `APPOINTMENTS-SA-02`, `MENU-ITEMS-SA-02`; BE-18 (validate `requiresResource`/`eligibleResourceIds`); FIX-LOG 2026-10-06 (restaurant-only launch) |
| `CAT-FR-18` | Tax fields `taxCode` (labelled "HSN/SAC code" at launch), `taxCategory`, `customTaxRate` (0–100); the editor shows the GST "rate in effect" (GST regime, else `settings.taxRate`, else custom) and never computes the CGST/SGST/IGST split itself. Only the GST regime is offered at launch; the fields stay regime-generic in code. | Item with `customTaxRate: 28` created → a quote for it uses 28% GST, split by the server (money-path test, server side). The editor shows no VAT or sales-tax wording. | `MENU-ITEMS-SA-03`; CAT-03; GAPS-32; FIX-LOG Decisions 2026-10-06 (one tax-rate source; India-only launch) |
| `CAT-FR-19` | Barcode: optional, unique within the business. The editor checks `GET /menu/lookup?barcode=` before save and warns on a duplicate; a server 409 (after CAT-33) is shown verbatim. | Saving a barcode used by another item shows "Already used by <item>" and doesn't save. | CAT-33 |
| `CAT-FR-20` | **Recipe section** on the item editor (amended 2026-10-09, inventory-brief §5.2, D6, D7), shown only with the `inventory` feature on: **base recipe** rows `[qty] [unit] [ingredient]` (unit picker offers the ingredient's family and its own units; server-searched ingredient picker, no cap); per-line **yield** (the ingredient's, or an override: "100 g usable · 111 g from stock"); **sizes** scale the base (×1.5) or replace it with their own rows; **add-ons** add lines; library modifier-group options are edited in the group editor and apply to every item using the group; **live food cost and margin from the server** (`GET …/menu/items/:id/costing`), never a client sum; "Stop selling when out" switch. Saved with `PUT …/menu/items/:id/recipe`. STAFF see the recipe without costs. No recipe → "Sales of this item won't use stock". | 120 g of a kg-stocked ingredient shows ₹45.60 at ₹380/kg; "50 ml" on a weight item marks the unit (422 `UNIT_INCOMPATIBLE`); the list shows a Food cost column and a "No recipe" filter; with the feature off none of it renders. | CAT-05, CAT-29 (BE-INV-03, -04, -09); inventory-brief §5.2 |
| `CAT-FR-21` | Combo editor: components from a paged, searchable catalog picker; quantity integer ≥ 1; an item can't contain itself; deleted components are flagged and must be removed before save. | Adding the combo to itself is refused; a component deleted elsewhere shows "Deleted item" and blocks save. | items "Combo"; CAT-32 |
| `CAT-FR-22` | **Deferred (decision 2026-10-06: restaurant-only launch).** Per-service commission override (`commissionType` `percentage`/`flat`/`null`, value ≥ 0, ≤ 2 dp, percentage ≤ 100) shown only to RATE_ROLES, and only once SCH-06 adds validated, role-gated fields. Precedence copy: "service rate overrides the staff rate; 0 means earns nothing". | At launch: no commission section in the item editor for any role, and no `commissionType` key in any catalog request. Post-launch: As MANAGER the section is absent. As owner, 150% is refused client-side. Before SCH-06 is deployed, the section is hidden for everyone. | SCH-06; PRD 11 `TEAM-FR-50`; SALON spec Phase 4; FIX-LOG 2026-10-06 (restaurant-only launch) |
| `CAT-FR-23` | Delete item: confirm dialog names where it is referenced (groups, combos, POS tabs, favorites); after delete those references are gone (CAT-32) or, until then, rendered as orphans by CAT-FR-34/36. | Delete an item that's in a group: the confirm lists the group; after delete, the group editor shows it as "Deleted" and drops it on save. | CAT-32; `MENU-GROUPS-MF-02` |
| `CAT-FR-24` | Toggle availability (86) of one item: STAFF+ via the availability-only permission (Q19, BE-CAT-03; MANAGER+ until it is deployed); optimistic with rollback; the card reflects the server response. No other write is opened to STAFF. | Given STAFF with BE-CAT-03 deployed, when they toggle an item, then `POST items/:itemId/toggle-availability` returns 200 and the card updates; STAFF still see no edit/bulk controls. Toggle with the server returning 403: the switch returns to its prior state and the F§7 message shows. | items "Toggle availability"; Q19; BE-CAT-03 |

### 5.4 Bulk, import, publish

| ID | Requirement | Acceptance criteria (testable) | Traces to |
|---|---|---|---|
| `CAT-FR-25` | Bulk price: select items (across pages, by filter), set a new price per row or apply a % change; rounding to the currency minor unit, floor 0; preview old → new; send only changed rows. Hidden by the capability map until BE-17 is deployed. | 10% on ₹99 → ₹108.90; rounding uses the currency minor unit (unit-tested with a 0-decimal currency, since the code stays generic); one request with only changed rows; success updates the list from the response. | `MENU-ITEMS-MF-03`; FE-09; BE-17 |
| `CAT-FR-26` | Bulk availability: select items, set available/unavailable in one `POST items/bulk-availability`. | 20 items 86'd in one request; list reflects the response. Server validation per CAT-25. | `MENU-ITEMS-SA-05`; CAT-25 |
| `CAT-FR-27` | Import from CSV on the catalog page (MGR+): template download; client validates every row with the CAT-FR-10 schema before sending; ≤ 1000 rows; per-row error report; categories matched by name. | A file with one negative price shows "row 7: price must be ≥ 0" and sends nothing until fixed or that row is excluded. Server 400 per-row messages are shown. | `MENU-ITEMS-SA-07`; CAT-25 |
| `CAT-FR-28` | Publish: MGR+; shows `menuVersion` and `lastPublished`; copy states edits are already live and publish notifies open tills; one in-flight request. | Double-click sends one request; version increments in the UI from the response; a 500 (CAT-26 overflow) shows the error, not success. | `MENU-ITEMS-SA-06`; CAT-26, CAT-40 |
| `CAT-FR-29` | Seed defaults (`seed-categories`) offered only per CAT-FR-06; a 400 "already exists" refreshes the list. | Seed with existing categories → list refreshes and the prompt disappears. | `MENU-CATEGORIES-MF-01` |

### 5.5 Categories

| ID | Requirement | Acceptance criteria (testable) | Traces to |
|---|---|---|---|
| `CAT-FR-30` | Create/edit with the same schema: name trimmed 1–50, description ≤ 200, `requiresKitchen` (food types only), `isActive`, optional image (CAT-FR-13 rules). | Blank name on edit is refused client-side. | `MENU-CATEGORIES-MF-03`, `-SA-02` |
| `CAT-FR-31` | Delete shows the item count; with items > 0 delete is disabled and "Move items to…" moves them (item edits) first. | Category with 3 items: delete disabled, tooltip names the count; after moving, delete enabled. | `MENU-CATEGORIES-MF-04` |
| `CAT-FR-32` | Reorder by drag and by keyboard (move up/down) → `POST categories/reorder {categoryIds}`; this order drives POS tabs. No drag handle without working reorder. | Keyboard-only reorder persists after reload; POS tab order matches. | `MENU-CATEGORIES-SA-01`, `-MF-05` |

### 5.6 Modifier groups, quick groups, POS layout, favorites

| ID | Requirement | Acceptance criteria (testable) | Traces to |
|---|---|---|---|
| `CAT-FR-33` | The modifier-group library ships at launch together with the item ↔ group link (BE-43, in launch scope per Q17): items can attach groups, and POS/storefront show attached groups. BE-43 is a launch dependency; the capability map hides the page only where it is not deployed. | Given BE-43 deployed, the Modifiers nav item is shown to MGR+; attaching "Extra sauce" to an item shows it in POS customisation and on the storefront item sheet. Given BE-43 not deployed (pre-release environments), no Modifiers nav item. | `MENU-MODIFIERS-MF-01`, `-SA-01`, `MENU-ITEMS-SA-04`; CAT-32; BE-43; Q17 |
| `CAT-FR-34` | Group editor: name 1–100; ≥ 1 option; option name 1–100, price ≥ 0; `required`, `multiSelect`, `minSelections`/`maxSelections` (0 ≤ min ≤ max ≤ option count; required ⇒ min ≥ 1); at most one `isDefault` when single-select; option and group order. Options keep ids per CAT-FR-15/16. | min 3 with 2 options is refused; two defaults on single-select refused; reorder persists. | `MENU-MODIFIERS-MF-06`, `-MF-07`, `-SA-02` |
| `CAT-FR-35` | Quick groups: name, description, colour from the categorical palette (F§13; stored hex validated), icon, `sortOrder`, `isActive`, items via a paged searchable picker. Selected items always show, with "Unavailable" or "Deleted" markers; deleted ids are dropped on save. | An unavailable item already in a group is visible and removable; a deleted id shows "Deleted item" and is absent from the saved `itemIds`. | `MENU-GROUPS-MF-01`, `-MF-02`, `-MF-06`, `-MF-07`, `-SA-01` |
| `CAT-FR-36` | POS layout (tabs: order, visibility, which categories/groups) editable by MGR+ from the catalog and from POS, via `GET`/`PUT pos-layout`. Tabs referencing missing categories/groups are flagged and dropped on save. | Save from POS and reload the catalog editor → same layout; a deleted group's tab shows as missing. | POS `ManageTabsDialog`; groups "POS tab order"; CAT-01 (fixed), CAT-32 |
| `CAT-FR-37` | Favorites are per user: add/remove with optimistic update, rollback **with** a visible error, state taken from the mutation response, never undone by a cached read. Favorites of deleted items are not shown. | Toggle then reload within 30 s → toggle persists. 404 on add (deleted item) rolls back with a message. | `POS-NEW-ORDER-MF-20`; CAT-32 |

### 5.7 Freshness and errors

| ID | Requirement | Acceptance criteria (testable) | Traces to |
|---|---|---|---|
| `CAT-FR-38` | Every catalog mutation applies its response locally and invalidates the catalog query keys, the POS menu query and storefront menu queries (F§6); no shared GET cache or server TTL can resurrect old data. | Create a modifier group → it stays visible after the follow-up refetch (no appear-then-vanish); POS shows the new price without a reload. | `MENU-MODIFIERS-MF-03`, `MENU-GROUPS-MF-03`, `MENU-ITEMS-MF-09`; GAPS-15, GAPS-16; BE-46 |
| `CAT-FR-39` | Server 400/409 messages are shown verbatim per field or in the dialog (e.g. "Cannot delete category with N items"); codes per §7. Dialogs stay open on failure with input intact. | Force a 400 on save: dialog stays open, message visible, fields unchanged. | cat X-03; GAPS-19, GAPS-22 |

## 6. Data and contracts

**Endpoints** (prefix `/api/v1/business/:businessId/menu`):

| Method + path | Use | Notes |
|---|---|---|
| `GET /` | menu, `menuVersion`, `lastPublished` | full menu: POS/storefront only, not pickers |
| `GET items?limit&offset&categoryId[&q]` · `GET items/:itemId` | list, detail | `q` = BE-CAT-01 |
| `POST items` · `PATCH items/:itemId` · `DELETE items/:itemId` | write | BE-18 |
| `POST items/:itemId/toggle-availability` · `POST items/bulk-availability` | 86 | CAT-25 |
| `PATCH items/bulk-price` | bulk price | BE-17 |
| `GET lookup?barcode=` | barcode check | |
| `GET/POST categories` · `GET/PATCH/DELETE categories/:id` · `POST categories/reorder` · `POST seed-categories` | categories | |
| `GET/POST modifier-groups` · `GET/PATCH/DELETE modifier-groups/:id` | library | BE-04, BE-43 |
| `GET/POST groups` · `PATCH/DELETE groups/:id` | quick groups | |
| `GET/PUT pos-layout` | tabs | |
| `GET favorites` · `POST favorites {menuItemId}` · `DELETE favorites/:menuItemId` | favorites | |
| `POST import` · `POST seed-template` · `POST publish` | bulk | CAT-25, CAT-26 |
| `GET /business/:id/inventory?active=true` (paged, searchable) | ingredient picker | PRD 09; only per CAT-FR-05 |
| `GET /business/:id/team?status=active` · `GET /business/:id/resources` | service pickers | PRD 11/12; deferred at launch (CAT-FR-17) |

- **`packages/contract`:** `MenuItem` (all CAT-FR-11 fields), `ModifierOption {id, name, price, isDefault?}`, `ItemModifiers`, `ModifierGroup`, `Category`, `QuickGroup`, `PosLayout`, `Favorite`, request types `CreateMenuItemRequest`, `UpdateMenuItemRequest` (diff, nullable optionals), `BulkPriceRequest`, `BulkAvailabilityRequest`, `ImportRequest`. Option id type is shared with the order-item contract.
- **`packages/domain`:** `catalogVocabulary`, `catalogPath`, `catalogFeatureSlug(businessType)`, `isServiceVertical` (kept generic; at launch every launch type resolves to the menu vocabulary, `/menu` and `menu`), field-set-by-vertical map, default category templates (from `config/default-categories.ts`), barcode formats.
- **`packages/validation`:** `menuItemSchema` (create = edit with required keys), `categorySchema`, `modifierGroupSchema`, `quickGroupSchema`, `importRowSchema`, money (minor-unit-aware), duration/buffer rules.
- **`packages/client-core`:** query keys `catalog.items(filters)`, `catalog.categories`, `catalog.modifierGroups`, `catalog.groups`, `catalog.posLayout`, `catalog.favorites(user)`, `catalog.menu` (POS); every mutation lists the keys it invalidates. No persistence of catalog data beyond what PRD 03 needs for offline POS (scoped per user + business, cleared on logout, GAPS-06/51).
- **Realtime:** `menu:published` on the business room after publish (consumed by POS, PRD 03). Other edits emit nothing today (CAT-40); POS freshness relies on CAT-FR-38 and focus refetch.

## 7. States and errors

| Screen | loading | empty | error (retry) | forbidden | feature-disabled | grace read-only | offline |
|---|---|---|---|---|---|---|---|
| Items | Skeleton/Shimmer mirroring cards | "No {items} yet" + Add/Seed (MGR+) | per section | read-only, no writes | per CAT-FR-01 | list readable, writes disabled with billing link | cached last list read-only, writes disabled |
| Categories, Groups, Modifiers, POS layout | same | same | same | same | same | same | same |
| Editors/dialogs | — | — | inline, dialog stays open | not openable | — | not openable | Save disabled |

| Code / status | Behaviour |
|---|---|
| `FEATURE_DISABLED` | feature-disabled state (owners get an "enable in Settings → Features" link) |
| `FEATURE_GRACE_READONLY` | read-only banner, writes disabled |
| codeless 403 | treat as role required (F§7, GAPS-20) |
| 400 validation | field-level server message |
| 400 "Cannot delete category with N items" | show count, offer Move items |
| 400 seed when categories exist | refresh list |
| 409 duplicate barcode (CAT-33) | inline on barcode |
| `RATE_LIMITED` / 429 | retry-after, resubmit disabled (GAPS-21) |
| `BUSINESS_SUSPENDED` | shell state (F§7) |

## 8. Non-functional requirements

- **Performance:** items list first page ≤ 1 s p75 on 4G for 500 items; pickers page at ≤ 50 and search server-side; no screen loads the full `GET /menu` except POS/storefront.
- **Accessibility:** reorder (categories, options, tabs) has a keyboard path; switches have labels; dialogs trap focus and return it; touch targets ≥ 44 px (F§13).
- **Security/tenancy:** only ids from this business's own lists are sent (items, inventory; staff and resources post-launch); role gates from F§4.
- **Money:** client never computes tax or totals; prices are entered and displayed via the currency formatter (F§12).
- **Audit:** backend audit rows exist per write; UI needs nothing extra.
- **i18n:** English only; vocabulary strings centralised.

## 9. Edge cases

1. Item edited while a POS cart holds it: ids stay valid (CAT-FR-16); a changed price surfaces in PRD 03 re-resolution.
2. Option removed from a group: carts holding it get the readable 400 from the order contract; the catalog warns "N open carts may use this option" only if the POS exposes that (not required).
3. (Post-launch, CAT-FR-17) Service with `requiresResource` on and no active resources: save allowed with a warning "No room can take this service; it can't be booked".
4. (Post-launch, CAT-FR-17) Eligible staff member later suspended or removed: picker shows them as "Inactive" and save drops them.
5. Category deactivated with active items: items hidden from POS/storefront; the catalog marks them "category inactive".
6. Import with a category name that doesn't exist: row error, or "create missing categories" checkbox (creates them first).
7. Bulk price across currencies: impossible (one currency per business); still rounds per currency minor unit.
8. Two managers edit the same section: last-writer-wins (CAT-04); out of scope, documented.
9. `menuVersion` at 99.99: publish 500 until CAT-26; error shown, not success.
10. (Post-launch) Salon business with `menu` toggled on by mistake: gate still reads `services` for salon. At launch no business type resolves through `services`.

## 10. Changes vs. today

| Today (cite current doc / MF ID) | Rebuild | Why |
|---|---|---|
| Create drops combo/service/tax/barcode fields (`MENU-ITEMS-MF-01`) | Round-trip check, failure if missing (CAT-FR-11) | CAT-03 |
| Blank edit saves `price: null` (`MENU-ITEMS-MF-02`) | Shared schema (CAT-FR-10) | Money integrity |
| Option ids regenerate on edit (`MENU-MODIFIERS-MF-02`) | Ids preserved, launch gate (CAT-FR-16) | Order contract rejects unknown ids |
| Bulk price always 404/shadowed (`MENU-ITEMS-MF-03`) | Shipped once BE-17 lands (CAT-FR-25) | FE-09 |
| Inventory 403 blanks catalog (`MENU-ITEMS-MF-04`) | Independent, conditional load (CAT-FR-05) | Businesses without `inventory` |
| Frontend-only menu gate | Backend any-of `@RequireBusinessFeature('menu', 'services')` + capability map on `menu` only at launch (CAT-FR-01) | Decision 2026-10-06; Q16; restaurant-only launch |
| STAFF can't 86 an item | STAFF toggle availability only (CAT-FR-24) | Q19 |
| STAFF see writes (`-MF-05`, categories/modifiers/groups MF) | MGR+ only (CAT-FR-08) | Backend roles |
| No per-item modifier editor (`MENU-ITEMS-SA-01`) | Editor with stable ids (CAT-FR-15) | Only modifiers POS reads |
| Dead modifier library (`MENU-MODIFIERS-MF-01`) | Ships only with BE-43 (CAT-FR-33) | No dead editor |
| No `requiresResource` UI (`APPOINTMENTS-RESOURCES-SA-01`) | Toggle + resource picker (CAT-FR-17); deferred at launch | Auto-assignment never happened |
| Page-only search (`MENU-ITEMS-MF-07`) | Server search/filter (CAT-FR-07) | GAPS-17 |
| Reorder handle without reorder (`MENU-CATEGORIES-MF-05`) | Working reorder (CAT-FR-32) | |
| Base64 images in JSON, can't remove (`MENU-ITEMS-MF-08`) | Cloudinary upload, 1600 px WebP, 5 MB cap, explicit remove (CAT-FR-12/13) | 5 MB body limit; Q18 |
| "Menu Management" for salons (`MENU-ITEMS-MF-11`) | Vocabulary everywhere (CAT-FR-03); deferred at launch (no salons) | |
| No publish/import/bulk-availability UI (`-SA-05..07`) | CAT-FR-26..28 | Existing endpoints |
| Favorites undone by cache (`POS-NEW-ORDER-MF-20`) | Response-driven (CAT-FR-37) | |

## 11. Dependencies and open questions

- **Backend dependencies:**

| ID | Status | Needed for |
|---|---|---|
| BE-04 stable modifier option ids | queued, **high, launch gate** | CAT-FR-15/16/34 |
| BE-17 bulk-price route shadowed | queued | CAT-FR-25 |
| BE-18 `createItem` keeps all fields (CAT-03); validate `requiresResource`/`eligibleResourceIds` (frontend use deferred); `@IsNotEmpty`/reject null price on update | queued | CAT-FR-10/11 (CAT-FR-17 deferred) |
| BE-43 item ↔ modifier-group link (CAT-32) | queued, **in launch scope (Q17)** | CAT-FR-33 |
| Menu any-of `@RequireBusinessFeature('menu', 'services')` | decided (Q16), not yet built; the frontend gates on `menu` only at launch | CAT-FR-01 |
| SCH-06 validated, RATE_ROLES-gated commission fields on menu DTOs; global `whitelist` on menu controller | queued (Scheduling batch); frontend use deferred | CAT-FR-22 (deferred) |
| CAT-05 recipe unit conversion | **done** in inventory phase A (BE-INV-03, 2026-10-09) | CAT-FR-20 (unit lock dropped) |
| CAT-25 validated bulk/import/seed DTOs, single write | queued | CAT-FR-26/27 |
| CAT-26 `menuVersion` overflow | queued | CAT-FR-28 |
| CAT-32 clean favorites/groups/layout/combos on item delete; validate favorite `menuItemId` | queued | CAT-FR-23/35/36/37 |
| CAT-33 unique barcode per tenant | queued | CAT-FR-19 |
| BE-46 bust `@HttpCacheTTL` on writes (modifier groups 60 s, categories 60 s) | not queued | CAT-FR-38 |
| **BE-CAT-01** (proposed) `q` name search on `GET menu/items` | not queued | CAT-FR-07 |
| **BE-CAT-02** (proposed) image upload endpoint (Cloudinary, 5 MB limit) returning a URL | not queued; provider and limits decided (Q18) | CAT-FR-13; profile photo (Q70) |
| **BE-CAT-03** (proposed) availability-only permission letting STAFF call `toggle-availability` | not queued; decided (Q19) | CAT-FR-24 |

**Open questions:** none; all resolved (see [OPEN-QUESTIONS.md](OPEN-QUESTIONS.md)).
- Resolved: Q16 → accept either slug, an any-of `@RequireBusinessFeature('menu', 'services')` (CAT-FR-01). At launch the frontend gates on `menu` only (restaurant-only launch).
- Resolved: Q17 → BE-43 is in launch scope; the modifier library ships (CAT-FR-33).
- Resolved: Q18 → Cloudinary, 5 MB limit, compressed client-side to a 1600 px WebP (CAT-FR-13).
- Resolved: Q19 → STAFF can 86 items via an availability-only permission; other catalog writes stay MANAGER+ (CAT-FR-08, CAT-FR-24, BE-CAT-03).

## 12. Release criteria

- [ ] Contract test: every CAT-FR-11 field round-trips on create and edit (BE-18 deployed).
- [ ] E2E CAT-FR-16: cart quoted before and after editing item modifiers and a group → both 200.
- [ ] Validation tests: blank/NaN/negative price refused on create, edit, bulk, import (client and server).
- [ ] Cafe with `inventory` off: catalog renders, no `/inventory` request (CAT-FR-05).
- [ ] Role matrix e2e: STAFF see only the availability toggle, VIEWER and ACCOUNTANT see no writes; MANAGER sees all; no commission section for any role (CAT-FR-22 deferred).
- [ ] Feature gate: `menu` off → feature-disabled state, backend 403 `FEATURE_DISABLED` handled.
- [ ] Restaurant-only launch: restaurant, cafe, bar and food-truck snapshots show the menu vocabulary and kitchen fields; no service field, `/services` link or commission control renders; create/edit bodies carry no service-field keys.
- [ ] Bulk price e2e (after BE-17) with rounding in INR; formatter unit test with a 0-decimal currency.
- [ ] STAFF can toggle one item's availability and sees no other write (BE-CAT-03); image upload sends a ≤ 1600 px WebP and refuses > 5 MB.
- [ ] Freshness: create/edit modifier group and quick group → no revert after refetch.
- [ ] a11y: keyboard reorder for categories and options; axe clean on items and editor dialogs.
