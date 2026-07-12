import { Injectable, Logger } from '@nestjs/common';
import { SmsPayload, SmsResult, SmsSender } from './sms-sender.interface';

@Injectable()
export class ConsoleSmsSender extends SmsSender {
  private readonly logger = new Logger(ConsoleSmsSender.name);

  send(payload: SmsPayload): Promise<SmsResult> {
    this.logger.log(`[SMS→${payload.to}] ${payload.body}`);
    return Promise.resolve({ messageId: `console-${Date.now()}` });
  }
}
