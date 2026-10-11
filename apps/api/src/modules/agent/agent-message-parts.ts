import {
  decryptField,
  decryptJsonField,
  encryptField,
  encryptJsonField,
  isEncryptionEnabled,
} from 'src/lib/crypto/field-encryption';

/**
 * Encryption at rest for the PII inside a persisted transcript.
 *
 * B1 stores the AI SDK part array verbatim so a reloaded thread renders
 * identically to the one you just watched stream. That is the right call for
 * fidelity and the wrong one for `Customer`: a single `list-customers` call
 * puts twenty-five decrypted phone numbers and email addresses into
 * `agent_messages.parts`, a table with no encryption and no retention limit,
 * duplicating exactly the fields the `Customer` model protects with AES-256-GCM.
 *
 * **What is encrypted: tool `input`, `output` and `errorText`, not the whole
 * part array.** `errorText` joined the list in BE-AI-11 (AI-24): a service
 * exception message can echo the value it refused (a phone number, a name),
 * and nothing searches it.
 *
 * Encrypting `parts` wholesale would break message search. `searchSessionIds`
 * unnests the array in SQL and matches `p->>'text'`, and no amount of ciphertext
 * is ILIKE-searchable; the blind-index trick the `Customer` model uses answers
 * exact lookups, not substring search over free text. So the split follows what
 * each part is for:
 *
 *  - **Tool payloads are bulk personal data** — whole customer rows, whole
 *    order histories, twenty-five at a time — and nothing searches them. They
 *    are encrypted.
 *  - **Text parts are what was said**, they are what search exists to find, and
 *    they are a sentence at a time rather than a table dump. They stay
 *    readable.
 *
 * That leaves a residual: if an operator asks about one customer by phone, the
 * model's prose may repeat that number, and it is stored in the clear. It is a
 * single value the operator already had, not an export of the customer table,
 * and removing it would mean either encrypting the transcript (losing search)
 * or rewriting the model's words (losing fidelity). Recorded rather than
 * pretended away.
 *
 * Storage: the encrypted value replaces the field in place, wrapped in a
 * marker object. The column stays valid JSON, no migration is needed, and a row
 * read straight out of the database says plainly what it is.
 *
 * Old rows are untouched and still readable — `decode` passes through anything
 * without the marker, so this migrates lazily as threads are written to.
 */

/** Marks a value that has been encrypted in place. */
const MARKER = '__enc';

interface EncryptedValue {
  [MARKER]: string;
}

/** Fields of a tool part that can carry personal data. */
const ENCRYPTED_FIELDS = ['input', 'output', 'errorText'] as const;

/**
 * What an undecryptable field reads as. `errorText` must stay a string (the
 * SDK's `output-error` part requires one); the payload fields get an object
 * the envelope renderer already knows how to show.
 */
export const UNDECRYPTABLE_TEXT = 'This result could not be decrypted.';

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isEncrypted(value: unknown): value is EncryptedValue {
  return isRecord(value) && typeof value[MARKER] === 'string';
}

/**
 * Whether a part carries a tool payload.
 *
 * Tool parts arrive as `tool-<name>` for statically-typed tools and as
 * `dynamic-tool` for those discovered at runtime; the assistant's are collected
 * at runtime, so both shapes occur.
 */
function isToolPart(part: Record<string, unknown>): boolean {
  const type = part.type;
  if (typeof type !== 'string') return false;
  return type.startsWith('tool-') || type === 'dynamic-tool';
}

/**
 * Prepare a part array for storage.
 *
 * With no key configured this is a genuine no-op rather than a wrapper around
 * plaintext: a `__enc` marker holding readable JSON would be the worst of both,
 * telling anyone reading the table that the payload was protected when it was
 * not. Dev keeps the plaintext convenience; production refuses outright, the
 * same stance `encryptField` takes.
 */
export function encodeParts(parts: unknown[]): unknown[] {
  if (!Array.isArray(parts)) return parts;

  if (!isEncryptionEnabled()) {
    if (process.env.NODE_ENV === 'production') {
      throw new Error(
        'FIELD_ENCRYPTION_KEY is not configured — refusing to persist an assistant ' +
          'transcript containing customer data as plaintext',
      );
    }
    return parts;
  }

  return parts.map((part) => {
    if (!isRecord(part) || !isToolPart(part)) return part;

    let changed = false;
    const next: Record<string, unknown> = { ...part };

    for (const field of ENCRYPTED_FIELDS) {
      const value = next[field];
      if (value === undefined || isEncrypted(value)) continue;
      next[field] = { [MARKER]: encryptJsonField(value) };
      changed = true;
    }

    return changed ? next : part;
  });
}

/**
 * Restore a part array read from storage.
 *
 * Anything without the marker is returned untouched, so rows written before
 * this existed keep working and no backfill is needed.
 */
export function decodeParts(parts: unknown): unknown[] {
  if (!Array.isArray(parts)) return [];

  // `Array.isArray` narrows `unknown` to `any[]`, which would make every
  // element `any` and quietly defeat the checks below.
  return (parts as unknown[]).map((part) => {
    if (!isRecord(part)) return part;

    let changed = false;
    const next: Record<string, unknown> = { ...part };

    for (const field of ENCRYPTED_FIELDS) {
      const value = next[field];
      if (!isEncrypted(value)) continue;
      const decoded = decodeValue(value[MARKER]);
      next[field] =
        field === 'errorText'
          ? typeof decoded === 'string'
            ? decoded
            : UNDECRYPTABLE_TEXT
          : decoded;
      changed = true;
    }

    return changed ? next : part;
  });
}

/**
 * Decrypt one field, or say so when it cannot be.
 *
 * `decryptField` returns its input unchanged when decryption fails — which is
 * the right call for a half-migrated column, but here it would hand the UI a
 * block of base64 and let it render as though that were the tool's answer.
 * After a key rotation an operator should see "this cannot be read", not a wall
 * of ciphertext presented as data.
 */
function decodeValue(ciphertext: string): unknown {
  if (!isEncryptionEnabled()) return decryptJsonField(ciphertext);
  // `decryptField` signals failure two ways: the input back (dev) or `''`
  // (production, BE-CUS-49). Neither can be a real payload — `encryptJsonField`
  // never encrypts `''` (the smallest value, `JSON.stringify('')`, is `""`) —
  // so both mean "cannot decrypt". Without the `''` case a production key
  // problem decoded to an empty string, and a write-back (claimApprovals,
  // replaceMessage) would have replaced the ciphertext with an encrypted `''`.
  const raw = decryptField(ciphertext);
  if (raw === ciphertext || raw === '') return { error: UNDECRYPTABLE_TEXT };
  try {
    return JSON.parse(raw) as unknown;
  } catch {
    return raw;
  }
}

/**
 * `agent_tool_calls.error_text`, encrypted the same way (BE-AI-11).
 *
 * The audit row keeps a redacted input and an output *summary*, but the error
 * text is the service's own message and can echo the value it refused. Nobody
 * queries it; it is read back only when someone investigates a failed call,
 * with `decryptField`. Same no-key stance as `encodeParts`: plaintext in dev,
 * a refusal in production.
 */
export function encodeToolErrorText(
  text: string | null | undefined,
): string | null {
  if (text === undefined || text === null) return null;
  if (!isEncryptionEnabled()) {
    if (process.env.NODE_ENV === 'production') {
      throw new Error(
        'FIELD_ENCRYPTION_KEY is not configured — refusing to persist assistant ' +
          'tool error text as plaintext',
      );
    }
    return text;
  }
  return encryptField(text);
}
