import { Injectable, Logger } from '@nestjs/common';
import {
  NotificationProvider,
  SendResult,
  SmsPayload,
} from './notification-provider.interface';
import { NotificationConfigService } from '../config/notification.config';
import Twilio from 'twilio';

@Injectable()
export class TwilioSmsProvider implements NotificationProvider {
  private readonly logger = new Logger(TwilioSmsProvider.name);
  readonly type = 'sms' as const;
  private client: ReturnType<typeof Twilio>;

  constructor(private readonly notificationConfig: NotificationConfigService) {
    this.client = Twilio(
      notificationConfig.twilioAccountSid,
      notificationConfig.twilioAuthToken,
    );
  }

  async send(payload: SmsPayload): Promise<SendResult> {
    try {
      const message = await this.client.messages.create({
        to: payload.to,
        from: payload.from || this.notificationConfig.twilioFromNumber,
        body: payload.body,
      });

      this.logger.log(`SMS sent: ${message.sid} → ${payload.to}`);
      return { success: true, providerMessageId: message.sid };
    } catch (error) {
      const errorMessage =
        error instanceof Error ? error.message : 'Unknown error';
      this.logger.error(`SMS failed → ${payload.to}: ${errorMessage}`);
      return { success: false, error: errorMessage };
    }
  }
}
