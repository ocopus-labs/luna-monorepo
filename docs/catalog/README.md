# Relational catalog

The catalog is moving from one JSON document per business
(`menu_items.categories`, the `MenuData` blob) to rows. The plan, its
decisions and the PR sequence are in the foundations plan §3
(`tmp-inv/foundations-plan.md`, CAT-1 … CAT-10; not in this repo).

**Status: CAT-3.** Every catalog write goes to the rows
(`CatalogRepository`, below); the rows are the source of truth and
`menu_items.categories` is their **compat copy**, regenerated from the rows
in the same transaction. Readers still read the compat copy until CAT-4/5/6
move them to rows; because the copy is written with the rows, they agree.

## Scope: branch = business, brand = franchise

- A **catalog** is owned by exactly one business (local) or one franchise
  (brand): `CHECK (num_nonnulls(business_id, franchise_id) = 1)`, one catalog
  per business and per franchise (UNIQUE).
- A business's **effective catalog** is its own catalog plus its franchise's
  brand catalog, with that business's **outlet overrides** applied (CAT-8 /
  LOC-1). A single-outlet business has one catalog and no overrides.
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

`menu_items` stays the per-business **catalog head** (revision counter,
price-book anchor) and gains `catalog_id` and `rows_revision` (the revision
the rows reflect, for self-healing after a legacy JSON-only write, §3.5).

Later PRs add variants (`catalog_variants`, `catalog_item_axes`,
`catalog_variant_values`, CAT-9) and `catalog_item_aliases` (CAT-8).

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
  (`validateFranchiseAccess`, `hqScope`; CAT-8).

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
- Overrides (`catalog_outlet_overrides`) are still unused (CAT-8): when they
  arrive, their writes must check the brand catalog is in the read scope.

## Writes (CAT-3)

`apps/api/src/modules/catalog/catalog.repository.ts`, used by every
`MenuService` write (categories, items, modifier groups, quick groups,
attach/detach, bulk price and availability, reorder, CSV import, template
seed, default categories, POS layout). One transaction per write
(foundations plan §3.5):

1. lock the business's head row (`menu_items`, oldest, `FOR UPDATE`);
2. **self-heal**: when the rows are missing or behind the head
   (`rows_revision < revision`: a legacy JSON-only writer ran during a
   rolling deploy or after a rollback), explode the JSON and write the
   difference first (refused with `CATALOG_REPAIR_REQUIRED` when the backfill
   would block the menu);
3. read the own rows in **one** statement (`loadWritableCatalogRows`) and
   check `expectedVersion` (409 `CATALOG_VERSION_CONFLICT`,
   `details.currentVersion`);
4. apply the mutation to the menu assembled from those rows, explode it, plan
   the row diff (`planRowWrite`) and apply it (`applyRowDiff`): versioned
   rows `UPDATE … WHERE version = <read version>`, new rows `INSERT`,
   unversioned rows upsert, removed rows deleted, one statement per table and
   kind;
5. `UPDATE menu_items SET categories = assembleMenu(rows), revision + 1,
   rows_revision = revision`;
6. `change_log` and the price book of the new revision (from the assembled
   menu).

**Money is stored exactly or refused.** Float noise from a client's
arithmetic (`0.1 + 0.2`) is canonicalised to the 4-decimal value it stands
for; a value the rows can't hold (more than 4 decimals, beyond
numeric(14,4)) is a 400 and a duplicate barcode/SKU a 409, never dropped or
stored as 0. Before the head update, `priceBookOf(edited menu)` must equal
`priceBookOf(compat copy)` (a backstop; a mismatch rolls the write back).
Every row statement is bound to the write scope: updates and deletes join
it, inserts and upserts are `INSERT … SELECT … WHERE EXISTS (catalog_write_scope)`
and fail when the catalog isn't the business's own.

An item edit is 8 statements (BEGIN, lock, read, UPDATE item, head, change
log, price book, COMMIT). `catalog:changed` goes out after commit, image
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

**Known schema issue (CAT-1).** `catalog_combo_components` → `catalog_items`
(component) is `ON DELETE NO ACTION`; Postgres can check it before the
cascade from `catalogs` reaches the combo rows, so deleting a business (or
catalog) that has combo rows fails in one statement. Delete the combo rows
first (the purge and the e2e cleanup do); a later migration should make the
FK `DEFERRABLE INITIALLY DEFERRED`.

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

**Backfill** (`pnpm --filter api catalog:backfill --db <name> [--apply|--purge] [--business=<id>,…] [--force] [--json]`):
dry run by default (read-only transactions, gate report G1–G7 + counts per
business). `--apply` writes one business per transaction behind the head-row
lock, sets `menu_items.catalog_id` and `rows_revision = revision`, reads the
rows back and compares; a business already at its revision is skipped
(`--force` rewrites it from the JSON, resetting row versions to 1, so open
editors get a 409 on their next save). G2 (duplicate option ids) blocks the
business (the fallback key needs a migration). `--purge --confirm-purge`
deletes the business catalogs (rows cascade), the leftovers and the head
columns, only while every targeted business's JSON matches its rows. Parity
compares the JSON with the business's **own** catalog rows (the compat copy's
scope until LOC-1). **Parity**: `pnpm --filter api
catalog:parity --db <name>` (menu, price book, order pricing over generated
carts and the FND-0a corpus; non-zero exit on any mismatch). Both take the
database from `DATABASE_URL` only and refuse unless `--db` names it.

## Cut-over (foundations plan §3.5–3.6)

The wire (`GET …/menu` → `MenuResponse`) does not change: it is assembled from
rows. `menu_items.revision` remains the one revision counter, so offline
commands citing a revision still find their price book. Rolling deploys are
safe at every step thanks to `rows_revision` self-healing and the JSON compat
copy (CAT-3 … CAT-7a); CAT-7b drops the JSON column.

## Rollback

`rollback.sql` beside the migration drops the tables and the two
`menu_items` columns (and the migration's `_prisma_migrations` row). Restart
the API (or `RECONNECT` PgBouncer) after applying either script.
