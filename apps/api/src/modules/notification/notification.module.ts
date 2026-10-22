import { Module } from '@nestjs/common';
import { BullModule } from '@nestjs/bullmq';
import { PrismaModule } from 'src/modules/prisma/prisma.module';
import { NotificationService } from './notification.service';
import { NotificationController } from './notification.controller';
import { NotificationConfigService } from './config/notification.config';
import { TwilioSmsProvider } from './providers/twilio-sms.provider';
import { FirebasePushProvider } from './providers/firebase-push.provider';
import { OrderNotificationListener } from './order-notification.listener';
import { SmsComposerRegistry } from './sms-job';

/**
 * SMS and the notification history. Push moved to `modules/push`
 * (PUSH-01′..05, NAT-02); stock count variance alerts (E4) are sent there.
 *
 * TODO(PUSH-10, pwa-brief §6.11 / phase B3, after this merges): delete
 * `FirebasePushProvider`, `firebase-admin`, the `FIREBASE_*` env, the `push`
 * queue and `PushProcessor`, the device-token endpoints and DTOs and
 * `NotificationService.sendPush` (its last caller is the MCP `send-push`
 * tool, which moves to the push module or goes), then drop `device_tokens`
 * in its own migration.
 */
@Module({
  imports: [
    PrismaModule,
    BullModule.registerQueue({ name: 'sms' }),
    BullModule.registerQueue({ name: 'push' }),
    BullModule.registerQueue({ name: 'email' }),
  ],
  controllers: [NotificationController],
  providers: [
    NotificationService,
    NotificationConfigService,
    TwilioSmsProvider,
    FirebasePushProvider,
    OrderNotificationListener,
    SmsComposerRegistry,
  ],
  exports: [NotificationService, SmsComposerRegistry],
})
export class NotificationModule {}
