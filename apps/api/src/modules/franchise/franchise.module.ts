import { Module, forwardRef } from '@nestjs/common';
import { FranchiseController } from './franchise.controller';
import { FranchiseService } from './franchise.service';
import { PrismaModule } from 'src/modules/prisma';
import { BusinessModule } from 'src/modules/business';
import { SubscriptionModule } from 'src/modules/subscription';
import { UploadModule } from 'src/lib/common/upload';
import { CatalogModule } from 'src/modules/catalog';
import { MenuModule } from 'src/modules/menu';
import { InventoryModule } from 'src/modules/inventory';
import { BrandCatalogController } from './brand-catalog.controller';
import { BrandCatalogService } from './brand-catalog.service';
import {
  OutletBrandController,
  OutletLifecycleController,
} from './outlet-lifecycle.controller';
import { OutletLifecycleService } from './outlet-lifecycle.service';
import { HqController } from './hq.controller';
import { HqReportingService } from './hq-reporting.service';

@Module({
  // BusinessModule so franchise location creation reuses the single, complete
  // business-create path instead of a divergent copy. SubscriptionModule for
  // the plan gate on franchise creation (forwardRef mirrors BusinessModule --
  // the subscription graph reaches back into business). UploadModule so the
  // franchise's own logo goes to Cloudinary rather than into a Postgres column.
  imports: [
    PrismaModule,
    BusinessModule,
    UploadModule,
    // LOC-1: joins/leaves bump the outlet's catalog revision.
    CatalogModule,
    // CAT-8a: brand-catalog writes reuse the CAT-3 menu mutations.
    MenuModule,
    // CAT-8b: an adopt recomputes the outlet's stock states in its transaction.
    InventoryModule,
    forwardRef(() => SubscriptionModule),
  ],
  // RX-35: OutletLifecycleController is listed first so its literal
  // `join` / `transfers` routes are matched before `:id` ones.
  controllers: [
    OutletLifecycleController,
    FranchiseController,
    BrandCatalogController,
    OutletBrandController,
    // RX-37: HQ reporting (`:id/hq/*`, read-only).
    HqController,
  ],
  providers: [
    FranchiseService,
    BrandCatalogService,
    OutletLifecycleService,
    HqReportingService,
  ],
  exports: [FranchiseService],
})
export class FranchiseModule {}
