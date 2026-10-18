import { Module } from '@nestjs/common';
import { MailModule } from 'src/modules/mail';
import { PrismaModule } from 'src/modules/prisma/prisma.module';
import {
  AdminLegalHoldController,
  AdminPrivacyRequestController,
  BusinessPrivacyRequestController,
  PublicPrivacyRequestController,
} from './privacy-request.controller';
import { PrivacyIntakeService } from './privacy-intake.service';
import { PrivacyRequestService } from './privacy-request.service';

/**
 * The data-subject request ledger's routes (compliance PR-4): the public
 * request form, Luna's admin queue and legal hold, and each restaurant's
 * queue of its guests' requests.
 */
@Module({
  imports: [PrismaModule, MailModule],
  controllers: [
    PublicPrivacyRequestController,
    AdminPrivacyRequestController,
    AdminLegalHoldController,
    BusinessPrivacyRequestController,
  ],
  providers: [PrivacyRequestService, PrivacyIntakeService],
  exports: [PrivacyRequestService],
})
export class PrivacyRequestModule {}
