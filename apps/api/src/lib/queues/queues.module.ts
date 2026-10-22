import { Module } from '@nestjs/common';
import { BullModule } from '@nestjs/bullmq';
import { EmailProcessor } from './email.processor';
import { EmailQueueService } from './email-queue.service';
import { OrderEventsProcessor } from './order-events.processor';
import { NotificationsProcessor } from './notifications.processor';
import { SmsProcessor } from './sms.processor';
import { PushProcessor } from './push.processor';
import { OutboxPollerService } from './outbox-poller.service';
import {
  GUEST_NOTIFY_JOB_OPTIONS,
  GUEST_NOTIFY_QUEUE,
} from 'src/modules/guest-notify/guest-notify-queue';
import { ProductAnalyticsProcessor } from './product-analytics.processor';
import {
  PRODUCT_ANALYTICS_ATTEMPTS,
  PRODUCT_ANALYTICS_BACKOFF_MS,
} from './product-analytics-job';
import {
  ORDER_EVENTS_KEEP_COMPLETED,
  ORDER_EVENTS_KEEP_FAILED,
} from './order-event-job';
import { PrismaModule } from 'src/modules/prisma/prisma.module';
import { MailModule } from 'src/modules/mail/mail.module';
import { SubscriptionModule } from 'src/modules/subscription/subscription.module';
import { LoyaltyModule } from 'src/modules/loyalty/loyalty.module';
import { TwilioSmsProvider } from 'src/modules/notification/providers/twilio-sms.provider';
import { FirebasePushProvider } from 'src/modules/notification/providers/firebase-push.provider';
import { NotificationConfigService } from 'src/modules/notification/config/notification.config';
// The SMS worker rebuilds texts with the composers registered there.
import { NotificationModule } from 'src/modules/notification/notification.module';

@Module({
  imports: [
    BullModule.registerQueue(
      {
        name: 'email',
        defaultJobOptions: {
          attempts: 3,
          backoff: { type: 'exponential', delay: 5000 },
          removeOnComplete: 100,
          removeOnFail: 500,
        },
      },
      {
        name: 'order-events',
        defaultJobOptions: {
          attempts: 3,
          backoff: { type: 'exponential', delay: 3000 },
          // Also the jobId dedupe window between the listener and the outbox
          // poller (see order-event-job.ts): keep finished jobs long enough
          // that the poller's re-enqueue always finds the listener's job.
          removeOnComplete: ORDER_EVENTS_KEEP_COMPLETED,
          removeOnFail: ORDER_EVENTS_KEEP_FAILED,
        },
      },
      {
        name: 'notifications',
        defaultJobOptions: {
          attempts: 3,
          backoff: { type: 'exponential', delay: 5000 },
          removeOnComplete: 100,
          removeOnFail: 500,
        },
      },
      {
        name: 'sms',
        defaultJobOptions: {
          attempts: 3,
          backoff: { type: 'exponential', delay: 5000 },
          // Jobs carry ids only now, but ones queued before that held the
          // number and the words: kept by age too, so they don't linger.
          removeOnComplete: { age: 24 * 3600, count: 100 },
          removeOnFail: { age: 7 * 24 * 3600, count: 500 },
        },
      },
      {
        name: 'push',
        defaultJobOptions: {
          attempts: 3,
          backoff: { type: 'exponential', delay: 5000 },
          removeOnComplete: 100,
          removeOnFail: 500,
        },
      },
      {
        // CX11: booking rows from the outbox reach the guest notifications
        // queue (its processor lives in GuestNotifyModule).
        name: GUEST_NOTIFY_QUEUE,
        defaultJobOptions: GUEST_NOTIFY_JOB_OPTIONS,
      },
      {
        // PostHog person deletes after a staff erasure (PostHog plan PR 6).
        name: 'product-analytics',
        defaultJobOptions: {
          attempts: PRODUCT_ANALYTICS_ATTEMPTS,
          backoff: { type: 'exponential', delay: PRODUCT_ANALYTICS_BACKOFF_MS },
          // Kept a day: the dedupe window for the poller's re-enqueue.
          removeOnComplete: { age: 24 * 60 * 60, count: 1_000 },
          // A failed job is recorded in the platform audit log; removing it
          // frees its job id so the outbox row can be re-queued
          // (docs/compliance/posthog.md).
          removeOnFail: true,
        },
      },
    ),
    PrismaModule,
    MailModule,
    SubscriptionModule,
    LoyaltyModule,
    NotificationModule,
  ],
  providers: [
    EmailProcessor,
    EmailQueueService,
    OrderEventsProcessor,
    NotificationsProcessor,
    SmsProcessor,
    PushProcessor,
    OutboxPollerService,
    ProductAnalyticsProcessor,
    NotificationConfigService,
    TwilioSmsProvider,
    FirebasePushProvider,
  ],
  exports: [BullModule, EmailQueueService],
})
export class QueuesModule {}
