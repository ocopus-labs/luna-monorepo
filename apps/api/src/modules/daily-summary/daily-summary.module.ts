import { Logger, Module } from '@nestjs/common';
import { BullModule } from '@nestjs/bullmq';
import { PrismaModule } from '../prisma/prisma.module';
import { MailModule } from '../mail/mail.module';
import { PaymentModule } from '../payment/payment.module';
import {
  WhatsappProvider,
  createWhatsappProvider,
  readWhatsappConfig,
} from 'src/lib/whatsapp';
import { DailySummaryController } from './daily-summary.controller';
import { AccountDailySummaryController } from './account-daily-summary.controller';
import { WhatsappWebhookController } from './whatsapp-webhook.controller';
import { DailySummarySettingsService } from './daily-summary-settings.service';
import { NotificationRecipientService } from './notification-recipient.service';
import { DailySummaryDataService } from './daily-summary-data.service';
import {
  DailySummarySenderService,
  WHATSAPP_SEND_QUEUE,
} from './daily-summary-sender.service';
import { DailySummaryScheduler } from './daily-summary.scheduler';
import { WhatsappSendProcessor } from './whatsapp-send.processor';
import { WhatsappWebhookService } from './whatsapp-webhook.service';

/** The provider the env selects; problems are logged once, without values. */
function whatsappProviderFactory(): WhatsappProvider {
  const config = readWhatsappConfig();
  const logger = new Logger('WhatsappConfig');
  for (const p of config.problems) logger.warn(p);
  const provider = createWhatsappProvider(config);
  logger.log(`WhatsApp provider: ${provider.name}`);
  return provider;
}

/**
 * The owner's daily summary on WhatsApp and email (restroiq-gaps-brief §1,
 * phase A, WA-02..WA-06): settings and recipients under Settings ›
 * Notifications, Account › Notifications stop rows, the scheduler and the
 * `whatsapp-send` queue, and Meta's webhook.
 */
@Module({
  imports: [
    PrismaModule,
    MailModule,
    PaymentModule,
    BullModule.registerQueue({
      name: WHATSAPP_SEND_QUEUE,
      defaultJobOptions: {
        // R8: three tries with backoff, then the email copy that day.
        attempts: 3,
        backoff: { type: 'exponential', delay: 60_000 },
        removeOnComplete: 1000,
        removeOnFail: 1000,
      },
    }),
  ],
  controllers: [
    DailySummaryController,
    AccountDailySummaryController,
    WhatsappWebhookController,
  ],
  providers: [
    { provide: WhatsappProvider, useFactory: whatsappProviderFactory },
    DailySummarySettingsService,
    NotificationRecipientService,
    DailySummaryDataService,
    DailySummarySenderService,
    DailySummaryScheduler,
    WhatsappSendProcessor,
    WhatsappWebhookService,
  ],
  exports: [WhatsappProvider, DailySummarySenderService],
})
export class DailySummaryModule {}
