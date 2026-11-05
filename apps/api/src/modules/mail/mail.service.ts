import {
  EMAIL_COPY,
  type NoticeCopy,
  type OtpEmailType,
} from '../../lib/i18n/email-copy';
import { pick, type ServerLocale } from '../../lib/i18n/locale';
import { PRODUCT_NAME } from '../../lib/branding/brand';
import { Injectable, Logger, OnModuleInit } from '@nestjs/common';
import { Resend } from 'resend';
import { maskEmail } from 'src/lib/common/utils/pii-mask';
import {
  EmailAttachment,
  SendEmailOptions,
  SendEmailResponse,
} from './interfaces/mail.interface';
import { MailConfigService } from './mail-config.service';
import {
  verificationEmailTemplate,
  passwordResetEmailTemplate,
  passwordChangedEmailTemplate,
  notificationEmailTemplate,
  invoiceEmailTemplate,
  paymentReceiptTemplate,
  subscriptionActivatedTemplate,
  paymentSuccessTemplate,
  paymentFailedTemplate,
  subscriptionCancelledTemplate,
  trialEndingTemplate,
  type WelcomeEmailData,
  type VerificationEmailData,
  type PasswordResetEmailData,
  type PasswordChangedEmailData,
  type NotificationEmailData,
  type InvoiceData,
  type PaymentReceiptData,
  type SubscriptionActivatedData,
  type PaymentSuccessData,
  type PaymentFailedData,
  type SubscriptionCancelledData,
  type TrialEndingData,
  type TemplateConfig,
} from './templates';
import {
  billingNoticeTemplate,
  type BillingNoticeData,
} from './templates/billing-notice.template';
import {
  dailySummaryEmailTemplate,
  type DailySummaryEmailData,
} from './templates/daily-summary.template';

/**
 * Thrown while Resend reports its daily/monthly quota exhausted (and on the
 * call that hits it). Nothing was delivered; callers that queue mail (campaign
 * dispatch) treat it as "defer until `until`", never as sent or as a
 * permanent failure.
 */
export class MailQuotaPausedError extends Error {
  readonly code = 'MAIL_QUOTA_PAUSED';
  constructor(readonly until: Date) {
    super(`Email quota exhausted; sending paused until ${until.toISOString()}`);
    this.name = 'MailQuotaPausedError';
  }
}

/** `Name <addr>` from a display name and MAIL_FROM (which may carry one). */
function withFromName(from: string, name: string | undefined): string {
  const clean = name?.replace(/[\r\n"<>]/g, '').trim();
  if (!clean) return from;
  const m = /<([^>]+)>/.exec(from);
  const address = (m ? m[1] : from).trim();
  return `"${clean}" <${address}>`;
}

@Injectable()
export class MailService implements OnModuleInit {
  private readonly logger = new Logger(MailService.name);
  private resend: Resend;
  private isConfigured = false;
  /** Epoch ms until which sends are paused after Resend reported a quota hit. */
  private quotaPausedUntil = 0;
  private templateConfig: Partial<TemplateConfig>;

  constructor(private mailConfigService: MailConfigService) {
    this.templateConfig = {
      appName: this.mailConfigService.appName,
      appUrl: this.mailConfigService.appUrl || 'http://localhost:5173',
      supportEmail: this.mailConfigService.supportEmail,
      markUrl: this.mailConfigService.markUrl,
    };
  }

  onModuleInit() {
    const apiKey = this.mailConfigService.apiKey;
    if (!apiKey) {
      this.logger.warn(
        'RESEND_API_KEY is not set. Mail service will not work properly.',
      );
      this.isConfigured = false;
      return;
    }
    this.resend = new Resend(apiKey);
    this.isConfigured = true;
    this.logger.log('Mail service initialized successfully');
  }

  private ensureConfigured(): void {
    if (!this.isConfigured) {
      throw new Error(
        'Mail service is not configured. Please set RESEND_API_KEY environment variable.',
      );
    }
  }

  /**
   * MAIL_DELIVERY=off: nothing leaves the process. Outside production the
   * text body is logged so OTPs and links stay usable in local dev.
   */
  private suppress(options: SendEmailOptions): SendEmailResponse {
    this.logger.log(
      `Email suppressed (MAIL_DELIVERY=off): "${options.subject}" to ${maskEmail(options.to)}`,
    );
    if (!this.mailConfigService.isProduction && options.text) {
      // Unsubscribe links are live credentials (they never expire), and a
      // statement link (RX-69) opens a customer's account: redact both.
      this.logger.debug(
        options.text
          .replace(/\/unsubscribe\/[A-Za-z0-9._-]+/g, '/unsubscribe/[redacted]')
          .replace(/\/(statement|s)\/[A-Za-z0-9_%-]{20,}/g, '/$1/[redacted]'),
      );
    }
    return {
      success: true,
      message: 'Email delivery is off (MAIL_DELIVERY=off)',
    };
  }

  /**
   * A daily/monthly quota error means every further send fails too, so stop
   * calling Resend until the quota window resets (UTC) instead of hammering it.
   * Rate limits are per-second and transient — those are not paused.
   */
  private pauseOnQuota(errorName: string | undefined): boolean {
    const now = new Date();
    let until: number | null = null;
    if (errorName === 'daily_quota_exceeded') {
      until = Date.UTC(
        now.getUTCFullYear(),
        now.getUTCMonth(),
        now.getUTCDate() + 1,
      );
    } else if (errorName === 'monthly_quota_exceeded') {
      until = Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 1);
    }
    if (until === null) return false;
    this.quotaPausedUntil = until;
    this.logger.warn(
      `Resend ${errorName}: email sending paused until ${new Date(until).toISOString()}`,
    );
    return true;
  }

  /**
   * Send a single email
   * @param options Email options including to, subject, html, text
   * @returns Promise with send result
   */
  async send(options: SendEmailOptions): Promise<SendEmailResponse> {
    if (!this.mailConfigService.deliveryEnabled) {
      return this.suppress(options);
    }
    this.ensureConfigured();
    if (Date.now() < this.quotaPausedUntil) {
      throw new MailQuotaPausedError(new Date(this.quotaPausedUntil));
    }

    try {
      // At least one of html or text is required
      if (!options.html && !options.text) {
        throw new Error('Either html or text content is required');
      }

      const emailOptions: any = {
        from: withFromName(this.mailConfigService.from, options.fromName),
        to: options.to,
        subject: options.subject,
        headers: options.headers,
      };

      // Add content - at least one is required
      if (options.html) {
        emailOptions.html = options.html;
      }
      if (options.text) {
        emailOptions.text = options.text;
      }

      // Add optional fields
      if (options.replyTo) {
        emailOptions.replyTo = options.replyTo;
      }
      if (options.cc) {
        emailOptions.cc = options.cc;
      }
      if (options.bcc) {
        emailOptions.bcc = options.bcc;
      }
      if (options.attachments?.length) {
        emailOptions.attachments = options.attachments.map((a) => ({
          filename: a.filename,
          content: a.content,
          ...(a.contentType ? { contentType: a.contentType } : {}),
        }));
      }

      const response = options.idempotencyKey
        ? await this.resend.emails.send(emailOptions, {
            idempotencyKey: options.idempotencyKey,
          })
        : await this.resend.emails.send(emailOptions);

      if (response.error) {
        const paused = this.pauseOnQuota(response.error.name);
        this.logger.error(
          `Failed to send email to ${maskEmail(options.to)}: ${response.error.message}`,
        );
        if (paused) {
          throw new MailQuotaPausedError(new Date(this.quotaPausedUntil));
        }
        throw new Error(response.error.message);
      }

      this.logger.log(`Email sent successfully to ${maskEmail(options.to)}`);
      return {
        success: true,
        id: response.data?.id,
        message: 'Email sent successfully',
      };
    } catch (error) {
      this.logger.error(
        `Error sending email: ${error instanceof Error ? error.message : 'Unknown error'}`,
      );
      throw error;
    }
  }

  // ============================================
  // Authentication & Transactional Emails
  // ============================================

  /**
   * Send a welcome email
   */
  /**
   * Welcome, in the new account's language (i18n PR 5; usually English, as
   * nobody has chosen one at sign-up).
   */
  async sendWelcomeEmail(
    email: string,
    data: Omit<WelcomeEmailData, 'email'>,
    lang: ServerLocale = 'en',
  ): Promise<SendEmailResponse> {
    return this.sendNotice(
      email,
      pick(EMAIL_COPY, lang).welcome({
        app: this.templateConfig.appName || PRODUCT_NAME,
        name: data.userName,
        dashboardUrl: data.dashboardUrl,
      }),
      lang,
    );
  }

  /** A sign-in, verification or password-reset code, in the person's language. */
  async sendOtpEmail(
    email: string,
    type: OtpEmailType,
    otp: string,
    lang: ServerLocale = 'en',
  ): Promise<SendEmailResponse> {
    return this.sendNotice(
      email,
      pick(EMAIL_COPY, lang).otp(
        type,
        otp,
        this.templateConfig.appName || PRODUCT_NAME,
      ),
      lang,
    );
  }

  /** A localized notice (heading, paragraphs, buttons) rendered for queueing. */
  renderNotice(
    copy: NoticeCopy,
    lang: ServerLocale,
  ): { subject: string; html: string; text: string } {
    return billingNoticeTemplate({ ...copy, lang }, this.templateConfig);
  }

  /** Sends a localized notice (see {@link renderNotice}). */
  async sendNotice(
    email: string,
    copy: NoticeCopy,
    lang: ServerLocale,
    idempotencyKey?: string,
  ): Promise<SendEmailResponse & { suppressed: boolean }> {
    return this.sendBillingNotice(email, { ...copy, lang }, idempotencyKey);
  }

  /**
   * A guest message (CX10): an order, booking or review-reply notice in the
   * guest's language, sent from the business's name ("Apla Adda via Luna"
   * is the From display; the address stays MAIL_FROM's). `footerNote` is the
   * "why you got this" line; `headers` carries List-Unsubscribe for the
   * non-transactional ones. `MAIL_DELIVERY=off` suppresses it like every
   * other send.
   */
  async sendGuestNotice(
    email: string,
    copy: NoticeCopy,
    lang: ServerLocale,
    opts: {
      fromName?: string;
      footerNote?: string;
      headers?: Record<string, string>;
      idempotencyKey?: string;
    } = {},
  ): Promise<SendEmailResponse & { suppressed: boolean }> {
    const template = billingNoticeTemplate(
      { ...copy, lang, note: opts.footerNote },
      this.templateConfig,
    );
    const suppressed = !this.mailConfigService.deliveryEnabled;
    const result = await this.send({
      to: email,
      subject: template.subject,
      html: template.html,
      text: template.text,
      fromName: opts.fromName,
      headers: opts.headers,
      idempotencyKey: opts.idempotencyKey,
    });
    return { ...result, suppressed };
  }

  async sendVerificationEmail(
    email: string,
    data: Omit<VerificationEmailData, 'email'>,
  ): Promise<SendEmailResponse> {
    const template = verificationEmailTemplate(data, this.templateConfig);
    return this.send({
      to: email,
      subject: template.subject,
      html: template.html,
      text: template.text,
    });
  }

  /**
   * Send a password reset email
   */
  async sendPasswordResetEmail(
    email: string,
    data: Omit<PasswordResetEmailData, 'email'>,
  ): Promise<SendEmailResponse> {
    const template = passwordResetEmailTemplate(data, this.templateConfig);
    return this.send({
      to: email,
      subject: template.subject,
      html: template.html,
      text: template.text,
    });
  }

  /**
   * Send password changed confirmation email
   */
  async sendPasswordChangedEmail(
    email: string,
    data: PasswordChangedEmailData,
  ): Promise<SendEmailResponse> {
    const template = passwordChangedEmailTemplate(data, this.templateConfig);
    return this.send({
      to: email,
      subject: template.subject,
      html: template.html,
      text: template.text,
    });
  }

  /**
   * Send a notification email
   */
  async sendNotification(
    email: string,
    data: NotificationEmailData,
  ): Promise<SendEmailResponse> {
    const template = notificationEmailTemplate(data, this.templateConfig);
    return this.send({
      to: email,
      subject: template.subject,
      html: template.html,
      text: template.text,
    });
  }

  // ============================================
  // Invoice & Payment Emails
  // ============================================

  /**
   * Send an invoice email
   */
  async sendInvoiceEmail(
    email: string,
    data: InvoiceData,
  ): Promise<SendEmailResponse> {
    const template = invoiceEmailTemplate(data, this.templateConfig);
    return this.send({
      to: email,
      subject: template.subject,
      html: template.html,
      text: template.text,
    });
  }

  /**
   * Send a payment receipt email
   */
  async sendPaymentReceiptEmail(
    email: string,
    data: PaymentReceiptData,
  ): Promise<SendEmailResponse> {
    const template = paymentReceiptTemplate(data, this.templateConfig);
    return this.send({
      to: email,
      subject: template.subject,
      html: template.html,
      text: template.text,
    });
  }

  // ============================================
  // Subscription Emails
  // ============================================

  /**
   * Send subscription activated/upgraded email
   */
  async sendSubscriptionActivatedEmail(
    email: string,
    data: SubscriptionActivatedData,
  ): Promise<SendEmailResponse> {
    const template = subscriptionActivatedTemplate(data, this.templateConfig);
    return this.send({
      to: email,
      subject: template.subject,
      html: template.html,
      text: template.text,
    });
  }

  /**
   * Send payment success email
   */
  async sendPaymentSuccessEmail(
    email: string,
    data: PaymentSuccessData,
  ): Promise<SendEmailResponse> {
    const template = paymentSuccessTemplate(data, this.templateConfig);
    return this.send({
      to: email,
      subject: template.subject,
      html: template.html,
      text: template.text,
    });
  }

  /**
   * Send payment failed email
   */
  async sendPaymentFailedEmail(
    email: string,
    data: PaymentFailedData,
  ): Promise<SendEmailResponse> {
    const template = paymentFailedTemplate(data, this.templateConfig);
    return this.send({
      to: email,
      subject: template.subject,
      html: template.html,
      text: template.text,
    });
  }

  /**
   * Send subscription cancelled email
   */
  async sendSubscriptionCancelledEmail(
    email: string,
    data: SubscriptionCancelledData,
  ): Promise<SendEmailResponse> {
    const template = subscriptionCancelledTemplate(data, this.templateConfig);
    return this.send({
      to: email,
      subject: template.subject,
      html: template.html,
      text: template.text,
    });
  }

  /**
   * Send trial ending soon email
   */
  async sendTrialEndingEmail(
    email: string,
    data: TrialEndingData,
  ): Promise<SendEmailResponse> {
    const template = trialEndingTemplate(data, this.templateConfig);
    return this.send({
      to: email,
      subject: template.subject,
      html: template.html,
      text: template.text,
    });
  }

  /**
   * A templated billing notice (platform-admin brief §11). Goes through
   * `send`, so `MAIL_DELIVERY=off` suppresses it; `suppressed` in the result
   * lets the notice job record that without resending later.
   */
  /** The owner's daily summary as rendered email (preview and send, WA-06). */
  renderDailySummary(data: DailySummaryEmailData): {
    subject: string;
    html: string;
    text: string;
  } {
    return dailySummaryEmailTemplate(data, this.templateConfig);
  }

  /** Send the daily summary; `idempotencyKey` is the delivery row id. */
  async sendDailySummary(
    email: string,
    data: DailySummaryEmailData,
    idempotencyKey?: string,
  ): Promise<SendEmailResponse> {
    const template = this.renderDailySummary(data);
    return this.send({
      to: email,
      subject: template.subject,
      html: template.html,
      text: template.text,
      fromName: data.businessName,
      idempotencyKey,
    });
  }

  async sendBillingNotice(
    email: string,
    data: BillingNoticeData,
    idempotencyKey?: string,
    attachments?: EmailAttachment[],
  ): Promise<SendEmailResponse & { suppressed: boolean }> {
    const template = billingNoticeTemplate(data, this.templateConfig);
    const suppressed = !this.mailConfigService.deliveryEnabled;
    const result = await this.send({
      to: email,
      subject: template.subject,
      html: template.html,
      text: template.text,
      idempotencyKey,
      ...(attachments?.length ? { attachments } : {}),
    });
    return { ...result, suppressed };
  }

  /**
   * A security notice to a business owner (API key with write access created
   * or rotated, BE-KEY-13). Same escaped template as the billing notices; the
   * body never carries the key, only its display prefix. `MAIL_DELIVERY=off`
   * suppresses it like every other send.
   */
  async sendSecurityNotice(
    email: string,
    data: BillingNoticeData,
  ): Promise<SendEmailResponse & { suppressed: boolean }> {
    return this.sendBillingNotice(email, data);
  }
}
