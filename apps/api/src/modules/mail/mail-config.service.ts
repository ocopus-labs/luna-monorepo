import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { PRODUCT_NAME } from '../../lib/branding/brand';

@Injectable()
export class MailConfigService {
  constructor(private configService: ConfigService) {}

  get apiKey(): string {
    return this.configService.get<string>('RESEND_API_KEY', '');
  }

  get from(): string {
    return this.configService.get<string>('MAIL_FROM', 'noreply@example.com');
  }

  get baseUrl(): string {
    return this.configService.get<string>(
      'RESEND_BASE_URL',
      'https://api.resend.com',
    );
  }

  /** Support address in email footers: SUPPORT_EMAIL, else MAIL_FROM. */
  get supportEmail(): string {
    return this.configService.get<string>('SUPPORT_EMAIL') || this.from;
  }

  get appUrl(): string {
    return this.configService.get<string>(
      'FRONTEND_URL',
      'http://localhost:5173',
    );
  }

  /**
   * The Luna mark in email headers: EMAIL_MARK_URL, else the PNG the web app
   * serves at `/brand/email-mark.png` on FRONTEND_URL's first origin.
   */
  get markUrl(): string {
    const explicit = this.configService.get<string>('EMAIL_MARK_URL');
    if (explicit) return explicit;
    const origin = this.appUrl.split(',')[0].trim().replace(/\/+$/, '');
    return `${origin}/brand/email-mark.png`;
  }

  get appName(): string {
    return this.configService.get<string>('APP_NAME', PRODUCT_NAME);
  }

  /**
   * `MAIL_DELIVERY=off` stops every outbound email (dev/e2e runs that would
   * otherwise burn the Resend quota). Anything else, or unset, sends.
   */
  get deliveryEnabled(): boolean {
    return (
      this.configService.get<string>('MAIL_DELIVERY', 'send').toLowerCase() !==
      'off'
    );
  }

  get isProduction(): boolean {
    return this.configService.get<string>('NODE_ENV') === 'production';
  }

  isConfigured(): boolean {
    return !!this.apiKey;
  }
}
