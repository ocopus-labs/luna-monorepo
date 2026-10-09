import { Injectable, Logger } from '@nestjs/common';
import {
  NotificationProvider,
  SendResult,
  SmsPayload,
} from './notification-provider.interface';
import { NotificationConfigService } from '../config/notification.config';
import Twilio from 'twilio';
import { maskPhone } from 'src/lib/common/utils/pii-mask';

@Injectable()
export class TwilioSmsProvider implements NotificationProvider {
  private readonly logger = new Logger(TwilioSmsProvider.name);
  readonly type = 'sms' as const;
  private client: ReturnType<typeof Twilio> | null = null;

  constructor(private readonly notificationConfig: NotificationConfigService) {
    if (notificationConfig.twilioEnabled) {
      this.client = Twilio(
        notificationConfig.twilioAccountSid,
        notificationConfig.twilioAuthToken,
      );
      this.logger.log('Twilio SMS provider initialized');
    } else {
      this.logger.warn('Twilio not configured — SMS disabled');
    }
  }

  async send(payload: SmsPayload): Promise<SendResult> {
    if (!this.client) {
      return { success: false, error: 'Twilio is not configured' };
    }
    try {
      const message = await this.client.messages.create({
        to: payload.to,
        from: payload.from || this.notificationConfig.twilioFromNumber,
        body: payload.body,
      });

      this.logger.log(`SMS sent: ${message.sid} → ${maskPhone(payload.to)}`);
      return { success: true, providerMessageId: message.sid };
    } catch (error) {
      const errorMessage =
        error instanceof Error ? error.message : 'Unknown error';
      this.logger.error(
        `SMS failed → ${maskPhone(payload.to)}: ${errorMessage}`,
      );
      return { success: false, error: errorMessage };
    }
  }
}
