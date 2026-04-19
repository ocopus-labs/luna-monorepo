export interface SmsPayload {
  to: string;
  body: string;
}

export interface SmsResult {
  messageId: string;
}

export abstract class SmsSender {
  abstract send(payload: SmsPayload): Promise<SmsResult>;
}
