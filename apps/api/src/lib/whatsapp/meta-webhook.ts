import { createHmac, timingSafeEqual } from 'crypto';

/**
 * Meta's webhook for the WhatsApp Business Account (WA-04): the subscribe
 * challenge, the `X-Hub-Signature-256` check and a parser that turns the
 * nested payload into the few events we act on. Pure functions.
 */

/**
 * `X-Hub-Signature-256: sha256=<hex>` = HMAC-SHA256(app secret, raw body).
 * Fails closed: no secret, no body or no header is false. Timing-safe.
 */
export function verifyMetaSignature(
  rawBody: string | undefined,
  header: string | undefined,
  appSecret: string | null | undefined,
): boolean {
  if (!appSecret || typeof rawBody !== 'string' || !header) return false;
  const m = /^sha256=([0-9a-f]{64})$/i.exec(header.trim());
  if (!m) return false;
  const expected = createHmac('sha256', appSecret)
    .update(rawBody, 'utf8')
    .digest();
  const given = Buffer.from(m[1], 'hex');
  return given.length === expected.length && timingSafeEqual(given, expected);
}

/**
 * The `GET` subscribe handshake: echo `hub.challenge` when the mode is
 * `subscribe` and the token matches (timing-safe). Null otherwise.
 */
export function metaChallengeResponse(
  query: Record<string, unknown>,
  verifyToken: string | null | undefined,
): string | null {
  if (!verifyToken) return null;
  const mode = query['hub.mode'];
  const token = query['hub.verify_token'];
  const challenge = query['hub.challenge'];
  if (
    mode !== 'subscribe' ||
    typeof token !== 'string' ||
    typeof challenge !== 'string'
  ) {
    return null;
  }
  const a = Buffer.from(token);
  const b = Buffer.from(verifyToken);
  if (a.length !== b.length || !timingSafeEqual(a, b)) return null;
  return /^[A-Za-z0-9_-]{1,200}$/.test(challenge) ? challenge : null;
}

export type MetaMessageStatus = 'sent' | 'delivered' | 'read' | 'failed';

export type MetaWebhookEvent =
  | {
      kind: 'status';
      /** `wamid.…` of a message we sent. */
      messageId: string;
      status: MetaMessageStatus;
      /** Meta's error code on `failed`. */
      errorCode?: number;
    }
  | {
      kind: 'inbound';
      messageId: string;
      /** The sender in E.164 (`+` + `wa_id`). Not stored; hashed by the caller. */
      from: string;
      /** The text (or button text); null for media and other types. */
      text: string | null;
    }
  | {
      /** Template review, category or quality changes (R2): logged for ops. */
      kind: 'template';
      field: string;
      event: string;
      template: string;
    };

const STATUSES: ReadonlySet<string> = new Set([
  'sent',
  'delivered',
  'read',
  'failed',
]);

const str = (v: unknown): string | null =>
  typeof v === 'string' && v ? v : null;

/**
 * Every event in a `whatsapp_business_account` payload we act on, in order.
 * The payload is untrusted JSON, read defensively: every field is checked
 * with `str()` / `typeof` before use, hence the `any` walks below.
 */
/* eslint-disable @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-member-access -- untrusted JSON, each field type-checked before use */
export function parseMetaWebhook(payload: unknown): MetaWebhookEvent[] {
  const out: MetaWebhookEvent[] = [];
  const body = payload as { object?: unknown; entry?: unknown } | null;
  if (
    !body ||
    body.object !== 'whatsapp_business_account' ||
    !Array.isArray(body.entry)
  ) {
    return out;
  }
  for (const entry of body.entry as { changes?: unknown }[]) {
    if (!Array.isArray(entry?.changes)) continue;
    for (const change of entry.changes as { field?: unknown; value?: any }[]) {
      const field = str(change?.field);
      const value = change?.value;
      if (!field || !value || typeof value !== 'object') continue;
      if (field === 'messages') {
        for (const s of Array.isArray(value.statuses) ? value.statuses : []) {
          const id = str(s?.id);
          const status = str(s?.status);
          if (!id || !status || !STATUSES.has(status)) continue;
          const code = Array.isArray(s.errors) ? s.errors[0]?.code : undefined;
          out.push({
            kind: 'status',
            messageId: id,
            status: status as MetaMessageStatus,
            ...(typeof code === 'number' && { errorCode: code }),
          });
        }
        for (const m of Array.isArray(value.messages) ? value.messages : []) {
          const id = str(m?.id);
          const from = str(m?.from);
          if (!id || !from || !/^\d{6,15}$/.test(from)) continue;
          const text =
            str(m?.text?.body) ??
            str(m?.button?.text) ??
            str(m?.interactive?.button_reply?.title) ??
            null;
          out.push({ kind: 'inbound', messageId: id, from: `+${from}`, text });
        }
      } else if (
        field === 'message_template_status_update' ||
        field === 'template_category_update' ||
        field === 'message_template_quality_update'
      ) {
        out.push({
          kind: 'template',
          field,
          event:
            str(value.event) ??
            str(value.new_category) ??
            str(value.new_quality_score) ??
            'unknown',
          template: str(value.message_template_name) ?? 'unknown',
        });
      }
    }
  }
  return out;
}
/* eslint-enable @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-member-access */
