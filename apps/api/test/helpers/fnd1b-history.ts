/**
 * Specs that replay an old migration's SQL into an in-memory Postgres (PGlite)
 * to pin today's table shapes: migrations before FND-1b (physical rename,
 * `20261212100000_physical_business_rename`) create `restaurant_id` columns
 * and reference `restaurants`. This returns that SQL as it reads after the
 * rename, so the spec's tables match what the code queries now.
 *
 * Allowed by `src/lib/db/business-column-names.spec.ts` (the only test file
 * that may name the old column).
 */
export function asRenamedByFnd1b(migrationSql: string): string {
  return migrationSql
    .replace(/restaurant_id/g, 'business_id')
    .replace(/"restaurants"/g, '"businesses"');
}
