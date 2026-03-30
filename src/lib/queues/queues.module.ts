import { Module } from '@nestjs/common';
import { BullModule } from '@nestjs/bullmq';
import { EmailProcessor } from './email.processor';
import { WebhookRetryProcessor } from './webhook-retry.processor';
import { PrismaModule } from 'src/modules/prisma/prisma.module';
import { MailModule } from 'src/modules/mail/mail.module';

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
    ),
    PrismaModule,
    MailModule,
  ],
  providers: [EmailProcessor, WebhookRetryProcessor],
  exports: [BullModule],
})
export class QueuesModule {}
