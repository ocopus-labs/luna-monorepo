import { Module } from '@nestjs/common';
import { AdminController } from './admin.controller';
import { AdminImpersonationController } from './admin-impersonation.controller';
import { AdminService } from './admin.service';
import { AdminStepUpService } from './admin-step-up.service';
import { AdminImpersonationService } from './admin-impersonation.service';
import { AdminTwoFactorGuard } from './admin-two-factor.guard';
import { PrismaModule } from 'src/modules/prisma/prisma.module';
import { SubscriptionModule } from 'src/modules/subscription/subscription.module';

@Module({
  // SubscriptionModule: admin billing actions go through the owner's billing
  // service (BE-PA-10), ownership transfer follows billing (§3.6), the
  // webhook Retry re-runs the handler (BE-PA-14), and notices go through
  // BillingNoticeService. It doesn't import us. MaintenanceModule is global.
  imports: [PrismaModule, SubscriptionModule],
  controllers: [AdminController, AdminImpersonationController],
  providers: [
    AdminService,
    AdminStepUpService,
    AdminImpersonationService,
    AdminTwoFactorGuard,
  ],
  exports: [AdminService],
})
export class AdminModule {}
