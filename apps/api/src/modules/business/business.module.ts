import { Module, forwardRef } from '@nestjs/common';
import { CapabilitiesModule } from '../capabilities/capabilities.module';
import { BusinessController } from './business.controller';
import { BusinessService } from './business.service';
import { BusinessPrivacyController } from './business-privacy.controller';
import { BusinessPrivacyService } from './business-privacy.service';
import { PrismaModule } from '../prisma/prisma.module';
import { UploadModule } from 'src/lib/common/upload';
import { SubscriptionModule } from '../subscription/subscription.module';
import { AuditLogService } from 'src/lib/common';
import { CatalogModule } from 'src/modules/catalog';

@Module({
  imports: [
    PrismaModule,
    UploadModule,
    CapabilitiesModule,
    // LOC-1: a franchise member's currency change bumps its catalog revision.
    CatalogModule,
    forwardRef(() => SubscriptionModule),
  ],
  controllers: [BusinessController, BusinessPrivacyController],
  providers: [BusinessService, BusinessPrivacyService, AuditLogService],
  exports: [BusinessService],
})
export class BusinessModule {}
