import { Module } from '@nestjs/common';
import { MailModule } from 'src/modules/mail/mail.module';
import { BusinessOffboardingService } from './business-offboarding.service';
import { InactiveGuestService } from './inactive-guest.service';
import { RetentionService } from './retention.service';

/** Retention engine and tenant offboarding (compliance PR-3). No routes. */
@Module({
  imports: [MailModule],
  providers: [
    RetentionService,
    InactiveGuestService,
    BusinessOffboardingService,
  ],
  exports: [RetentionService, BusinessOffboardingService],
})
export class RetentionModule {}
