import { Module } from '@nestjs/common';
import { BullModule } from '@nestjs/bullmq';
import { PrismaModule } from 'src/modules/prisma/prisma.module';
import { MailModule } from 'src/modules/mail/mail.module';
import { PushModule } from 'src/modules/push';
import { NotificationModule } from 'src/modules/notification';
import { CustomerAuthModule } from 'src/modules/customer-auth';
import { GUEST_NOTIFY_QUEUE } from './guest-notify-queue';
import { GuestPushService } from './guest-push.service';
import { GuestNotifyPrefsService } from './guest-notify-prefs.service';
import { GuestNotifyService } from './guest-notify.service';
import { GuestNotifyListener } from './guest-notify.listener';
import { GuestNotifyProcessor } from './guest-notify.processor';
import { GuestChannelsService } from './guest-channels.service';
import {
  GuestNotifyPrefsController,
  GuestPushController,
} from './guest-notify.controller';

/**
 * Guest notifications (CX10, consumer-pages-plan v2 §10): order, booking and
 * review-reply email and web push in the order's language, the account's
 * switches (`/account/notifications`), and the flagged channels that wait on
 * DLT / Meta approval (rider SMS, booking SMS, guest WhatsApp; all off).
 * Reuses the push module's VAPID sender and the mail module's templates.
 */
@Module({
  imports: [
    PrismaModule,
    MailModule,
    PushModule,
    NotificationModule,
    CustomerAuthModule,
    BullModule.registerQueue({
      name: GUEST_NOTIFY_QUEUE,
      defaultJobOptions: {
        attempts: 3,
        backoff: { type: 'exponential', delay: 2000 },
        // Kept a week: also the window in which a repeated event is a no-op.
        removeOnComplete: { age: 7 * 24 * 3600, count: 5000 },
        removeOnFail: { age: 7 * 24 * 3600, count: 1000 },
      },
    }),
  ],
  controllers: [GuestPushController, GuestNotifyPrefsController],
  providers: [
    GuestPushService,
    GuestNotifyPrefsService,
    GuestNotifyService,
    GuestNotifyListener,
    GuestNotifyProcessor,
    GuestChannelsService,
  ],
  exports: [GuestNotifyPrefsService, GuestChannelsService],
})
export class GuestNotifyModule {}
