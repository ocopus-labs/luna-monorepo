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
