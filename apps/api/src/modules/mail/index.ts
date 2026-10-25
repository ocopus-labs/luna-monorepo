// Mail module exports
export { MailModule } from './mail.module';
export { MailService, MailQuotaPausedError } from './mail.service';
export { MailConfigService } from './mail-config.service';
export type {
  EmailAttachment,
  SendEmailOptions,
  SendEmailResponse,
} from './interfaces/mail.interface';
export type { BillingNoticeData } from './templates/billing-notice.template';
export { mailConfig } from './config/mail.config';
export type { DailySummaryEmailData } from './templates/daily-summary.template';
