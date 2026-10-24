# Relational catalog

The catalog is moving from one JSON document per business
(`menu_items.categories`, the `MenuData` blob) to rows. The plan, its
decisions and the PR sequence are in the foundations plan §3
(`tmp-inv/foundations-plan.md`, CAT-1 … CAT-10; not in this repo).

**Status: CAT-2.** The tables exist and the backfill fills them from the JSON
(`catalog:backfill`), but nothing in the running app reads or writes them
yet. The JSON stays the only source of truth until CAT-3 (writes go to rows,
the JSON becomes a compat copy) and CAT-4/5/6 (reads move to rows).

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

### Before the first reader/writer lands (CAT-3), from the CAT-1 tenant audit

- **Separate read and write scopes.** `catalog_scope` (local + brand) is a
  *read* scope. An outlet's writes must use a local-only scope, or any member
  outlet's manager could edit the brand catalog.
- **Guard the catalog_id-keyed model delegates.** `prisma.catalogItem.*` and
  friends pass through the tenant extension untouched; add a lint rule or an
  extension that refuses them outside the catalog repository, and don't
  traverse `catalog*` relations with `include` from tenant rows.
- **Validate `catalog_id` on outlet rows** (`catalog_outlet_overrides`,
  service staff/resources, `catalog_pos_tabs`, `menu_items`) against the
  business's scope in the writing transaction (overrides: brand catalog
  only), and still join `catalog_scope` when reading from them.
- **Derive `catalog_codes.scope_key` from the catalog's owner**, never from
  input.
- Build compound keys of outlet rows from the session's business
  (`req.businessUser`), never from the request body.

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
rows back and compares; a business already at its revision is skipped. G2
(duplicate option ids) blocks the business (the fallback key needs a
migration). `--purge` deletes the business catalogs (rows cascade), the
leftovers and the head columns. **Parity**: `pnpm --filter api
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
