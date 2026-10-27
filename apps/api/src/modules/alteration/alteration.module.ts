import { Module } from '@nestjs/common';
import { PrismaModule } from 'src/modules/prisma';
import { MenuModule } from 'src/modules/menu';
import { OrderModule } from 'src/modules/order';
import { MailModule } from 'src/modules/mail';
import { NotificationModule } from 'src/modules/notification';
import { GuestNotifyModule } from 'src/modules/guest-notify';
import { AuditLogService } from 'src/lib/common';
import { AlterationController } from './alteration.controller';
import { AlterationService } from './alteration.service';
import { AlterationNotifierService } from './alteration-notifier.service';

/**
 * RX-49: alteration tickets (commerce; offered to retail). `OrderModule` is a
 * plain import: a separate charge opens a bill through `createOrder`, and
 * nothing in orders points back here.
 */
@Module({
  imports: [
    PrismaModule,
    MenuModule,
    OrderModule,
    MailModule,
    NotificationModule,
    GuestNotifyModule,
  ],
  controllers: [AlterationController],
  providers: [AlterationService, AlterationNotifierService, AuditLogService],
  exports: [AlterationService],
})
export class AlterationModule {}
