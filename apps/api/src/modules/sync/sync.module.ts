import { Module } from '@nestjs/common';
import { PrismaModule } from 'src/modules/prisma/prisma.module';
import { OrderModule } from 'src/modules/order/order.module';
import { PaymentModule } from 'src/modules/payment/payment.module';
import { OfflineModule } from 'src/modules/offline/offline.module';
import { SyncController } from './sync.controller';
import { SyncService } from './sync.service';
import { SyncRetentionService } from './sync-retention.service';
import { SyncPricingController } from './sync-pricing.controller';
import { SyncReviewController } from './sync-review.controller';
import { SyncReviewService } from './sync-review.service';

/**
 * Offline sync, server side (OFF-03a): the batch endpoint that replays a
 * shared device's signed commands through the order and payment services,
 * and (OFF-04) the manager review queue for the orders it flagged.
 */
@Module({
  imports: [PrismaModule, OrderModule, PaymentModule, OfflineModule],
  controllers: [SyncController, SyncReviewController, SyncPricingController],
  providers: [SyncService, SyncRetentionService, SyncReviewService],
  exports: [SyncService, SyncReviewService],
})
export class SyncModule {}
