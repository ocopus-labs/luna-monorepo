import { Module } from '@nestjs/common';
import { CatalogRepository } from './catalog.repository';

/**
 * The relational catalog (foundations plan §3). CAT-1 added the tables and
 * the tenant-scoping helper (`CatalogScope`); CAT-2 the explode/assemble
 * library (`catalog-shape.ts`), the parity normaliser and the backfill /
 * parity runs; CAT-3 the `CatalogRepository` every `MenuService` write goes
 * through (rows are the source of truth; `menu_items.categories` is a compat
 * copy regenerated in the same transaction). Reads move in CAT-4/5/6.
 */
@Module({
  providers: [CatalogRepository],
  exports: [CatalogRepository],
})
export class CatalogModule {}
