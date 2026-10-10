export interface SendEmailOptions {
  to: string | string[];
  subject: string;
  html?: string;
  text?: string;
  replyTo?: string;
  cc?: string | string[];
  bcc?: string | string[];
  headers?: Record<string, string>;
  /** Display name for the From header; the address stays MAIL_FROM's. */
  fromName?: string;
  /**
   * Passed to Resend as `Idempotency-Key`: a retried call with the same key
   * within 24 h is not delivered twice (campaign recipients use their row id).
   */
  idempotencyKey?: string;
}

export interface SendEmailResponse {
  success: boolean;
  id?: string;
  message: string;
  error?: string;
}

export interface BulkEmailOptions {
  emails: SendEmailOptions[];
}
