import { Injectable, Logger } from '@nestjs/common';
import { NotificationConfigService } from 'src/modules/notification/config/notification.config';
import Twilio from 'twilio';
import { maskPhone } from 'src/lib/common/utils/pii-mask';

export interface WhatsappSendResult {
  success: boolean;
  providerMessageId?: string;
  error?: string;
}

@Injectable()
export class WhatsappProvider {
  private readonly logger = new Logger(WhatsappProvider.name);
  private client: ReturnType<typeof Twilio>;
  private isConfigured = false;

  constructor(private readonly notificationConfig: NotificationConfigService) {
    try {
      this.client = Twilio(
        notificationConfig.twilioAccountSid,
        notificationConfig.twilioAuthToken,
      );
      this.isConfigured = !!notificationConfig.twilioWhatsappNumber;
      if (!this.isConfigured) {
        this.logger.warn(
          'TWILIO_WHATSAPP_NUMBER not set. WhatsApp delivery will be unavailable.',
        );
      }
    } catch {
      this.logger.warn(
        'Twilio credentials not configured. WhatsApp delivery will be unavailable.',
      );
      this.isConfigured = false;
    }
  }

  /**
   * Send a WhatsApp message with an optional media attachment (e.g. PDF URL).
   */
  async sendMessage(
    to: string,
    body: string,
    mediaUrl?: string,
  ): Promise<WhatsappSendResult> {
    if (!this.isConfigured) {
      return {
        success: false,
        error: 'WhatsApp provider is not configured',
      };
    }

    try {
      const fromNumber = `whatsapp:${this.notificationConfig.twilioWhatsappNumber}`;
      const toNumber = to.startsWith('whatsapp:') ? to : `whatsapp:${to}`;

      const message = await this.client.messages.create({
        to: toNumber,
        from: fromNumber,
        body,
        ...(mediaUrl ? { mediaUrl: [mediaUrl] } : {}),
      });

      this.logger.log(
        `WhatsApp message sent: ${message.sid} -> ${maskPhone(to)}`,
      );
      return { success: true, providerMessageId: message.sid };
    } catch (error) {
      const errorMessage =
        error instanceof Error ? error.message : 'Unknown error';
      this.logger.error(
        `WhatsApp send failed -> ${maskPhone(to)}: ${errorMessage}`,
      );
      return { success: false, error: errorMessage };
    }
  }
}
