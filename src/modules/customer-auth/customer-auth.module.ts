import { Module } from '@nestjs/common';
import { PrismaModule } from '../prisma/prisma.module';
import { PrismaService } from '../prisma/prisma.service';
import { SmsModule } from '../../lib/sms';
import { SmsSender } from '../../lib/sms';
import {
  createCustomerAuthConfig,
  CustomerOtpRateLimiter,
} from '../../lib/auth';
import { CustomerLinkerService } from './customer-linker.service';
import { CustomerAuthGuard } from '../../lib/common/guards/customer-auth.guard';
import { CheckoutAuthGuard } from './checkout-auth.guard';
import { OptionalCustomerAuthGuard } from './optional-customer-auth.guard';
import { CustomerMeService } from './customer-me.service';
import { CustomerMeController } from './customer-me.controller';
import { EndCustomerDataExportService } from './end-customer-data-export.service';
import { EndCustomerAnonymizationService } from './end-customer-anonymization.service';
import { EndCustomerRetentionService } from './end-customer-retention.service';
import { CUSTOMER_AUTH_INSTANCE } from './customer-auth.tokens';

export { CUSTOMER_AUTH_INSTANCE };

// TODO(observability): add metric counters (customer_auth_otp_sent_total, signin_total, phone_collision_total, walkin_autolink_total) when a prom-client / OpenTelemetry registry is wired for the backend.

@Module({
  imports: [PrismaModule, SmsModule],
  controllers: [CustomerMeController],
  providers: [
    CustomerOtpRateLimiter,
    CustomerLinkerService,
    CustomerAuthGuard,
    CheckoutAuthGuard,
    OptionalCustomerAuthGuard,
    CustomerMeService,
    EndCustomerDataExportService,
    EndCustomerAnonymizationService,
    EndCustomerRetentionService,
    {
      provide: CUSTOMER_AUTH_INSTANCE,
      useFactory: (
        prisma: PrismaService,
        sms: SmsSender,
        limiter: CustomerOtpRateLimiter,
        // eslint-disable-next-line @typescript-eslint/no-unsafe-argument
      ) => createCustomerAuthConfig(prisma as any, sms, limiter),
      inject: [PrismaService, SmsSender, CustomerOtpRateLimiter],
    },
  ],
  exports: [
    CUSTOMER_AUTH_INSTANCE,
    CustomerOtpRateLimiter,
    CustomerLinkerService,
    CustomerAuthGuard,
    CheckoutAuthGuard,
    OptionalCustomerAuthGuard,
    CustomerMeService,
  ],
})
export class CustomerAuthModule {}
