import { Module } from '@nestjs/common';
import { BullModule } from '@nestjs/bullmq';
import { EmailProcessor } from './email.processor';
import { EmailQueueService } from './email-queue.service';
import { WebhookRetryProcessor } from './webhook-retry.processor';
import { OrderEventsProcessor } from './order-events.processor';
import { NotificationsProcessor } from './notifications.processor';
import { OutboxPollerService } from './outbox-poller.service';
import { PrismaModule } from 'src/modules/prisma/prisma.module';
import { MailModule } from 'src/modules/mail/mail.module';
import { SubscriptionModule } from 'src/modules/subscription/subscription.module';
import { LoyaltyModule } from 'src/modules/loyalty/loyalty.module';
import { AnalyticsModule } from 'src/modules/analytics/analytics.module';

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
        name: 'webhook-retry',
        defaultJobOptions: {
          attempts: 5,
          backoff: { type: 'exponential', delay: 60000 },
          removeOnComplete: 50,
          removeOnFail: 200,
        },
      },
      {
        name: 'order-events',
        defaultJobOptions: {
          attempts: 3,
          backoff: { type: 'exponential', delay: 3000 },
          removeOnComplete: 200,
          removeOnFail: 500,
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
    ),
    PrismaModule,
    MailModule,
    SubscriptionModule,
    LoyaltyModule,
    AnalyticsModule,
  ],
  providers: [
    EmailProcessor,
    EmailQueueService,
    WebhookRetryProcessor,
    OrderEventsProcessor,
    NotificationsProcessor,
    OutboxPollerService,
  ],
  exports: [BullModule, EmailQueueService],
})
export class QueuesModule {}
