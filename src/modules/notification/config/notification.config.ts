import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';

@Injectable()
export class NotificationConfigService {
  constructor(private readonly configService: ConfigService) {}

  get twilioAccountSid(): string {
    return this.configService.get('TWILIO_ACCOUNT_SID', '');
  }

  get twilioAuthToken(): string {
    return this.configService.get('TWILIO_AUTH_TOKEN', '');
  }

  get twilioFromNumber(): string {
    return this.configService.get('TWILIO_FROM_NUMBER', '');
  }

  get twilioEnabled(): boolean {
    return !!(this.twilioAccountSid && this.twilioAuthToken);
  }

  get twilioWhatsappNumber(): string {
    return this.configService.get('TWILIO_WHATSAPP_NUMBER', '');
  }

  get firebaseProjectId(): string {
    return this.configService.get('FIREBASE_PROJECT_ID', '');
  }

  get firebasePrivateKey(): string {
    return this.configService.get('FIREBASE_PRIVATE_KEY', '');
  }

  get firebaseClientEmail(): string {
    return this.configService.get('FIREBASE_CLIENT_EMAIL', '');
  }
}
