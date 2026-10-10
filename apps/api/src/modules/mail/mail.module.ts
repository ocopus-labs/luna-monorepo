import { Module } from '@nestjs/common';
import { MailService } from './mail.service';
import { MailConfigService } from './mail-config.service';

/**
 * Outbound email. There is no HTTP surface: `/mail/*` let any super admin
 * send raw HTML to any address (BE-PA-29) and was removed.
 */
@Module({
  providers: [MailService, MailConfigService],
  exports: [MailService, MailConfigService],
})
export class MailModule {}
