import { Module } from '@nestjs/common';
import { PaymentCredentialsService } from './payment-credentials.service';
import { PaymentCredentialsController } from './payment-credentials.controller';
import { AuditLogService } from 'src/lib/common';

@Module({
  controllers: [PaymentCredentialsController],
  providers: [PaymentCredentialsService, AuditLogService],
  exports: [PaymentCredentialsService],
})
export class PaymentCredentialsModule {}
