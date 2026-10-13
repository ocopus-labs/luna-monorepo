import { randomUUID } from 'crypto';
import { Logger } from '@nestjs/common';
import { maskPhone } from 'src/lib/common/utils/pii-mask';
import {
  WhatsappProvider,
  cleanTemplateParam,
  type WhatsappSendResult,
  type WhatsappTemplateMessage,
} from './whatsapp-provider';

export interface FakeWhatsappMessage {
  id: string;
  to: string;
  template: string | null;
  bodyParams: string[];
  text: string | null;
  at: Date;
}

/**
 * Dev and e2e stand-in for Meta (`WHATSAPP_PROVIDER=fake`, refused in
 * production). Nothing leaves the process. Messages are kept in memory
 * (`sent`, last 200) and logged with a masked number; the template
 * parameters are logged too, so a developer can read a verification code
 * locally, exactly like `MAIL_DELIVERY=off` logs OTP emails.
 *
 * Numbers ending `0000` fail as "not on WhatsApp", `0429` as rate limited,
 * so the failure paths can be exercised end to end.
 */
export class FakeWhatsappProvider extends WhatsappProvider {
  readonly name = 'fake' as const;
  readonly enabled = true;
  readonly sent: FakeWhatsappMessage[] = [];
  private readonly logger = new Logger('FakeWhatsapp');

  sendTemplate(message: WhatsappTemplateMessage): Promise<WhatsappSendResult> {
    const params = message.bodyParams.map(cleanTemplateParam);
    return Promise.resolve(
      this.record(message.to, message.template, params, null),
    );
  }

  sendText(to: string, body: string): Promise<WhatsappSendResult> {
    return Promise.resolve(this.record(to, null, [], body));
  }

  private record(
    to: string,
    template: string | null,
    bodyParams: string[],
    text: string | null,
  ): WhatsappSendResult {
    const digits = to.replace(/\D/g, '');
    if (digits.endsWith('0000')) {
      return {
        ok: false,
        reason: 'invalid_recipient',
        retryable: false,
        providerCode: 131026,
        detail: 'fake: not a WhatsApp number',
      };
    }
    if (digits.endsWith('0429')) {
      return {
        ok: false,
        reason: 'rate_limited',
        retryable: true,
        providerCode: 130429,
        detail: 'fake: rate limited',
      };
    }
    const id = `wamid.fake.${randomUUID()}`;
    this.sent.push({ id, to, template, bodyParams, text, at: new Date() });
    if (this.sent.length > 200) this.sent.splice(0, this.sent.length - 200);
    this.logger.log(
      `[fake] ${template ?? 'text'} → ${maskPhone(to)} ${
        template ? JSON.stringify(bodyParams) : JSON.stringify(text)
      }`,
    );
    return { ok: true, messageId: id };
  }
}
