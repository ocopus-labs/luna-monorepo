import { Module } from '@nestjs/common';
import { PaymentCredentialsService } from './payment-credentials.service';
import { AuditLogService } from 'src/lib/common';

@Module({
  providers: [PaymentCredentialsService, AuditLogService],
  exports: [PaymentCredentialsService],
})
export class PaymentCredentialsModule {}
