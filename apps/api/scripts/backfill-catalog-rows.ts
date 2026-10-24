/**
 * CAT-2's backfill (explode each business's menu JSON into the relational
 * catalog rows) and its purge are RETIRED since CAT-7a (foundations plan
 * §3.8). The rows are the only source of truth: the JSON column is renamed
 * `categories_retired`, nothing writes it, and rebuilding rows from it would
 * overwrite real catalog edits with a stale copy. Purging the rows would
 * delete the catalog.
 *
 *   pnpm --filter api catalog:backfill …   → refuses, exit code 2
 *
 * The rollback direction (rows → JSON, for redeploying a pre-CAT-7a build)
 * is `scripts/catalog-reproject.ts` (`pnpm --filter api catalog:reproject`);
 * parity is `pnpm --filter api catalog:parity` (rows only). See
 * docs/catalog/README.md, "Rollback".
 */
console.error(
  'catalog:backfill is retired (CAT-7a): the catalog rows are the source of truth, ' +
    'so nothing is rebuilt from the retired menu JSON. For a rollback use ' +
    'catalog:reproject (rows -> JSON); for checks use catalog:parity.',
);
process.exitCode = 2;
