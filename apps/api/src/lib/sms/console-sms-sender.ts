import { Injectable, Logger } from '@nestjs/common';
import { maskPhone } from '../common/utils/pii-mask';
import { SmsPayload, SmsResult, SmsSender } from './sms-sender.interface';
import { shouldConsoleLogSmsBody } from './sms-boot-check';

/**
 * Development stand-in for a real SMS provider. It never logs the message body
 * (it carries OTP codes) and shows only the last 4 digits of the recipient.
 * Outside production, `SMS_CONSOLE_LOG_BODY=true` prints the body at debug
 * level so local developers can read their OTP (BE-CUS-10).
 */
@Injectable()
export class ConsoleSmsSender extends SmsSender {
  private readonly logger = new Logger(ConsoleSmsSender.name);

  send(payload: SmsPayload): Promise<SmsResult> {
    const to = maskPhone(payload.to);
    this.logger.log(`[SMS→${to}] (body not logged)`);
    if (shouldConsoleLogSmsBody()) {
      this.logger.debug(
        `[SMS→${to}] SMS_CONSOLE_LOG_BODY=true (dev only): ${payload.body}`,
      );
    }
    return Promise.resolve({ messageId: `console-${Date.now()}` });
  }
}
