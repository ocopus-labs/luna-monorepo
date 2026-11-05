import { Module } from '@nestjs/common';
import { PrismaModule } from 'src/modules/prisma';
import { CashDrawerModule } from 'src/modules/cash-drawer';
import { MailModule } from 'src/modules/mail';
import { NotificationModule } from 'src/modules/notification';
import { GuestNotifyModule } from 'src/modules/guest-notify';
import { PdfService } from 'src/lib/common/services/pdf.service';
import { ReceivablesController } from './receivables.controller';
import { ReceivablesService } from './receivables.service';
import {
  DuesReminderController,
  StatementPublicController,
} from './dues-reminder.controller';
import { DuesReminderService } from './dues-reminder.service';
import { DuesReminderSender } from './dues-reminder-sender';
import { DuesReminderScheduler } from './dues-reminder.scheduler';
import { StatementLinkService } from './statement-link.service';

/**
 * RX-31: receivables on account (commerce). RX-69: dues reminders and the
 * customer's public statement link (email now; SMS and WhatsApp through the
 * guest channels, behind their DLT / Meta template flags).
 */
@Module({
  imports: [
    PrismaModule,
    CashDrawerModule,
    MailModule,
    NotificationModule,
    GuestNotifyModule,
  ],
  controllers: [
    ReceivablesController,
    DuesReminderController,
    StatementPublicController,
  ],
  providers: [
    ReceivablesService,
    PdfService,
    StatementLinkService,
    DuesReminderSender,
    DuesReminderService,
    DuesReminderScheduler,
  ],
  exports: [ReceivablesService, DuesReminderService],
})
export class ReceivablesModule {}
