import { createHmac, randomBytes } from 'crypto';
import type { LanguageModelMiddleware } from 'ai';

/**
 * PII firewall for the assistant (compliance PR-1).
 *
 * Every prompt the assistant sends goes to a third-party model provider
 * (Groq, Cerebras, OpenRouter through Cloudflare AI Gateway, all in the US).
 * Before anything leaves, this middleware replaces contact data with
 * placeholders such as `[PHONE_3f9a2c1b]` in the operator's own message, the
 * replayed transcript, tool-call arguments and tool results:
 *
 * - in any text: email addresses, Indian mobiles and landlines, `+`-prefixed
 *   numbers, GSTINs and PANs;
 * - in structured data (and JSON carried as text): the whole value of a
 *   contact key (`phone`, `email`, `address`, `taxId`, `gstin`, `pincode`, …,
 *   see `KEY_KINDS`), whatever its shape.
 *
 * Free-text street addresses are not recognised (names aren't either: the
 * assistant must be able to talk about "Priya"). What the model
 * writes back is resolved on our side before anyone sees it or any tool runs:
 * text deltas, reasoning and tool-call inputs get the real values back. So
 * `find-customer-by-phone` still receives the real number and looks it up by
 * blind index server-side, while the provider only ever sees the placeholder.
 *
 * One vault per request (a fresh HMAC key each time): placeholders are stable
 * across the steps of one turn and mean nothing outside it. Names are not
 * tokenised (the assistant must be able to talk about "Priya"); the
 * customer tools already mask contact details in list rows for STAFF.
 */

export type PiiKind = 'PHONE' | 'EMAIL' | 'ADDRESS' | 'TAXID';

const TOKEN_RE = /\[(PHONE|EMAIL|ADDRESS|TAXID)_[0-9a-f]{8}\]/g;
/** Longest placeholder (`[ADDRESS_xxxxxxxx]`), for holding back split deltas. */
const MAX_TOKEN_LENGTH = 18;

const EMAIL_RE = /[A-Z0-9._%+-]+@[A-Z0-9-]+(?:\.[A-Z0-9-]+)*\.[A-Z]{2,}/gi;
/**
 * Indian mobiles (optionally +91 / 0 prefixed, with the usual spacing) and
 * any `+`-prefixed international number. Bounded by non-word, non-dash
 * characters so ids, UUID segments, order numbers and timestamps are left
 * alone; bare 10-digit amounts starting 6–9 are the accepted false positive.
 */
const PHONE_RE =
  /(?<![\w-])(?:(?:\+91[\s-]?|0)?[6-9]\d{4}[\s-]?\d{5}|\+\d{1,3}[\s-]?\d(?:[\s-]?\d){6,11}|0[1-9]\d{1,3}[\s-]?\d{6,8})(?![\w-])/g;
/** GSTIN (15 characters, embeds the PAN). */
const GSTIN_RE = /\b\d{2}[A-Z]{5}\d{4}[A-Z][1-9A-Z]Z[0-9A-Z]\b/g;
/** PAN (10 characters). */
const PAN_RE = /\b[A-Z]{5}\d{4}[A-Z]\b/g;

/** Object keys whose (non-empty) value is contact data, whatever its shape. */
const KEY_KINDS: Record<string, PiiKind> = {
  phone: 'PHONE',
  phonenumber: 'PHONE',
  customerphone: 'PHONE',
  mobile: 'PHONE',
  contactphone: 'PHONE',
  email: 'EMAIL',
  customeremail: 'EMAIL',
  contactemail: 'EMAIL',
  whatsapp: 'PHONE',
  e164: 'PHONE',
  phonee164: 'PHONE',
  address: 'ADDRESS',
  addresses: 'ADDRESS',
  deliveryaddress: 'ADDRESS',
  billingaddress: 'ADDRESS',
  customeraddress: 'ADDRESS',
  line1: 'ADDRESS',
  line2: 'ADDRESS',
  addressline1: 'ADDRESS',
  addressline2: 'ADDRESS',
  street: 'ADDRESS',
  pincode: 'ADDRESS',
  postalcode: 'ADDRESS',
  taxid: 'TAXID',
  gstin: 'TAXID',
  gstnumber: 'TAXID',
  pan: 'TAXID',
};

/** A value already masked for display (`•••• 3210`, `p•••@x.in`): left alone. */
const MASKED_RE = /•/;

/** Only plain objects are walked; anything else (bytes, URLs) passes as is. */
function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (!value || typeof value !== 'object') return false;
  const proto = Object.getPrototypeOf(value) as unknown;
  return proto === Object.prototype || proto === null;
}

/** Nesting walked structurally; deeper subtrees are scanned as text. */
const MAX_DEPTH = 24;

/** Structural prompt keys that never carry user content. */
const STRUCTURAL_KEYS = new Set([
  'type',
  'role',
  'toolCallId',
  'toolName',
  'approvalId',
  'mediaType',
  'providerOptions',
  'providerMetadata',
  'id',
]);

export const PII_FIREWALL_NOTE =
  'Contact details (phone numbers, emails, addresses, tax ids) appear as placeholders such as [PHONE_xxxxxxxx] or [EMAIL_xxxxxxxx]. ' +
  'They stand for the real values, which you cannot see. Pass a placeholder to tools exactly as written and ' +
  'quote it exactly when you refer to it; never guess, alter or reformat it.';

export class PiiVault {
  private readonly key = randomBytes(32);
  /** placeholder → the original as a string. */
  private readonly strings = new Map<string, string>();
  /** placeholder → the original as JSON, for non-string values (an address object). */
  private readonly json = new Map<string, string>();

  get size(): number {
    return this.strings.size;
  }

  tokenFor(kind: PiiKind, value: unknown): string {
    const raw = typeof value === 'string' ? value : JSON.stringify(value);
    const digest = createHmac('sha256', this.key)
      .update(`${kind}:${raw}`)
      .digest('hex')
      .slice(0, 8);
    const token = `[${kind}_${digest}]`;
    if (!this.strings.has(token)) {
      this.strings.set(token, raw);
      if (typeof value !== 'string') this.json.set(token, raw);
    }
    return token;
  }

  /** Free text with every email, phone, GSTIN and PAN replaced. */
  tokenizeText(text: string): string {
    if (!text) return text;
    let out = text.replace(EMAIL_RE, (m) => this.tokenFor('EMAIL', m));
    out = out.replace(GSTIN_RE, (m) => this.tokenFor('TAXID', m));
    out = out.replace(PAN_RE, (m) => this.tokenFor('TAXID', m));
    out = out.replace(PHONE_RE, (m) => this.tokenFor('PHONE', m));
    return out;
  }

  /** A string that may itself be JSON (MCP tool results are JSON text). */
  private tokenizeString(value: string, depth: number): string {
    const trimmed = value.trimStart();
    if (
      (trimmed.startsWith('{') || trimmed.startsWith('[')) &&
      value.length < 2_000_000
    ) {
      try {
        const parsed: unknown = JSON.parse(value);
        if (parsed && typeof parsed === 'object') {
          return JSON.stringify(this.tokenizeValue(parsed, depth + 1));
        }
      } catch {
        // Not JSON; fall through to text.
      }
    }
    return this.tokenizeText(value);
  }

  /** A JSON-like value with contact keys and free-text contact data replaced. */
  tokenizeValue(value: unknown, depth = 0): unknown {
    // Never send a too-deep subtree as is: scan it as text instead.
    if (depth > MAX_DEPTH) {
      return typeof value === 'string'
        ? this.tokenizeText(value)
        : value && typeof value === 'object'
          ? this.tokenizeText(JSON.stringify(value))
          : value;
    }
    if (typeof value === 'string') return this.tokenizeString(value, depth);
    if (Array.isArray(value)) {
      return value.map((v) => this.tokenizeValue(v, depth + 1));
    }
    if (isPlainObject(value)) {
      const out: Record<string, unknown> = {};
      for (const [key, inner] of Object.entries(value)) {
        const kind = KEY_KINDS[key.toLowerCase()];
        if (STRUCTURAL_KEYS.has(key)) {
          out[key] = inner;
        } else if (kind && this.isContactValue(inner)) {
          out[key] = this.tokenFor(kind, inner);
        } else {
          out[key] = this.tokenizeValue(inner, depth + 1);
        }
      }
      return out;
    }
    return value;
  }

  /**
   * A value under a contact key worth a placeholder: a non-empty string that
   * isn't already a placeholder or masked, or an object/array (an address).
   * Booleans and numbers (consent flags, counts) stay readable.
   */
  private isContactValue(value: unknown): boolean {
    if (typeof value === 'string') {
      return (
        value.trim() !== '' &&
        !TOKEN_ONLY_RE.test(value) &&
        !MASKED_RE.test(value)
      );
    }
    return !!value && typeof value === 'object';
  }

  /** Text with every known placeholder replaced by its original. */
  resolveText(text: string): string {
    if (!text || !this.strings.size) return text;
    return text.replace(TOKEN_RE, (m) => this.strings.get(m) ?? m);
  }

  /**
   * A tool-call input (a JSON string): a placeholder standing alone as a JSON
   * string goes back to its original JSON (string or object), one inside a
   * longer string goes back to the original text.
   */
  resolveJson(input: string): string {
    if (!input || !this.strings.size) return input;
    const quoted = input.replace(
      /"(\[(?:PHONE|EMAIL|ADDRESS|TAXID)_[0-9a-f]{8}\])"/g,
      (m, token: string) => {
        const json = this.json.get(token);
        if (json !== undefined) return json;
        const str = this.strings.get(token);
        return str !== undefined ? JSON.stringify(str) : m;
      },
    );
    return quoted.replace(TOKEN_RE, (m) => {
      const str = this.strings.get(m);
      // Inside a JSON string literal: escape like JSON would.
      return str !== undefined ? JSON.stringify(str).slice(1, -1) : m;
    });
  }
}

const TOKEN_ONLY_RE = /^\[(PHONE|EMAIL|ADDRESS|TAXID)_[0-9a-f]{8}\]$/;

/**
 * Holds back a delta tail that may be the start of a placeholder, so a token
 * split across two chunks is still resolved.
 */
export class StreamResolver {
  private pending = '';

  constructor(private readonly vault: PiiVault) {}

  push(delta: string): string {
    const text = this.pending + delta;
    const open = text.lastIndexOf('[');
    if (
      open >= 0 &&
      text.indexOf(']', open) < 0 &&
      text.length - open < MAX_TOKEN_LENGTH
    ) {
      this.pending = text.slice(open);
      return this.vault.resolveText(text.slice(0, open));
    }
    this.pending = '';
    return this.vault.resolveText(text);
  }

  flush(): string {
    const rest = this.pending;
    this.pending = '';
    return this.vault.resolveText(rest);
  }
}

type Prompt = Array<{ role: string; content: unknown }>;

function tokenizePrompt(prompt: Prompt, vault: PiiVault): Prompt {
  const out = prompt.map((message) => {
    if (message.role === 'system') {
      return {
        ...message,
        content: vault.tokenizeText(message.content as string),
      };
    }
    return {
      ...message,
      content: vault.tokenizeValue(message.content),
    };
  });
  if (!vault.size) return out;
  // Tell the model what the placeholders are, once, after the instructions.
  const firstNonSystem = out.findIndex((m) => m.role !== 'system');
  const at = firstNonSystem < 0 ? out.length : firstNonSystem;
  return [
    ...out.slice(0, at),
    { role: 'system', content: PII_FIREWALL_NOTE },
    ...out.slice(at),
  ];
}

/**
 * The middleware, with its own vault. Build one per request (the chat
 * service does, in `resolveModel`), never share one across requests.
 */
export function createPiiFirewall(vault = new PiiVault()): {
  middleware: LanguageModelMiddleware;
  vault: PiiVault;
} {
  const middleware: LanguageModelMiddleware = {
    transformParams: ({ params }) =>
      Promise.resolve({
        ...params,
        prompt: tokenizePrompt(
          params.prompt as unknown as Prompt,
          vault,
        ) as unknown as typeof params.prompt,
      }),

    wrapGenerate: async ({ doGenerate }) => {
      const result = await doGenerate();
      return {
        ...result,
        content: result.content.map((part) => {
          if (part.type === 'text' || part.type === 'reasoning') {
            return { ...part, text: vault.resolveText(part.text) };
          }
          if (part.type === 'tool-call') {
            return { ...part, input: vault.resolveJson(part.input) };
          }
          return part;
        }),
      };
    },

    wrapStream: async ({ doStream }) => {
      const result = await doStream();
      const resolvers = new Map<string, StreamResolver>();
      const resolverFor = (id: string) => {
        let r = resolvers.get(id);
        if (!r) {
          r = new StreamResolver(vault);
          resolvers.set(id, r);
        }
        return r;
      };
      type Part =
        Awaited<ReturnType<typeof doStream>>['stream'] extends ReadableStream<
          infer P
        >
          ? P
          : never;
      const stream = result.stream.pipeThrough(
        new TransformStream<Part, Part>({
          transform(part, controller) {
            switch (part.type) {
              case 'text-delta':
              case 'reasoning-delta': {
                const delta = resolverFor(part.id).push(part.delta);
                if (delta) controller.enqueue({ ...part, delta });
                return;
              }
              case 'text-end':
              case 'reasoning-end': {
                const r = resolvers.get(part.id);
                const rest = r?.flush();
                resolvers.delete(part.id);
                if (rest) {
                  const deltaType =
                    part.type === 'text-end' ? 'text-delta' : 'reasoning-delta';
                  controller.enqueue({
                    type: deltaType,
                    id: part.id,
                    delta: rest,
                  });
                }
                controller.enqueue(part);
                return;
              }
              // Streamed tool-input deltas pass through unresolved: the
              // client only previews them, and an address placeholder
              // resolved inside a partial JSON string would break it. The
              // final `tool-call` below is what runs, resolved.
              case 'tool-call':
                controller.enqueue({
                  ...part,
                  input: vault.resolveJson(part.input),
                });
                return;
              default:
                controller.enqueue(part);
            }
          },
        }),
      );
      return { ...result, stream };
    },
  };
  return { middleware, vault };
}
