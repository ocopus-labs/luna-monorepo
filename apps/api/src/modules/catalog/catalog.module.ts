import { Module } from '@nestjs/common';
import { CatalogReader } from './catalog-reader';
import { CatalogRepository } from './catalog.repository';
import { BrandCatalogRepository } from './catalog-brand.repository';
import { CatalogAdoptRepository } from './catalog-adopt';
import { CatalogOverrideController } from './catalog-override.controller';
import { CatalogOverrideService } from './catalog-override.service';
import { AuditLogService } from 'src/lib/common/services/audit-log.service';

/**
 * The relational catalog (foundations plan §3). CAT-1 added the tables and
 * the tenant-scoping helper (`CatalogScope`); CAT-2 the explode/assemble
 * library (`catalog-shape.ts`), the parity normaliser and the backfill /
 * parity runs; CAT-3 the `CatalogRepository` every `MenuService` write goes
 * through (rows are the source of truth; `menu_items.categories` is a compat
 * copy regenerated in the same transaction); CAT-4 the `CatalogReader` the
 * core reads (menu, items, barcode/SKU, order pricing) use; CAT-5 the guest,
 * storefront and lookup reads; CAT-6 the reporting, inventory, admin and
 * seed paths (`catalog-seed.ts`); CAT-8 the brand catalog writer and the
 * policy-checked outlet overrides (`BrandCatalogRepository`); CAT-8b "adopt
 * into brand" and the item aliases reports group through
 * (`CatalogAdoptRepository`).
 */
@Module({
  controllers: [CatalogOverrideController],
  providers: [
    CatalogRepository,
    CatalogReader,
    BrandCatalogRepository,
    CatalogAdoptRepository,
    CatalogOverrideService,
    AuditLogService,
  ],
  exports: [
    CatalogRepository,
    CatalogReader,
    BrandCatalogRepository,
    CatalogAdoptRepository,
  ],
})
export class CatalogModule {}
