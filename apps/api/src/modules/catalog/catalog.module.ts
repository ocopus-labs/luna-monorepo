import { Module } from '@nestjs/common';

/**
 * The relational catalog (foundations plan §3). CAT-1 added the tables and
 * the tenant-scoping helper (`CatalogScope`); CAT-2 the explode/assemble
 * library (`catalog-shape.ts`), the parity normaliser and the backfill /
 * parity runs used by `scripts/backfill-catalog-rows.ts` and
 * `scripts/catalog-parity.ts`. No provider yet: the app reads and writes the
 * menu module's JSON (`menu_items.categories`) only, until CAT-3/CAT-4.
 */
@Module({})
export class CatalogModule {}
