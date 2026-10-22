import { Module } from '@nestjs/common';
import { BullModule } from '@nestjs/bullmq';
import { PrismaModule } from 'src/modules/prisma/prisma.module';
import { PushConfigService } from './config/push-config.service';
import { PushController } from './push.controller';
import { PushBusinessController } from './push-business.controller';
import { PushService } from './push.service';
import { PushDispatchService } from './push-dispatch.service';
import { PushEventsListener } from './push-events.listener';
import { PushFanoutProcessor, PushSendProcessor } from './push.processors';
import { PUSH_FANOUT_QUEUE, PUSH_SEND_QUEUE } from './push-queues';

/**
 * Push notifications, all channels (PUSH-01′..05, NAT-02): Web Push (VAPID),
 * FCM HTTP v1 and APNs, behind one fan-out. See pwa-brief §6 and
 * native-apps-brief §6. The old `FirebasePushProvider` / `DeviceToken` path
 * in the notification module is retired separately (PUSH-10).
 */
@Module({
  imports: [
    PrismaModule,
    BullModule.registerQueue(
      {
        name: PUSH_FANOUT_QUEUE,
        defaultJobOptions: {
          attempts: 3,
          backoff: { type: 'exponential', delay: 2000 },
          // Also the job-id dedupe window: about the last 500 fan-outs.
          removeOnComplete: 500,
          removeOnFail: 500,
        },
      },
      {
        name: PUSH_SEND_QUEUE,
        defaultJobOptions: {
          attempts: 3,
          backoff: { type: 'exponential', delay: 2000 },
          removeOnComplete: 1000,
          removeOnFail: 1000,
        },
      },
    ),
  ],
  controllers: [PushController, PushBusinessController],
  providers: [
    PushConfigService,
    PushService,
    PushDispatchService,
    PushEventsListener,
    PushFanoutProcessor,
    PushSendProcessor,
  ],
  // CX10: the guest notifications reuse the senders (VAPID, one config read).
  exports: [PushService, PushConfigService],
})
export class PushModule {}
