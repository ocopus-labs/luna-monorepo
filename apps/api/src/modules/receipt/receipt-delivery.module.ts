import { Module } from '@nestjs/common';
import { ReceiptDeliveryController } from './receipt-delivery.controller';
import { ReceiptDeliveryService } from './receipt-delivery.service';
import { WhatsappProvider } from './whatsapp/whatsapp.provider';
import { MailModule } from '../mail/mail.module';
import { NotificationConfigService } from '../notification/config/notification.config';
import { PdfService } from 'src/lib/common/services/pdf.service';

@Module({
  imports: [MailModule],
  controllers: [ReceiptDeliveryController],
  providers: [
    ReceiptDeliveryService,
    WhatsappProvider,
    NotificationConfigService,
    PdfService,
  ],
  exports: [ReceiptDeliveryService],
})
export class ReceiptDeliveryModule {}
