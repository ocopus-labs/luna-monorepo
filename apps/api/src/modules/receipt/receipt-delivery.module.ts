import { Module } from '@nestjs/common';
import { ReceiptDeliveryController } from './receipt-delivery.controller';
import { ReceiptDeliveryService } from './receipt-delivery.service';
import { MailModule } from '../mail/mail.module';
import { PdfService } from 'src/lib/common/services/pdf.service';

@Module({
  imports: [MailModule],
  controllers: [ReceiptDeliveryController],
  providers: [ReceiptDeliveryService, PdfService],
  exports: [ReceiptDeliveryService],
})
export class ReceiptDeliveryModule {}
