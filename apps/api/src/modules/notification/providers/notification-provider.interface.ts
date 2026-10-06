export interface SendResult {
  success: boolean;
  providerMessageId?: string;
  error?: string;
}

export interface SmsPayload {
  to: string; // E.164 format: +919876543210
  body: string;
  from?: string;
}

export interface PushPayload {
  token: string;
  title: string;
  body: string;
  data?: Record<string, string>;
  imageUrl?: string;
}

export interface NotificationProvider {
  readonly type: 'sms' | 'push';
  send(payload: SmsPayload | PushPayload): Promise<SendResult>;
}
