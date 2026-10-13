/**
 * The WhatsApp sending seam (restroiq-gaps-brief §1.4, WA-02).
 *
 * Business-initiated WhatsApp messages must be approved **templates**; a
 * free-form text only delivers inside the 24 h window a user opens by
 * messaging us (we use that once: the reply to STOP). Meta Cloud API is the
 * provider (`MetaCloudWhatsappProvider`); MSG91 or Gupshup can slot in behind
 * this interface by config. `FakeWhatsappProvider` is for dev and e2e.
 *
 * Plain classes (src/lib): the daily-summary module wires the instance.
 */

/** Why a send failed, provider-neutral, so callers decide retry vs give up. */
export type WhatsappFailureReason =
  /** Not a WhatsApp number, blocked us, or not allowed (test number lists). Don't retry. */
  | 'invalid_recipient'
  /** Throughput, pair-rate (1 per 6 s per user) or spam limits. Retry later. */
  | 'rate_limited'
  /** The portfolio's daily unique-user limit (R1). Fall back to email today. */
  | 'limit_reached'
  /** Template missing, paused, disabled, or the parameters don't fit it. Don't retry; alert ops. */
  | 'template'
  /** Token expired or the app lost permission. Don't retry; alert ops. */
  | 'auth'
  /** 5xx, network, timeout, Meta's generic error. Retry. */
  | 'transient'
  /** Sending is not configured on this server. */
  | 'disabled';

/**
 * A send's outcome. One flat shape (the API compiles without
 * `strictNullChecks`, so a union on `ok` would not narrow): `messageId` is set
 * when `ok`, `reason`/`retryable`/`detail` when not.
 */
export interface WhatsappSendResult {
  ok: boolean;
  /** `wamid.…` when sent. */
  messageId?: string;
  reason?: WhatsappFailureReason;
  retryable?: boolean;
  /** The provider's numeric code, for logs (never shown to users). */
  providerCode?: number;
  /** A short, log-safe description (no phone numbers). */
  detail?: string;
}

/** A failed result (every failure field set). */
export type WhatsappFailure = Required<
  Pick<WhatsappSendResult, 'reason' | 'retryable' | 'detail'>
> &
  WhatsappSendResult & { ok: false };

export interface WhatsappTemplateMessage {
  /** E.164, `+919876543210`. */
  to: string;
  /** The approved template name (`daily_summary_v1`). */
  template: string;
  /** Template language code (`en`). */
  language: string;
  /** Body variables in order. No newlines, tabs or 4+ spaces (Meta rejects them). */
  bodyParams: readonly string[];
  /**
   * Button parameters: a URL button's dynamic suffix, or an authentication
   * template's copy-code button (the code again).
   */
  buttons?: readonly {
    index: number;
    subType: 'url' | 'copy_code';
    text: string;
  }[];
}

export abstract class WhatsappProvider {
  /** `meta`, `fake` or `off`. */
  abstract readonly name: 'meta' | 'fake' | 'off';
  /** False when nothing can be sent (`off`): callers refuse or fall back to email. */
  abstract readonly enabled: boolean;
  abstract sendTemplate(
    message: WhatsappTemplateMessage,
  ): Promise<WhatsappSendResult>;
  /**
   * A free-form text. Delivers only inside the 24 h customer service window
   * (the STOP reply); anything else must be a template.
   */
  abstract sendText(to: string, body: string): Promise<WhatsappSendResult>;
}

/** The `off` provider: every send is refused, nothing leaves the process. */
export class DisabledWhatsappProvider extends WhatsappProvider {
  readonly name = 'off' as const;
  readonly enabled = false;

  sendTemplate(): Promise<WhatsappSendResult> {
    return Promise.resolve(DISABLED);
  }

  sendText(): Promise<WhatsappSendResult> {
    return Promise.resolve(DISABLED);
  }
}

const DISABLED: WhatsappSendResult = {
  ok: false,
  reason: 'disabled',
  retryable: false,
  detail: 'WhatsApp sending is not configured',
};

/** Meta rejects a variable with a newline, a tab or more than 4 spaces in a row. */
export function cleanTemplateParam(value: string): string {
  const cleaned = value
    .replace(/[\r\n\t]+/g, ' ')
    .replace(/ {4,}/g, '   ')
    .trim();
  return cleaned || '—';
}
