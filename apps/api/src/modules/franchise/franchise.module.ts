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
import { BrandPublishService } from './brand-publish.service';
import {
  OutletBrandController,
  OutletLifecycleController,
} from './outlet-lifecycle.controller';
import { OutletLifecycleService } from './outlet-lifecycle.service';
import { HqController } from './hq.controller';
import { HqReportingService } from './hq-reporting.service';
import { HqOversightService } from './hq-oversight.service';
import { HqPnlService } from './hq-pnl.service';
import { HqBalanceSheetService } from './hq-balance-sheet.service';
import { HqTeamController } from './hq-team.controller';
import { HqTeamService } from './hq-team.service';
import { AuditIntegrityModule } from 'src/modules/audit-integrity';
import { BulkImportModule } from 'src/modules/bulk-import';
import { BrandShareController } from './brand-share.controller';
import { BrandShareService } from './brand-share.service';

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
    // RX-42: HQ Activity's hash-chain check.
    AuditIntegrityModule,
    // ML-5: brand-level items import reuses the RX-16 pipeline.
    BulkImportModule,
    forwardRef(() => SubscriptionModule),
  ],
  // RX-35: OutletLifecycleController is listed first so its literal
  // `join` / `transfers` routes are matched before `:id` ones.
  controllers: [
    OutletLifecycleController,
    // RX-42: literal `invites/*` before the `:id` routes.
    HqTeamController,
    FranchiseController,
    // ML-5: literal `share`/`match`/`import` routes of the brand catalog.
    BrandShareController,
    BrandCatalogController,
    OutletBrandController,
    // RX-37: HQ reporting (`:id/hq/*`, read-only).
    HqController,
  ],
  providers: [
    FranchiseService,
    BrandCatalogService,
    // RX-40: per-outlet publish (revision + brand-size stock links).
    BrandPublishService,
    // ML-5: share with all locations, match outlet items.
    BrandShareService,
    OutletLifecycleService,
    HqReportingService,
    // RX-43: HQ transfers + purchasing oversight.
    HqOversightService,
    // RX-44: HQ profit and loss from the outlets' journals.
    HqPnlService,
    HqBalanceSheetService,
    HqTeamService,
  ],
  exports: [FranchiseService],
})
export class FranchiseModule {}
