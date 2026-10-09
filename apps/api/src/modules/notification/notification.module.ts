import { Module } from '@nestjs/common';
import { BullModule } from '@nestjs/bullmq';
import { PrismaModule } from 'src/modules/prisma/prisma.module';
import { NotificationService } from './notification.service';
import { NotificationController } from './notification.controller';
import { NotificationConfigService } from './config/notification.config';
import { TwilioSmsProvider } from './providers/twilio-sms.provider';
import { FirebasePushProvider } from './providers/firebase-push.provider';
import { OrderNotificationListener } from './order-notification.listener';
import { InventoryNotificationListener } from './inventory-notification.listener';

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
    InventoryNotificationListener,
  ],
  exports: [NotificationService],
})
export class NotificationModule {}
