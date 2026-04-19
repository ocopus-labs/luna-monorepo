import { Module } from '@nestjs/common';
import { PrismaModule } from '../prisma/prisma.module';
import { PrismaService } from '../prisma/prisma.service';
import { SmsModule } from '../../lib/sms';
import { SmsSender } from '../../lib/sms';
import {
  createCustomerAuthConfig,
  CustomerOtpRateLimiter,
} from '../../lib/auth';

export const CUSTOMER_AUTH_INSTANCE = Symbol('CUSTOMER_AUTH_INSTANCE');

@Module({
  imports: [PrismaModule, SmsModule],
  providers: [
    CustomerOtpRateLimiter,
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
  exports: [CUSTOMER_AUTH_INSTANCE, CustomerOtpRateLimiter],
})
export class CustomerAuthModule {}
