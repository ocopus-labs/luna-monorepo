import { Module } from '@nestjs/common';
import { BullModule } from '@nestjs/bullmq';
import { PrismaModule } from 'src/modules/prisma/prisma.module';
import { MailModule } from 'src/modules/mail/mail.module';
import { PushModule } from 'src/modules/push';
import { NotificationModule } from 'src/modules/notification';
import { CustomerAuthModule } from 'src/modules/customer-auth';
import {
  GUEST_NOTIFY_JOB_OPTIONS,
  GUEST_NOTIFY_QUEUE,
} from './guest-notify-queue';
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
      defaultJobOptions: GUEST_NOTIFY_JOB_OPTIONS,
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
