import { Module, forwardRef } from '@nestjs/common';
import { FranchiseController } from './franchise.controller';
import { FranchiseService } from './franchise.service';
import { PrismaModule } from '../prisma/prisma.module';
import { BusinessModule } from '../business/business.module';
import { SubscriptionModule } from '../subscription/subscription.module';
import { UploadModule } from 'src/lib/common/upload';
import { CatalogModule } from 'src/modules/catalog';
import { MenuModule } from 'src/modules/menu';
import { InventoryModule } from 'src/modules/inventory';
import { BrandCatalogController } from './brand-catalog.controller';
import { BrandCatalogService } from './brand-catalog.service';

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
  controllers: [FranchiseController, BrandCatalogController],
  providers: [FranchiseService, BrandCatalogService],
  exports: [FranchiseService],
})
export class FranchiseModule {}
