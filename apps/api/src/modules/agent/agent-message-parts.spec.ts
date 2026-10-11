import {
  decodeParts,
  encodeParts,
  UNDECRYPTABLE_TEXT,
} from './agent-message-parts';

/**
 * A key makes the round trip real rather than a no-op. Without one the module
 * is deliberately transparent — the same graceful-in-dev stance
 * `encryptField` takes — so every assertion here would pass vacuously.
 */
const KEY = 'a'.repeat(64);

describe('agent message parts', () => {
  const original = process.env.FIELD_ENCRYPTION_KEY;

  beforeEach(() => {
    process.env.FIELD_ENCRYPTION_KEY = KEY;
  });

  afterAll(() => {
    if (original === undefined) delete process.env.FIELD_ENCRYPTION_KEY;
    else process.env.FIELD_ENCRYPTION_KEY = original;
  });

  const customerResult = {
    type: 'tool-list-customers',
    toolCallId: 'c1',
    state: 'output-available',
    input: { search: 'asha' },
    output: {
      kind: 'table',
      rows: [{ name: 'Asha', phone: '+919876543210', email: 'a@b.c' }],
    },
  };

  it('round-trips a tool part', () => {
    const stored = encodeParts([customerResult]);
    expect(decodeParts(stored)).toEqual([customerResult]);
  });

  it('leaves no plaintext PII in what is stored', () => {
    // The whole point: a database dump of agent_messages must not contain the
    // phone numbers the Customer table encrypts.
    const stored = JSON.stringify(encodeParts([customerResult]));
    expect(stored).not.toContain('9876543210');
    expect(stored).not.toContain('a@b.c');
    expect(stored).toContain('__enc');
  });

  it('leaves text parts readable, because search matches on them', () => {
    // `searchSessionIds` unnests parts in SQL and matches `p->>'text'`.
    // Ciphertext is not ILIKE-searchable, so encrypting these would silently
    // reduce message search to titles only.
    const parts = [{ type: 'text', text: 'Three items are low on stock' }];
    expect(encodeParts(parts)).toEqual(parts);
    expect(JSON.stringify(encodeParts(parts))).toContain('low on stock');
  });

  it('leaves reasoning and data parts alone', () => {
    const parts = [
      { type: 'reasoning', text: 'checking inventory' },
      {
        type: 'data-consequence',
        id: 'c1',
        data: {
          toolCallId: 'c1',
          text: 'Cancel reservation',
          severity: 'high',
        },
      },
    ];
    expect(encodeParts(parts)).toEqual(parts);
  });

  it('handles a dynamic tool part', () => {
    const parts = [
      {
        type: 'dynamic-tool',
        toolName: 'get-customer',
        toolCallId: 'c2',
        state: 'output-available',
        output: { phone: '+919876543210' },
      },
    ];
    expect(JSON.stringify(encodeParts(parts))).not.toContain('9876543210');
    expect(decodeParts(encodeParts(parts))).toEqual(parts);
  });

  it('passes through a tool part with nothing to encrypt', () => {
    const parts = [
      { type: 'tool-x', toolCallId: 'c', state: 'input-streaming' },
    ];
    expect(encodeParts(parts)).toEqual(parts);
  });

  it('is idempotent — re-encoding a stored part does not double-wrap it', () => {
    // An approval continuation replaces a message that was already persisted,
    // so the same parts can come back through `encodeParts` a second time.
    const once = encodeParts([customerResult]);
    const twice = encodeParts(once);
    expect(twice).toEqual(once);
    expect(decodeParts(twice)).toEqual([customerResult]);
  });

  it('reads rows written before encryption existed', () => {
    // No backfill: anything without the marker is returned untouched, so old
    // threads keep rendering and migrate lazily as they are written to.
    expect(decodeParts([customerResult])).toEqual([customerResult]);
  });

  it('says so when a payload cannot be decrypted', () => {
    // After a key rotation an operator should see "this cannot be read", not a
    // wall of base64 rendered as though it were the tool's answer.
    const stored = encodeParts([customerResult]);
    process.env.FIELD_ENCRYPTION_KEY = 'b'.repeat(64);

    const decoded = decodeParts(stored) as { output: unknown }[];
    expect(decoded[0].output).toEqual({
      error: 'This result could not be decrypted.',
    });
  });

  it('survives a malformed column', () => {
    expect(decodeParts(null)).toEqual([]);
    expect(decodeParts('not an array')).toEqual([]);
    expect(decodeParts([null, 'text'])).toEqual([null, 'text']);
  });

  describe('errorText (BE-AI-11, AI-24)', () => {
    const failed = {
      type: 'tool-find-customer-by-phone',
      toolCallId: 'e1',
      state: 'output-error',
      input: { phone: '+919876543210' },
      errorText: 'No customer with phone +919876543210',
    };

    it('is encrypted at rest and round-trips', () => {
      const stored = encodeParts([failed]);
      const json = JSON.stringify(stored);
      expect(json).not.toContain('9876543210');
      const { errorText } = stored[0] as { errorText: { __enc?: unknown } };
      expect(typeof errorText.__enc).toBe('string');
      expect(decodeParts(stored)).toEqual([failed]);
    });

    it('reads as a plain sentence when it cannot be decrypted', () => {
      const stored = encodeParts([failed]);
      process.env.FIELD_ENCRYPTION_KEY = 'b'.repeat(64);
      const [part] = decodeParts(stored) as { errorText: unknown }[];
      expect(part.errorText).toBe(UNDECRYPTABLE_TEXT);
    });

    it('reads as undecryptable in production too, never as an empty string', () => {
      const stored = encodeParts([failed, customerResult]);
      process.env.FIELD_ENCRYPTION_KEY = 'c'.repeat(64);
      const env = process.env.NODE_ENV;
      process.env.NODE_ENV = 'production';
      try {
        const [err, ok] = decodeParts(stored) as {
          errorText?: unknown;
          output?: unknown;
        }[];
        expect(err.errorText).toBe(UNDECRYPTABLE_TEXT);
        expect(ok.output).toEqual({ error: UNDECRYPTABLE_TEXT });
      } finally {
        process.env.NODE_ENV = env;
      }
    });

    it('still decodes legacy plaintext errorText', () => {
      expect(decodeParts([failed])).toEqual([failed]);
    });
  });

  describe('with no key configured', () => {
    beforeEach(() => {
      delete process.env.FIELD_ENCRYPTION_KEY;
    });

    it('stores plaintext rather than a marker wrapping plaintext', () => {
      // A `__enc` marker holding readable JSON would be the worst of both:
      // it tells anyone reading the table that the payload was protected when
      // it was not.
      const stored = encodeParts([customerResult]);
      expect(stored).toEqual([customerResult]);
      expect(JSON.stringify(stored)).not.toContain('__enc');
    });

    it('refuses outright in production', () => {
      const env = process.env.NODE_ENV;
      process.env.NODE_ENV = 'production';
      try {
        expect(() => encodeParts([customerResult])).toThrow(
          /FIELD_ENCRYPTION_KEY is not configured/,
        );
      } finally {
        process.env.NODE_ENV = env;
      }
    });
  });
});
