import { Module } from '@nestjs/common';
import { PrismaModule } from 'src/modules/prisma/prisma.module';
import { OrderModule } from 'src/modules/order/order.module';
import { PaymentModule } from 'src/modules/payment/payment.module';
import { SyncController } from './sync.controller';
import { SyncService } from './sync.service';
import { SyncRetentionService } from './sync-retention.service';

/**
 * Offline sync, server side (OFF-03a): the batch endpoint that replays a
 * shared device's signed commands through the order and payment services.
 */
@Module({
  imports: [PrismaModule, OrderModule, PaymentModule],
  controllers: [SyncController],
  providers: [SyncService, SyncRetentionService],
  exports: [SyncService],
})
export class SyncModule {}
