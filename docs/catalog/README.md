# Relational catalog

The catalog moved from one JSON document per business
(`menu_items.categories`, the `MenuData` blob) to rows. The plan, its
decisions and the PR sequence are in the foundations plan §3
(`tmp-inv/foundations-plan.md`, CAT-1 … CAT-10; not in this repo).

**Status: CAT-7a.** The rows are the **only** source of truth. Nothing
writes or reads the JSON any more: the column is renamed
`menu_items.categories_retired` (nullable, kept only for the rollback),
the `CATALOG_READS=json` kill switch and the stale-rows fallback are gone,
the backfill refuses to run and the parity tool is rows-only (below,
"CAT-7a"). **CAT-7b** (drop the column) is a one-way door: it needs the
user's OK after at least 2 weeks of soak with no rollback.

HQ writes the brand catalog and outlets override it (below, "Brand catalog
API"); HQ can adopt an outlet's own item into a brand item, outlets lay out
brand categories on their POS, and the old franchise menu push routes mean
"link to brand" (below, "CAT-8b"). Reads and the price book serve each
business's **effective catalog** (own ∪ brand, outlet overrides applied;
below). Every catalog write goes to the rows (`CatalogRepository`, below).
Every reader reads the rows: the core reads (`GET …/menu`, items,
barcode/SKU, order pricing, appointments, kitchen stations, MCP; CAT-4),
the guest, storefront, customer, review, search and translation reads
(CAT-5) and the reporting, inventory, admin and seed paths (CAT-6, below).
Until CAT-7a the writer also regenerated `menu_items.categories` as a
**compat copy** for the stale-rows / kill-switch fallback, the self-heal
and the backfill/parity tools.

## Scope: branch = business, brand = franchise

- A **catalog** is owned by exactly one business (local) or one franchise
  (brand): `CHECK (num_nonnulls(business_id, franchise_id) = 1)`, one catalog
  per business and per franchise (UNIQUE).
- A business's **effective catalog** is its own catalog plus its franchise's
  brand catalog, with that business's **outlet overrides** applied (LOC-1,
  below). A single-outlet business has one catalog and no overrides, and its
  reads and price book are byte-identical to before LOC-1.
- Membership is `businesses.franchise_id` (company and franchisee outlets
  alike). A brand catalog's prices are in its `catalogs.currency` (required
  on brand catalogs): it is in an outlet's scope only while the outlet's
  currency is the same, so a brand price is never charged in another
  currency; an outlet's currency change bumps its revision. LOC-1 also adds franchise-plan F2's `franchise_relation`
  (`company` | `franchisee`), `hq_access` (`console` | `manager`) and
  `franchise_joined_at` (NULL outside a franchise), with F2's names and
  backfill, so F2 skips them.
- The brand catalog carries the override policy: `price_policy`
  (`free` | `band` ± `price_band_pct` % | `locked`) and `locked_fields`.

## Tables (migration `20261213100000_catalog_rows`)

Ids are unique only within a catalog (option ids can be client-supplied, the
old franchise sync copied ids), so keys are composite. Money is
`numeric(14,4)`.

| Table | Key | What |
|---|---|---|
| `catalogs` | `id` | owner (business XOR franchise), price policy |
| `catalog_categories` | `(catalog_id, id)` | categories, `translations jsonb`, `requires_kitchen` |
| `catalog_items` | `(catalog_id, id)` | items; FK to its category; `archived_at` (delete = archive); partial UNIQUE live `barcode` and `sku` per catalog |
| `catalog_item_food` | `(catalog_id, item_id)` | restaurant pack: veg flags, prep time, food cost, `preparation[]`, `removals[]` |
| `catalog_item_service` | `(catalog_id, item_id)` | salon pack: duration, buffers, resource need, commission |
| `catalog_item_service_staff` | `(business_id, catalog_id, item_id, business_user_id)` | outlet-scoped: who performs a service; composite FK `(business_user_id, business_id)` → `business_users(id, business_id)`, so the member must be the row's business's |
| `catalog_item_service_resources` | `(business_id, catalog_id, item_id, resource_id)` | outlet-scoped: which chairs/rooms; composite FK `(resource_id, business_id)` → `resources(id, business_id)` |
| `catalog_combo_components` | `(catalog_id, combo_item_id, position)` | combo parts |
| `catalog_option_groups` | `(catalog_id, id)` | library groups (`owner_item_id` NULL) and inline lists (`owner_item_id` + `legacy_slot` sizes/spiceLevels/addOns, id `inl:<itemId>:<slot>`) |
| `catalog_options` | `(catalog_id, id)` | options of a group |
| `catalog_item_option_groups` | `(catalog_id, item_id, group_id)` | library groups attached to an item |
| `catalog_groups` / `catalog_group_items` | `(catalog_id, id)` / `(catalog_id, group_id, item_id)` | MenuGroups ("Specials") |
| `catalog_pos_tabs` | `(business_id, id)` | the outlet's POS layout; `catalog_id` + `reference_id` name the category/group (ids are per catalog) |
| `catalog_outlet_overrides` | `(business_id, catalog_id, target_kind, target_id)` | an outlet's price / availability / hidden / sort for an item, option or variant |
| `catalog_codes` | `(scope_key, kind, code)` | SKU/barcode registry; `scope_key` `f:<franchiseId>` (brand) or `b:<businessId>` (local) |
| `catalog_backfill_leftovers` | `id` | audit only: blob fields CAT-2 did not carry over |
| `catalog_item_aliases` | `(business_id, alias_id)` | CAT-8b (migration `20261215100000_cat8b_item_aliases`): an outlet's adopted local item id → `(catalog_id, item_id)` of the brand item; FK to `catalog_items`; tenant model |

`menu_items` stays the per-business **catalog head** (revision counter,
price-book anchor) and gains `catalog_id` and `rows_revision` (the revision
the rows reflect, §3.5). Since CAT-7a it is the Prisma model `CatalogHead`
(`@@map("menu_items")`), one row per business (`UNIQUE(business_id)`,
`menu_items_business_id_key`), and carries no menu: `categories_retired`
is the retired JSON, never read or written.

Later PRs add variants (`catalog_variants`, `catalog_item_axes`,
`catalog_variant_values`, CAT-9).

SQL-only (not in `schema.prisma`; `prisma migrate diff` ignores both, so the
drift check is unaffected): the CHECK constraints (owner, price policy/band,
legacy slot, POS tab type, override target kind, code kind/target/scope
format) and the three partial UNIQUE indexes.

## Tenant isolation

- Rows that carry `business_id` (service staff/resources, POS tabs, outlet
  overrides, backfill leftovers) are in the tenant extension's
  `TENANT_MODELS`.
- Rows keyed only by `catalog_id` are **not**: a brand catalog is shared by
  its member businesses, and injecting `business_id` would hide it. Every
  statement over them must start with the `catalog_scope` CTE from
  `apps/api/src/modules/catalog/catalog-scope.ts`
  (`withCatalogScope(businessId, sql)`), which costs no extra round trip;
  repository specs assert `isCatalogScoped(sql)` on every query.
- Brand-catalog writes go only through franchise HQ routes
  (`/franchise/:franchiseId/catalog/…`, `validateFranchiseAccess` first;
  CAT-8a) and the **brand write scope**: `withCatalogWriteScope({ franchiseId })`
  is the same `catalog_write_scope` CTE over `catalogs.franchise_id`, so the
  CAT-3 row statements write a brand catalog and nothing else
  (`isBrandWriteScoped`); a business write scope never contains a brand
  catalog and the reverse. `hqScope` (franchise-plan F5) doesn't exist yet;
  brand writes read no outlet data.

### Tenant-audit prerequisites (closed in CAT-3)

- **Separate read and write scopes.** `catalog_scope` (local + brand) is the
  *read* scope; writes use `catalog_write_scope` (`withCatalogWriteScope`,
  the business's own catalog only, never a brand one). The writer reads its
  rows through the write scope too, so a member outlet's edit of a brand item
  is a 404 and `applyRowDiff` refuses rows naming another catalog.
- **The catalog_id-keyed model delegates are guarded** by an ESLint rule
  (`apps/api/eslint.config.mjs`, `no-restricted-syntax`): outside
  `src/modules/catalog`, no `prisma|tx|db.catalogItem…` delegate and no
  `include`/`select` traversal into `catalog` (or from outlet rows into
  `item`/`catalog`). Tests may still build fixtures with them.
- **`catalog_id` on outlet rows is checked in the writing transaction:**
  every written row must name the business's own catalog and (outlet rows)
  the session's business (`assertRowsBelong`); a head row naming another
  catalog is never trusted (the rows are rebuilt into the own catalog and the
  head repointed).
- **`catalog_codes.scope_key` is derived in SQL from the catalog's owner**
  (`b:<businessId>` / `f:<franchiseId>`), never taken from the row or input.
- **`--purge` is guarded** now that rows are the truth: it needs
  `--confirm-purge`, locks the heads, and refuses (deleting nothing) when any
  targeted business's JSON doesn't match its rows.
- Override writes go through `CatalogRepository.writeOverrideInTx` only: the
  target must be in the business's **read** scope (its own or its brand's
  catalog; `INSERT … SELECT … JOIN catalog_scope`), and the outlet's
  revision is bumped in the same transaction (LOC-1). CAT-8a adds the route
  and the price policy (below).

## Writes (CAT-3)

`apps/api/src/modules/catalog/catalog.repository.ts`, used by every
`MenuService` write (categories, items, modifier groups, quick groups,
attach/detach, bulk price and availability, reorder, CSV import, template
seed, default categories, POS layout). One transaction per write
(foundations plan §3.5):

1. lock the business's head row (`menu_items`, oldest, `FOR UPDATE`);
2. **the rows are the truth** (CAT-7a): a business without a catalog gets
   an empty one; a head not pointing at its rows is pointed at them; nothing
   is ever rebuilt from JSON (the old self-heal and its
   `CATALOG_REPAIR_REQUIRED` are gone);
3. read the own rows in **one** statement (`loadWritableCatalogRows`) and
   check `expectedVersion` (409 `CATALOG_VERSION_CONFLICT`,
   `details.currentVersion`);
4. apply the mutation to the menu assembled from those rows, explode it, plan
   the row diff (`planRowWrite`) and apply it (`applyRowDiff`): versioned
   rows `UPDATE … WHERE version = <read version>`, new rows `INSERT`,
   unversioned rows upsert, removed rows deleted, one statement per table and
   kind;
5. `UPDATE menu_items SET revision + 1, rows_revision = revision` (until
   CAT-7a this UPDATE also rewrote the JSON compat copy);
6. `change_log` and the price book of the new revision (from the assembled
   menu).

**Money is stored exactly or refused.** Float noise from a client's
arithmetic (`0.1 + 0.2`) is canonicalised to the 4-decimal value it stands
for; a value the rows can't hold (more than 4 decimals, beyond
numeric(14,4)) is a 400 and a duplicate barcode/SKU a 409, never dropped or
stored as 0. Before the head update, `priceBookOf(edited menu)` must equal
`priceBookOf(assembled rows)` (a backstop; a mismatch rolls the write back).
Every row statement is bound to the write scope: updates and deletes join
it, inserts and upserts are `INSERT … SELECT … WHERE EXISTS (catalog_write_scope)`
and fail when the catalog isn't the business's own.

An item edit is 8 statements (BEGIN, lock, read, UPDATE item, head, change
log, price book, COMMIT; unchanged by CAT-7a, whose head UPDATE simply no
longer carries the whole menu JSON). `catalog:changed` goes out after commit, image
uploads happen before. Two concurrent edits of different rows both survive
(CAT-04); a no-op (e.g. attaching an attached group) writes nothing.

**Versions.** `GET …/menu` (and item/category/group responses) carry each
row's `version`; the item, category, modifier-group and quick-group update
DTOs take an optional `expectedVersion`. Without it the edit is last writer
wins *per row* (older clients). The web editors send it and show a calm
"Someone else saved this" state (Reload / Keep my edit).

**Deletes never remove a row something can still point at.** A deleted item
is archived (`archived_at`; combos, history and recipes keep resolving its
id; pricing treats it as not found), its option lists, extensions, codes and
links are deleted; a deleted category still holding archived items becomes a
hidden placeholder.

**Defaults.** A new category's `requiresKitchen` follows the business type
(`requiresKitchenByDefault`: restaurant, cafe, bar, food truck true; others
false; unknown true). Existing data is unchanged.

**Combo FK (fixed in LOC-1).** `catalog_combo_components` → `catalog_items`
(component) was `ON DELETE NO ACTION` and checked before the cascade from
`catalogs` reached the combo rows, so deleting a business (or catalog) with
combos failed in one statement. Migration
`20261214100000_loc1_branch_dimension` makes it `DEFERRABLE INITIALLY
DEFERRED`: checked at commit, so a one-statement delete works and a dangling
component is still refused.

## Reads (CAT-4)

`apps/api/src/modules/catalog/catalog-reader.ts` (`CatalogReader`, used by
`MenuService`). Every read is **one statement**: `WITH catalog_scope AS (…),
catalog_head AS (…)[, selection CTEs] SELECT …` with each table's rows
aggregated by `json_agg` into one `json_build_object`, plus the outlet
overrides. Its value is assembled into the wire shape by the same
`assembleMenu` the writer builds the price book from (`catalog:parity`
checks it: `readMenu` vs an independent table-by-table load, the stored
price book vs the rows, and `readPricingMenu` vs the full menu for every
generated cart).

| Read | Rows it loads | Statements |
|---|---|---|
| `getMenu` (`GET …/menu`, MCP, publish) | everything but codes, with row `version`s | 2 on a cache miss (head stamp + rows), 1 on a hit |
| `getPricingMenu(itemIds)` (order `priceLines` / `priceLinesSync`, quote, add-items) | the named items + 4 levels of combo components (unrolled CTEs: the stock walk goes 3 deep), their inline and attached option groups and options, their categories, the overrides of those, the revision | 1 |
| `getItemById`, `getItemsByIds` (appointment checkout), `getItemModifierGroups` | the named items and what they use (no combo walk) | 1 |
| `getItemByBarcode`, `getItemBySku` | the live item with that code: an index probe on the partial UNIQUE `(catalog_id, barcode|sku) WHERE … AND archived_at IS NULL`, no scan | 1 |
| `getItems` (paged list) | the page (search on name/description/barcode `ILIKE`, category, availability; ordered by `sortOrder`, creation, id = the copy's array order) and what its items use, plus the count | 1 |
| `getCategories` (kitchen stations, category routes) | categories | 1 |

Missing, archived and hidden items are absent from every read exactly as
from the full menu, so `priceSubmittedLines` over the pricing menu gives the
same lines or the same `ORDER_ITEM_INVALID` (the FND-0a corpus goldens, which
the domain net holds the reducer and the hub to, pass through the rows:
`test/catalog-reads.e2e-spec.ts`). Downstream readers of the order's menu
(tax, stock, kitchen ready-to-serve, commissions, target time) only look up
the lines' items, their components and categories. An offline command citing
an older revision still prices from `menu_revisions(R)` (unchanged); lines
priced from R carry R's copy of their item, so `priceLinesSync` reads back
R's combo components and today's categories when today's pricing menu lacks
them (`fillSyncMenuGaps`: the stock walk's `oversold` flag and the
ready-to-serve stamp see what the full menu gave them; no re-pricing).
sync-state and the offline grant keep reading the head row.

**One source since CAT-6.** Staff and guest orders price from the rows,
and stock consumption pins its recipes from the same pricing menu (below).
The paged list matches assembled items by id, which is unique on the wire
(the assembly drops a brand item colliding with a local id, LOC-1).

**The effective catalog (LOC-1).** The reads use the whole read scope (own ∪
brand); see "Effective catalog" below.

**Rows only (CAT-7a).** The head CTE resolves the business's **own**
catalog by `catalogs.business_id` (never trusting the head's `catalog_id`)
and every read serves the rows; a head with no catalog yet reads an empty
catalog, no head the empty menu. (Until CAT-7a, stale rows fell back to the
JSON copy in the same statement.)

**`GET …/menu` cache.** `CatalogReader` keeps assembled full menus per
process (`MenuCache`), keyed by business and validated on **every** read
against the head row's stamp (id, revision, rows revision, catalog, menu
version, publish and update time), so a catalog write on any instance is
visible on the next read everywhere. A hit is one head read; a miss reads the
rows. Entries are deep-frozen (callers only read or spread the menu),
LRU-bounded (`CATALOG_MENU_CACHE_SIZE`, default 200 businesses, 0 = off) and
expire after `CATALOG_MENU_CACHE_TTL_MS` (default 60 s), which bounds a row
change that doesn't move the head (only an operator's direct row repair). **Any row writer must bump the head's revision** (LOC-1
revision rules below; the stamp also carries the business's franchise).
Pricing never uses the cache.

**Kill switch: retired by CAT-7a.** `CATALOG_READS` is ignored; a bad
deploy rolls back with the procedure under "Rollback" below.

Numbers: `docs/benchmarks/2026-10-24-catalog-rows.md` (300-item menus:
`GET menu` p95 at or below the JSON path, `POST orders` p95 within +6 %;
`POST orders` 12 statements, `GET menu` ≤ 2).

## Effective catalog (LOC-1)

Branch = business, brand = franchise (foundations plan §3.2). Every read in
`catalog-reader.ts` (`readMenu`, `readPricingMenu`, items, codes, page,
categories, the guest reads, `readCatalogItems`, the report fragments, the
admin count) serves **own ∪ brand** with the business's overrides:

- **Overrides** apply as `COALESCE(override, row)` for price, availability
  and sort order (items and options); a **hidden** target is absent, exactly
  as if it didn't exist, so pricing (staff, guest, reducer, hub) refuses it.
- **Id collisions** (ids are unique only per catalog, and the wire carries
  no catalog): the outlet writer refuses a new own row whose wire id (item,
  category, library option group, quick group) the brand catalog uses (409
  `CATALOG_ID_COLLISION`); CAT-8's brand writer checks the reverse with
  `brandIdCollisionsInTx`. Any collision that exists anyway is resolved
  deterministically, **local wins** (`effectiveRowSet`): the colliding
  brand row is dropped, and so is every brand item that would resolve to
  local rows on the wire (its category or an attached group was dropped, a
  combo part names a local id, or it carries a live local barcode/SKU).
  Narrowed reads (order and guest cart pricing, code lookups, a dish, a page)
  also load the own **twins** of the brand rows they select (same item id,
  combo part id, category id, library group id or live code), so they drop
  exactly what the full menu drops, whatever else is in the basket. A
  brand barcode/SKU newly put on an own item is a 409 (the `b:`/`f:`
  `catalog_codes` scopes can't see each other). The report fragments keep
  one row per id (id collisions only).
- **Price book**: the writer reads the brand rows and the overrides in its
  one read statement (`loadWritableCatalog`, `catalog_brand_scope` = read
  scope minus write scope) and records the price book of the new revision
  from the effective menu, so offline commands and the hub re-price exactly
  what `GET …/menu` served. A single-outlet business records its own menu,
  as before.
- **Writes** stay own-catalog only for outlets (brand writes are CAT-8, HQ
  only). A brand item at an outlet is a 404 to the outlet's edit routes.

**Revision rules** (every menu cache and the price book follow the head's
revision, so anything that changes an outlet's effective catalog bumps it in
the transaction that changed it; `CatalogRepository`):

| Change | Helper | Bumps |
|---|---|---|
| own catalog write | `write` | the business |
| override write | `writeOverrideInTx` | the outlet |
| brand-catalog write (CAT-8) | `bumpFranchiseMembersInTx` (locks the brand `catalogs` row, then member heads in id order) | every member outlet |
| franchise join / leave / franchise delete / outlet created under a franchise | `lockBrandCatalogsInTx` + `bumpRevisionInTx` (`FranchiseService`) | the outlet(s) |
| adopt into brand (CAT-8b) | `lockBrandCatalogsInTx` + `CatalogAdoptRepository.apply` (the CAT-3 writer) | the outlet |
| deprecated `sync-menu` / `menu-template` (CAT-8b) | `lockBrandCatalogsInTx` + `bumpRevisionInTx` | the named outlets |

`bumpRevisionInTx` locks the head (creating an empty one, on fresh empty
rows, for an outlet that has none, so a new outlet sees the brand at once),
bumps `revision` and `rows_revision` (CAT-7a: the rows are always the
truth), writes the change-feed row and the price book of what `readMenu`
now serves. It never reads JSON, so a franchise leave can't be refused.
Callers emit `catalog:changed` (every scope)
after commit. Lock order everywhere: brand catalog row, then outlet heads.
Leaving a franchise (or its deletion) deletes the outlet's overrides of
that brand catalog in the same transaction, so a rejoin starts from brand
prices. An override write is partial: a field it doesn't name keeps its
stored value (`null` clears it), so a price-only write never un-hides an
item. A brand write passes the ids it created as `newIds` to
`bumpFranchiseMembersInTx`, which checks them against every member's own
catalog only after locking every member head (an outlet write racing it has
either committed or will see the brand row in its own read and refuse).

**Parity**: `catalog:parity` compares every business's reads with an
independent table-by-table load of its effective catalog (CAT-7a: rows
only).

**Brand POS tabs (CAT-8b).** An outlet may lay out its brand's categories
and quick groups: such a tab is an outlet row (`catalog_pos_tabs`,
`business_id` = the outlet) whose `catalog_id` is the brand catalog. The
writer reads them with the brand rows (`loadWritableCatalog` →
`brand.posTabs`), puts them into the draft's layout (so every mutation sees
the whole layout), and after the mutation takes them out again
(`splitBrandTabs`): a tab naming an own category / group is an own row; one
naming a brand category / group on the outlet's **effective** menu (or a
brand tab already, still naming the same target) is a brand row, written
beside the own diff by `syncBrandPosTabsInTx` (delete before, upsert after
the own diff; every statement bound to the outlet and to the brand part of
its read scope). `savePOSLayout` accepts brand targets
(`CatalogMutationContext.brandCategoryIds/brandGroupIds`, the second
argument of every catalog mutation). Any other outlet write keeps them; a
change to them alone is a write (revision bump, price book). Leaving the
franchise deletes them with the overrides (`clearBrandOverridesInTx`).

## Brand catalog API (CAT-8a)

Foundations plan §3.2–3.5 (replaces franchise-plan F7's copy-and-push with
shared rows). Code: `catalog-brand.repository.ts` (`BrandCatalogRepository`),
`catalog-policy.ts`, `catalog-override.{controller,service}.ts`, and in the
franchise module `brand-catalog.{controller,service}.ts`.

**HQ routes** (`/franchise/:franchiseId/catalog`; reads: any HQ member,
writes: `franchise_owner`, checked with `validateFranchiseAccess` before
anything else; outlet staff have no membership → 403
`FRANCHISE_ACCESS_DENIED`):

| Route | What |
|---|---|
| `GET` | the brand catalog (currency, policy) and its rows as a menu, with row versions |
| `POST {currency}` | create it (ISO 4217; one per franchise, 409 on a second). Default policy (§9 Q7): `free`, locked `name`, `description`, `image`, `taxCategory`, `modifiers`, `sku`, `barcode` |
| `PATCH policy {pricePolicy, priceBandPct, lockedFields}` | the override policy (below) |
| `POST|PATCH|DELETE categories[/:id]`, `POST categories/reorder` | categories |
| `POST|PATCH|DELETE items[/:id]`, `PATCH items/bulk-price` | items (delete = archive) |
| `POST|PATCH|DELETE modifier-groups[/:id]` | library groups and their options |
| `POST|PATCH|DELETE groups[/:id]` | quick groups |

Bodies are the outlet catalog DTOs and the mutations are `MenuService`'s
CAT-3 ones, called with the brand owner `{ franchiseId }` instead of a
business id: versions (`expectedVersion` → 409), option-id reconciliation,
archive on delete, money stored exactly or refused all behave as at an
outlet. Options are edited through their group (`options`) or item
(`modifiers`). Outlet-only data is refused on brand items (team members,
resources, recipes: 400) and never reaches brand rows (no POS layout, no
service staff/resources). Deleting a brand item keeps every outlet's
recipes, stock states and favorites of it.

**Publish = every write.** One transaction (§3.5): lock the brand
`catalogs` row `FOR UPDATE`, read its rows (one statement), apply the
mutation and write the row diff (brand write scope), check the price book
backstop, re-apply the policy to the outlets' overrides (a brand price
change can push an override out of the band), then
`bumpFranchiseMembersInTx`: every member outlet's head locked in id order,
new ids and new barcodes/SKUs checked against the members' own catalogs (409
`CATALOG_ID_COLLISION`), and each outlet bumped (revision, change feed,
price book of its effective menu). `catalog:changed` per outlet after
commit; a tenant audit row per same-currency member outlet
(`details.franchiseId`, redacted). The brand write owner is unforgeable
(`brandOwner(franchiseId)` stamps a module-private symbol; a look-alike
`{ franchiseId }` object fails the business-id check). Ids
are shared by every outlet, so a brand edit is visible at each member's next
`GET …/menu` and in its price book, and an offline command citing an older
revision still re-prices from that revision's price book. Members in
another currency are bumped but don't see the brand (LOC-1 scope).

Timing (pos_test, `test/catalog-brand.e2e-spec.ts`): 50 outlets × a
300-item brand catalog: an item edit ≈ 0.7 s, a bulk price edit of all 300
items ≈ 0.9 s (budget 2 s; beyond it, CAT-10). The cost is the per-outlet
bump (a full effective-menu read and a price book each), linear in outlets.

**Policy** (`catalogs.price_policy`, `price_band_pct`, `locked_fields`),
enforced server-side on every override write:

- `free`: any price; `band`: the price must lie within ± `price_band_pct` %
  of the **brand** price (edges inclusive, exact decimals; options use the
  brand option price), else 400 `CATALOG_PRICE_OUT_OF_BAND`
  (`details.min/max/brandPrice/bandPct`); `locked` (or `price` in
  `locked_fields`): 409 `CATALOG_OVERRIDE_LOCKED` (`details.field`).
- `locked_fields` `hidden` / `sortOrder` refuse those override fields; the
  other lockable fields (`name`, `description`, `image`, `taxCategory`,
  `modifiers`, `sku`, `barcode`) can't be overridden at all (outlets never
  write brand rows) and are recorded for the web screens (F8).
- Clearing (`null`, `hidden: false`) is always allowed. Availability is
  always the outlet's and can't be locked (400).
- A policy change clears every override it no longer allows in the same
  transaction and bumps only those outlets.

**Outlet overrides** (`PUT|DELETE /business/:businessId/catalog/overrides/:kind/:id`,
kind `item` | `option`; variants are CAT-9): MANAGER+ at the outlet,
`menu`/`services` feature. The target must be a live brand item/option in
the outlet's read scope (another outlet's row, a non-member, another
currency, an archived item: 404; the outlet's own item: 400, edit it
directly). The brand row is taken `FOR SHARE` in its own statement (lock
order: brand row, then the head), and the policy and brand price are read
in the next one, so an override waiting on a brand write is checked against
the price that write committed (a row lock re-checks only the locked row;
a subquery in the locking statement would read the old snapshot). Then it
is checked against the policy, written by `writeOverrideInTx`
(partial: absent keys kept, `null` clears) or removed by
`deleteOverrideInTx`, the outlet's revision bumped in the same transaction.
`hq_access`: HQ reaching a franchisee outlet through the franchise fallback
is refused (403 `FRANCHISE_ACCESS_DENIED`) unless the outlet chose
`manager` access (until F2 maps memberships by it).

**Kill switch.** Retired by CAT-7a: outlets always read their effective
catalog and the bump records its price book.

Plan gate: franchise-plan F4 (`franchiseCoverage`) isn't built; brand
routes are gated by HQ role only (creating a franchise stays
Enterprise-gated).

## CAT-8b: adopt into brand, aliases, link to brand

**Adopt** (`POST /franchise/:franchiseId/catalog/adopt`, dry run
`…/adopt/preview`; body `{ businessId, localItemId, brandItemId,
optionMap? }`; franchise owner only; a franchisee outlet only with
`hq_access = manager`, else 403; an outlet outside the franchise 404). Code:
`catalog-adopt.ts` (`CatalogAdoptRepository.plan` / `apply`), orchestrated
by `BrandCatalogService.adopt`. One transaction:

1. lock the brand `catalogs` row, then the outlet's head (§3.5 order), and
   re-run the plan under the locks;
2. archive X in the outlet's own catalog through the CAT-3 writer (same id;
   out of its quick groups), which bumps the revision, writes the change
   feed and the price book of the new revision (Y, not X; older price books
   keep X, so offline commands citing them still re-price);
3. move the outlet's recipes of X to Y: the base recipe as is; each option
   recipe to Y's option given by `optionMap`, else Y's option with the same
   id **and** the same list and name (ids are unique only per catalog, so an
   id alone never decides), else the one option of the same list with the
   same name (case ignored, spaces collapsed as `menu-option-ids` compares
   them). No match, an ambiguous match, or Y already having that recipe
   refuses the whole adopt; a recipe saved for X while the adopt ran refuses
   it too (none may be left on X); recipes with `menu_item_id` NULL (library
   options) are untouched;
4. recompute `catalog_stock_state` for X and Y (`StockAvailabilityService`,
   X's rows go);
5. move staff favorites to Y (one per person);
6. write the alias, an outlet audit row (`catalog.adopted`);
   `catalog:changed` and the stock-state event after commit.

Refused (409 `CATALOG_ADOPT_REFUSED`, nothing written, `details.blockers`)
for: no brand menu, the outlet's currency ≠ the brand's, X not a
live own item, X a component of a live own combo, Y not on the outlet's menu
(another brand, shadowed by an own id), archived or hidden there, already
adopted, a recipe that can't move. The preview returns `{ ok, plan }` with
the same blockers, the recipe moves (with option names), favorites, quick
groups, stock-state ids, the revision before/after, X's and Y's price and
tax fields as the outlet charges them (Y with its override) and the number
of open orders holding X, in a read-only transaction. After an adopt the
outlet can't bring X back as a live own item (409 `CATALOG_ID_COLLISION`):
its id is grouped under Y.

**History and reports.** Orders, `sales_daily_items`, reviews and
appointments keep X. Reports group X under Y through the alias, inside the
same statement (`catalogItemAliasesSql` joined on the line's
`menu_item_id`): `itemLinesSql` (item sales, category sales, trends, home,
daily summary, reports; live and rolled days) via `aliasedLinesSql`, and the
report builder's line facts (menu-item and category dimensions; the
category filter applies to the mapped category, on line and on bill
figures alike, so they reconcile). An aliased line takes Y's
id and, while Y is on the outlet's menu, Y's category; quantities and
values are untouched, so totals are identical. A business that never
adopted gets the same rows as before. Franchise HQ top items (franchise
plan F5) aren't built; when they are, they read `itemLinesSql` and get the
grouping for free.

Known limits:
- Stock for a line of X is taken by X's recipe when its order first reaches
  the kitchen. An order holding X that gets there only after the adopt (an
  offline order synced later, which is still priced from its own price
  book; a QR order accepted later; a held order) deducts nothing for that
  line, and variance lists it as a sale without a recipe. The preview shows
  `openOrdersWithItem`; resolving aliases in consumption is a follow-up.
- Storefront featured items and salon service staff/resource links naming
  X aren't moved to Y (no money impact; re-pick them).

**`sync-menu` / `menu-template` (franchise F1 B2): deprecated aliases of
"link to brand".** Chosen over removal for the smaller blast radius: the
routes, `SyncMenuDto`, the MCP tool `update-franchise-menu-template` and the
contract operations stay (an old caller gets an answer, not a 404), and the
new behaviour writes no catalog row. `FranchiseService.linkOutletsToBrand`:
franchise owner only; 404 without a brand menu; brand row locked, then each
named member outlet (`locationIds`, re-scoped to the franchise; default
all) bumped (change feed + price book of its effective menu) so devices
refetch; returns `{ deprecated: true, outlets: [{ businessId, revision,
linked }] }` (`linked` false = another currency). `menu-template` ignores
its body. Both send `Deprecation: true` and are `deprecated` in the
OpenAPI.

**F3 "outlet from template".** The franchise module exposes one creation
path, `POST /franchise/:id/businesses/create`: "from brand" = the new
outlet is a member, so it reads the brand catalog at once (LOC-1 bump on
creation): linked, nothing copied. "From outlet" (copy another outlet's own
rows with new ids) isn't exposed by the franchise module and is left to the
franchise plan's F3.

## Guest, storefront and lookup reads (CAT-5)

Also in `catalog-reader.ts`, each **one statement** through the same
`catalog_scope` + head CTEs (the effective catalog since LOC-1; rows only
since CAT-7a):

| Read | Used by | Loads |
|---|---|---|
| `guestMenu` / `readGuestMenu` | online / browse menu, QR table menu (`customer-order/public-menu.ts` `loadGuestMenu`) | categories, items, the food pack **without `food_cost`** (re-selected column by column), option groups, options, attachments, overrides; no row versions, codes, POS tabs, quick groups, combo parts or service pack |
| `readGuestMenu({ itemId })` | dish page (`GET public/business/:slug/item/:itemId`) | that dish, its category and option groups |
| `readPricingMenu` (CAT-4) | guest cart pricing: `loadCustomerMenu(db, businessId, cartItemIds)` (QR quote/place, online quote/checkout) | the cart's items + combo parts, their groups and categories, the same menu staff orders price from |
| `readPricingMenu(ids, 0)` | reorder (`customer-me.service.ts`) | the order's items and their groups |
| `readCatalogItems` | ticket translations (`lib/menu/menu-name-translations.ts`), review item names, global search (name `ILIKE`, escaped), the storefront featured-dish check | live `catalog_items` (+ categories for search), narrowed by id and/or name, with item overrides |

**Guest projection.** `public-menu.ts` builds every guest menu
(`publicMenuCategories`, `qrMenuCategories`) from whitelisted fields only:
dish id, name, description, public translations, price (numeric strings as
numbers), image, veg flag, availability, tags, its option lists
(`guestModifiers`: options as id/name/price/isDefault/isAvailable/name
translations; removals as names) and attached groups (`guestGroup`). Never a
cost, recipe, tax code, barcode/SKU, MRP, service/commission field, staff,
row version or timestamp (`guest-menu-projection.spec.ts`). `tags` was a
legacy blob-only key the rows never carried (CAT-2 leftover), so guest
dishes have had no tags since CAT-5.

**Guest menu cache.** `guestMenuCache` (a `MenuCache`, per process, same
size/TTL env) holds full guest menus. The read statement carries the cached
entry's stamp and skips the rows when the head still has it, so a guest menu
is **one statement on a hit and on a miss**; the public menu is that plus the
dish ratings query (≤ 2). Cart pricing never uses it. (The CAT-5 kill
switch is retired by CAT-7a.)

**Parity.** `catalog:parity` also runs `customer-order/guest-catalog-parity.ts`
per business, rows only since CAT-7a: the online, QR and every dish-page
projection through the guest statements vs the same projection of the
staff full menu (values exact, entities matched by id; array order
differences reported as informational drift), guest carts
(`resolveCartItems` over the cart's pricing menu vs the full menu, for carts
covering every item, option and attached group), the lookups (live items'
id, name, category, translations) vs the full menu, and the FND-0a corpus
through the guest resolver.

## Reporting, inventory, admin and seed (CAT-6)

| Reader | Now | Statements |
|---|---|---|
| Item sales photos, category sales and report category names (`lib/reporting/orders.ts` `menuItemImagesSql`, `menuCategoriesSql`, `menuCategoryNames`; trends, report builder, home, owner home, daily summary) | `catalogItemImagesSql` / `catalogCategoryNamesSql`: a complete scoped statement used as a CTE body, keyed on `catalog_items` / `catalog_categories` `(catalog_id, id)` of the effective catalog (own ∪ brand, one row per id, local winning; outlet-hidden items have no photo; no `DISTINCT ON`); live items only for photos; a hidden placeholder category has a NULL name (= "Removed category") | unchanged (still inside the one report statement) |
| Stock consumption (`inventory/order-consumption.service.ts`, inside the order transaction) | the order create passes its pricing menu's items (`stockMenuItems`), so pinning reads nothing; other callers (status changes, add items, merges, an offline replay priced from an older price book) read the lines' pricing menu (`readPricingMenu`, combo parts `PRICING_COMBO_DEPTH` deep), one statement as before | `POST orders` −1 with stock on (41 → 40 in the e2e); no change without stock (12) |
| Recipe screens (`recipe.service.ts`): item recipe, costing, save | `readPricingMenu(ids, 0)` (that item and its option lists) | 1 (was 1) |
| Recipe screens: group recipes, catalog summary, "used in" | `readMenu` | 1 (was 1) |
| Reorder suggestions (`prediction.service.ts`) | `readCatalogItems` of the recipes' dishes | 1 (was 1) |
| Admin business detail "Menu items" | `countCatalogItems`: live, not hidden items of the effective catalog (it counted head rows, i.e. 1) | +1 statement in its `Promise.all` |
| `prisma/seed.ts` | `seedCatalogMenu` (`catalog-seed.ts`) writes through `CatalogRepository` (rows, revision, change feed, price book), skips a catalog that has items, then publishes | — |

The shortcut is trusted only when the passed items cover every item the
recipe walk can reach (the lines and their combo parts to
`MAX_RECIPE_DEPTH`); otherwise consumption reads the lines itself. The
combo makeup consumption follows is now the one the order was priced from
(read just before the transaction) rather than a re-read inside it;
recipes and their versions are still read inside the transaction.

Rows only since CAT-7a (no `source` option any more). `sales_daily` is built from the orders' stamped lines and never read
the menu (`rebuild-sales-daily.ts` unchanged). Stock availability
(`stock-availability.service.ts`) and `lib/inventory/cost.ts` never read
it either: the gate gets the pricing menu from its caller.

Tests: `test/catalog-analytics-reads.e2e-spec.ts` (pos_test: each reader
from rows, the ledger, statement counts, the admin count, the seed helper);
the PGlite reporting specs seed rows (`test/helpers/pglite-catalog.ts`);
unit fakes answer catalog statements with a blob exploded into rows
(`test/helpers/fake-catalog-raw.ts`); real-DB specs store fixture menus as
rows with `test/helpers/seed-catalog.ts` (`seedCatalogFromBlob`).

## Explode / assemble (CAT-2)

`apps/api/src/modules/catalog/catalog-shape.ts` (pure):

- `explodeMenu(menuData, ctx)` → `{ rows, leftovers, gates, notes, blocked }`.
- `assembleMenu(rows, overrides?)` → the exact `GET …/menu` `MenuResponse`.

Shape mapping:

| JSON | Rows |
|---|---|
| `categories[]` | `catalog_categories` |
| `items[]` (core fields, `taxCode`, `barcode`, `mrp`/`sku`/`styleCode` if present) | `catalog_items` |
| item `isVegetarian`/`isVegan`/`isGlutenFree`/`preparationTime`/`foodCost`, `modifiers.preparation`/`removals` | `catalog_item_food` (NULL list = absent, `{}` = `[]`) |
| item `durationMinutes`/`buffer*`/`requiresResource`/`commission*` | `catalog_item_service` |
| item `eligibleStaffIds` / `eligibleResourceIds` | `catalog_item_service_staff` / `_resources` (outlet rows) |
| item `modifiers.sizes`/`spiceLevels`/`addOns` | one `catalog_option_groups` row per present list (`owner_item_id`, `legacy_slot`, id `inl:<itemId>:<slot>`, an empty list kept) + `catalog_options` |
| `modifierGroups[]` + `options` | `catalog_option_groups` (`owner_item_id` NULL) + `catalog_options` |
| item `modifierGroupIds` | `catalog_item_option_groups` (`position`) |
| item `comboComponents` | `catalog_combo_components` (`position`) |
| `groups[]` (quick groups) + `itemIds` | `catalog_groups` + `catalog_group_items` (`position`) |
| `posLayout.tabs` | `catalog_pos_tabs` |
| item `barcode` / `sku` | `catalog_codes` (`b:<businessId>`) |
| unknown keys, `ingredients`, duplicate copies | `catalog_backfill_leftovers` (`path` = `<reason>:<where>`) |

Legacy `modifiers.removals` stored as option objects (`{ id, name, price:
0, … }`, from an older editor) become the list of their names (a list of
strings and/or objects with a non-empty string `name`); anything else is
still G7. Parity reads the JSON side the same way (`withCanonicalRemovals`),
so those removals now show on the till.

Every id is kept. Repairs that keep today's behaviour: a dangling
`categoryId` gets a hidden placeholder category (empty name, inactive, never
on the wire); an item without `categoryId` goes under the hidden `__none__`
placeholder; a combo component or quick-group item naming a deleted item
gets an **archived** placeholder item (pricing treats it as not found, as
today); an absent timestamp is stored as the epoch and omitted again.

**Parity normaliser** (`catalog-normalise.ts`, `canonicalMenu`): key order
ignored; `null` ≡ absent (so `requiresKitchen` absent ≡ null); numeric
strings ≡ numbers in numeric fields; timestamps as instants; reader defaults
(`sortOrder` 0, `price` 0, `name` "", `isCombo`/`required`/`multiSelect`
false, `isActive` true, combo `quantity` 1; empty id lists, `modifiers: {}`
and an empty `posLayout` ≡ absent); entity arrays compared as sets by id
(clients sort by `sortOrder`; raw order drift is reported separately);
`eligibleStaffIds`/`eligibleResourceIds` as sets; duplicate entries in
`modifierGroupIds`/`itemIds` (G1 leftovers) compared de-duplicated; keys
moved to leftovers dropped. Everything else is exact.

**Backfill: retired by CAT-7a** (`catalog:backfill` prints why and exits 2;
the rows are the truth, so nothing is rebuilt from the JSON, and purging
would delete the catalog). What it did, for the record
(`--apply|--purge`, `--business`, `--force`, `--json`): dry run by default (read-only transactions, gate report G1–G7 + counts per
business). `--apply` writes one business per transaction behind the head-row
lock, sets `menu_items.catalog_id` and `rows_revision = revision`, reads the
rows back and compares; a business already at its revision is skipped
(`--force` rewrites it from the JSON, resetting row versions to 1, so open
editors get a 409 on their next save). G2 (duplicate option ids) blocks the
business (the fallback key needs a migration). `--purge --confirm-purge`
deletes the business catalogs (rows cascade), the leftovers and the head
columns, only while every targeted business's JSON matched its rows.
**Parity** (rows only since CAT-7a): `pnpm --filter api catalog:parity
--db <name>`: per business `readMenu` vs an independent table-by-table
load of the effective catalog, the stored price book of the head's revision
(`menu_revisions`, when still kept) vs `priceBookOf` of what the rows serve,
order pricing over each generated cart's pricing menu vs the full menu,
per-item tax, the FND-0a corpus through explode/assemble, and the guest
side above; non-zero exit on any mismatch. It takes the database from
`DATABASE_URL` only and refuses unless `--db` names it.

## Cut-over (foundations plan §3.5–3.6)

The wire (`GET …/menu` → `MenuResponse`) does not change: it is assembled from
rows. `menu_items.revision` remains the one revision counter, so offline
commands citing a revision still find their price book. Rolling deploys were
safe at every step from CAT-3 to CAT-8b thanks to `rows_revision`
self-healing and the JSON compat copy. **CAT-7a is not rolling**: a CAT-8b
instance can't read the renamed column (every menu and pricing read selects
it) and the CAT-7a build needs the unique index, so the deploy is stop
every API instance → migrate → start the CAT-7a build (or `RECONNECT`
PgBouncer first). Both sides fail closed (500s, never a wrong price); expect
a short outage of orders and menus. Before migrating a database, run the
CAT-8b build's `catalog:parity` against it: that is the last check of the
JSON against the rows (the CAT-7a parity is rows only), and the migration
refuses stale heads anyway. CAT-7b drops the column after the soak, with
the user's OK.

## CAT-7a: the JSON copy retired

Migration `20261216100000_cat7a_retire_menu_json` (hand-authored, one
transaction, `LOCK TABLE menu_items`): refuses if any business has more than
one head, or if any head is stale (`rows_revision` behind, or `catalog_id`
not a catalog the business owns) and has either a non-empty JSON or live
items in an own catalog (it was read from its JSON until now; rows-only
reads would change what it sells); then
`RENAME COLUMN categories TO categories_retired`, `DROP NOT NULL`, and
replaces `menu_items_business_id_idx` with `UNIQUE(business_id)`
(`menu_items_business_id_key`; not `CONCURRENTLY`: one row per business,
and the rename takes the same lock anyway). Prisma model `MenuItem` →
`CatalogHead`; `categoriesRetired` is in the model only so the drift check
stays clean. Head creation is race-free now (`INSERT … ON CONFLICT
(business_id) DO NOTHING` in the writer, `upsert` on publish).

Removed: the compat write, the self-heal (`CATALOG_REPAIR_REQUIRED` left
`ERROR_CODES`), the `catalog_rows_stale` adopt blocker, `catalogReadSource`
and every `source` option, the stale-rows JSON branch of every read
(including the report fragments and the admin count), `MenuService`'s JSON
paths (`getMenuFromJson`, the JSON items page), the backfill and purge runs.

Guard: an ESLint rule (`apps/api/eslint.config.mjs`, `RETIRED_MENU_JSON`)
fails on any SQL string naming `menu_items` together with `categories` /
`categories_retired`, and on the identifier `categoriesRetired`, everywhere
in `src`, `test`, `scripts` and `prisma/*.ts` except the rollback tool.

`scripts/catalog-reproject.ts` (`pnpm --filter api catalog:reproject --db
<name> [--apply] [--business=…]`): rebuilds each head's JSON from its own
rows exactly as the CAT-3 … CAT-8b writer kept it (own rows assembled,
row versions included, no brand rows or overrides), into whichever column
exists (`categories` after rollback, `categories_retired` otherwise). Dry
run by default; `--apply` per business behind the head lock, reading the
JSON back and comparing.

CAT-7b (not started; needs the user's OK after ≥ 2 weeks with no
rollback): archive the column with `pg_dump` (kept 30 days) and `DROP
COLUMN categories_retired`, remove `categoriesRetired` from the model and
retire `catalog-reproject`. One-way door.

## Rollback

`rollback.sql` beside the migration drops the tables and the two
`menu_items` columns (and the migration's `_prisma_migrations` row). Restart
the API (or `RECONNECT` PgBouncer) after applying either script.

LOC-1: `20261214100000_loc1_branch_dimension/rollback.sql` drops the three
F2 columns and `catalogs.currency` and makes the combo FK immediate again (don't run it once F2 has
merged: F2 owns the columns then). Reverting the code alone is safe too: the
columns are additive and unread by older builds.

CAT-4 reads: revert the PR; nothing to migrate back. (The CAT-4
`CATALOG_READS=json` switch no longer exists since CAT-7a.)

CAT-7a (rehearsed on pos_test: apply → rollback → reproject → re-apply):

1. stop the API;
2. `pnpm exec prisma7 db execute --file
   prisma/migrations/20261216100000_cat7a_retire_menu_json/rollback.sql`
   (drops the unique index, recreates the plain one, gives heads created
   since CAT-7a an empty JSON, `SET NOT NULL`, renames the column back to
   `categories`, deletes the migration's `_prisma_migrations` row);
3. `pnpm --filter api catalog:reproject --db <name> --apply` (from this
   build: the JSON is stale since CAT-7a; this rebuilds it from the rows),
   then a dry run must say `would write: 0`;
4. deploy the previous build (CAT-8b, `72d7b4cf`) and start it (or
   `RECONNECT` PgBouncer first). Its `catalog:parity` then checks the JSON
   against the rows again.

Rolling forward again is the migration once more (both its checks hold
after a rollback: the CAT-8b build keeps the rows current).

CAT-8b: `20261215100000_cat8b_item_aliases/rollback.sql` drops
`catalog_item_aliases` (reports stop grouping adopted items; the items
stay archived and their recipes stay on the brand item). Reverting the code
alone is safe: nothing else reads the table.
