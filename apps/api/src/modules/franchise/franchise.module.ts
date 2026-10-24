import { Module, forwardRef } from '@nestjs/common';
import { FranchiseController } from './franchise.controller';
import { FranchiseService } from './franchise.service';
import { PrismaModule } from '../prisma/prisma.module';
import { BusinessModule } from '../business/business.module';
import { SubscriptionModule } from '../subscription/subscription.module';
import { UploadModule } from 'src/lib/common/upload';
import { CatalogModule } from 'src/modules/catalog';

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
    forwardRef(() => SubscriptionModule),
  ],
  controllers: [FranchiseController],
  providers: [FranchiseService],
  exports: [FranchiseService],
})
export class FranchiseModule {}
