import { Logger } from '@nestjs/common';
import { maskPhone } from 'src/lib/common/utils/pii-mask';
import {
  WhatsappProvider,
  cleanTemplateParam,
  type WhatsappFailure,
  type WhatsappFailureReason,
  type WhatsappSendResult,
  type WhatsappTemplateMessage,
} from './whatsapp-provider';

/** The fetch this provider needs (injected in tests). */
export type FetchLike = (
  url: string,
  init: {
    method: string;
    headers: Record<string, string>;
    body: string;
    signal?: AbortSignal;
  },
) => Promise<{ status: number; json: () => Promise<unknown> }>;

const TIMEOUT_MS = 10_000;

/**
 * Meta's error codes → our reasons (Cloud API error codes, 2025–26). Codes
 * not listed fall back on the HTTP status: 5xx and 429 are transient, other
 * 4xx are treated as a template problem so nobody retries a malformed send.
 */
const META_ERROR_REASONS: Readonly<Record<number, WhatsappFailureReason>> = {
  // Auth / account: the token, the app's permission, the number or the WABA.
  0: 'auth',
  3: 'auth',
  10: 'auth',
  190: 'auth',
  200: 'auth',
  368: 'auth',
  131031: 'auth',
  131042: 'auth',
  133010: 'auth',
  // Throughput and pair-rate limits: retry with backoff.
  4: 'rate_limited',
  80007: 'rate_limited',
  130429: 'rate_limited',
  131056: 'rate_limited',
  // The number is restricted from sending more for now (spam / messaging limit, R1).
  131048: 'limit_reached',
  // The recipient: not on WhatsApp, not in the test list, outside the window, opted out.
  131021: 'invalid_recipient',
  131026: 'invalid_recipient',
  131030: 'invalid_recipient',
  131047: 'invalid_recipient',
  131049: 'invalid_recipient',
  131050: 'invalid_recipient',
  // The template or its parameters.
  131008: 'template',
  131009: 'template',
  132000: 'template',
  132001: 'template',
  132005: 'template',
  132007: 'template',
  132012: 'template',
  132015: 'template',
  132016: 'template',
  // Meta's own trouble.
  1: 'transient',
  2: 'transient',
  131000: 'transient',
  131016: 'transient',
  133004: 'transient',
};

const RETRYABLE: ReadonlySet<WhatsappFailureReason> = new Set([
  'rate_limited',
  'transient',
]);

interface MetaErrorBody {
  error?: {
    code?: number;
    error_subcode?: number;
    type?: string;
    message?: string;
  };
}

/** Map a failed Graph response to a provider-neutral result (exported for tests). */
export function mapMetaError(
  httpStatus: number,
  body: unknown,
): WhatsappFailure {
  const err = (body as MetaErrorBody | null)?.error;
  const code = typeof err?.code === 'number' ? err.code : undefined;
  let reason: WhatsappFailureReason | undefined =
    code !== undefined ? META_ERROR_REASONS[code] : undefined;
  if (!reason) {
    if (httpStatus >= 500 || httpStatus === 429) reason = 'transient';
    else if (httpStatus === 401 || httpStatus === 403) reason = 'auth';
    else reason = 'template';
  }
  // Meta's message can echo parameters; keep only its type and code.
  return {
    ok: false,
    reason,
    retryable: RETRYABLE.has(reason),
    providerCode: code,
    detail: `meta ${httpStatus}${code !== undefined ? ` code ${code}` : ''}${err?.type ? ` (${err.type})` : ''}`,
  };
}

/** `+919876543210` → `919876543210`: the Cloud API takes digits only. */
function waId(e164: string): string {
  return e164.replace(/\D/g, '');
}

/**
 * Meta WhatsApp Cloud API, direct (D-WA-1): one platform WABA and number.
 * `POST https://graph.facebook.com/<version>/<phone-number-id>/messages`
 * with a system-user bearer token. Never logs the token, a full number, or
 * a template parameter (they carry business figures and codes).
 */
export class MetaCloudWhatsappProvider extends WhatsappProvider {
  readonly name = 'meta' as const;
  readonly enabled = true;
  private readonly logger = new Logger(MetaCloudWhatsappProvider.name);

  constructor(
    private readonly opts: {
      phoneNumberId: string;
      accessToken: string;
      graphVersion: string;
    },
    private readonly fetchImpl: FetchLike = globalThis.fetch,
  ) {
    super();
  }

  sendTemplate(message: WhatsappTemplateMessage): Promise<WhatsappSendResult> {
    const components: unknown[] = [];
    if (message.bodyParams.length > 0) {
      components.push({
        type: 'body',
        parameters: message.bodyParams.map((text) => ({
          type: 'text',
          text: cleanTemplateParam(text),
        })),
      });
    }
    for (const b of message.buttons ?? []) {
      components.push({
        type: 'button',
        sub_type: b.subType,
        index: String(b.index),
        parameters: [{ type: 'text', text: b.text }],
      });
    }
    return this.post(message.to, {
      messaging_product: 'whatsapp',
      recipient_type: 'individual',
      to: waId(message.to),
      type: 'template',
      template: {
        name: message.template,
        language: { code: message.language },
        components,
      },
    });
  }

  sendText(to: string, body: string): Promise<WhatsappSendResult> {
    return this.post(to, {
      messaging_product: 'whatsapp',
      recipient_type: 'individual',
      to: waId(to),
      type: 'text',
      text: { preview_url: false, body },
    });
  }

  private async post(
    to: string,
    payload: unknown,
  ): Promise<WhatsappSendResult> {
    const url = `https://graph.facebook.com/${this.opts.graphVersion}/${this.opts.phoneNumberId}/messages`;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), TIMEOUT_MS);
    try {
      const res = await this.fetchImpl(url, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${this.opts.accessToken}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify(payload),
        signal: controller.signal,
      });
      const body = await res.json().catch(() => null);
      if (res.status >= 200 && res.status < 300) {
        const id = (body as { messages?: { id?: string }[] } | null)
          ?.messages?.[0]?.id;
        if (typeof id === 'string' && id) return { ok: true, messageId: id };
        return {
          ok: false,
          reason: 'transient',
          retryable: true,
          detail: 'meta 2xx without a message id',
        };
      }
      const failure = mapMetaError(res.status, body);
      this.logger.warn(
        `WhatsApp send to ${maskPhone(to)} failed: ${failure.detail} → ${failure.reason}`,
      );
      return failure;
    } catch (err) {
      const aborted = err instanceof Error && err.name === 'AbortError';
      return {
        ok: false,
        reason: 'transient',
        retryable: true,
        detail: aborted
          ? 'meta request timed out'
          : 'meta request failed (network)',
      };
    } finally {
      clearTimeout(timer);
    }
  }
}
