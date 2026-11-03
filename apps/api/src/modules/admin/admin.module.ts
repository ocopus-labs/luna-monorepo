import { Module } from '@nestjs/common';
import { AdminController } from './admin.controller';
import { AdminMetricsController } from './admin-metrics.controller';
import { AdminPlatformChartsService } from './admin-platform-charts.service';
import { AdminMetricsService } from './admin-metrics.service';
import { AdminImpersonationController } from './admin-impersonation.controller';
import { AdminStorefrontController } from './admin-storefront.controller';
import { AdminReviewsController } from './admin-reviews.controller';
import { AdminService } from './admin.service';
import { AdminStepUpService } from './admin-step-up.service';
import { AdminImpersonationService } from './admin-impersonation.service';
import { AdminTwoFactorGuard } from './admin-two-factor.guard';
import { PrismaModule } from 'src/modules/prisma/prisma.module';
import { SubscriptionModule } from 'src/modules/subscription/subscription.module';
import { StorefrontModule } from 'src/modules/storefront';
import { ReviewModule } from 'src/modules/review';

@Module({
  // SubscriptionModule: admin billing actions go through the owner's billing
  // service (BE-PA-10), ownership transfer follows billing (§3.6), the
  // webhook Retry re-runs the handler (BE-PA-14), and notices go through
  // BillingNoticeService. It doesn't import us. MaintenanceModule is global.
  // StorefrontModule: the guest page takedown (GC4).
  // ReviewModule: hidden reviews and restore (CX8).
  imports: [PrismaModule, SubscriptionModule, StorefrontModule, ReviewModule],
  controllers: [
    AdminController,
    AdminMetricsController,
    AdminImpersonationController,
    AdminStorefrontController,
    AdminReviewsController,
  ],
  providers: [
    AdminService,
    AdminMetricsService,
    AdminPlatformChartsService,
    AdminStepUpService,
    AdminImpersonationService,
    AdminTwoFactorGuard,
  ],
  exports: [AdminService, AdminMetricsService],
})
export class AdminModule {}
