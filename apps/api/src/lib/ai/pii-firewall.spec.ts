import { generateText, wrapLanguageModel } from 'ai';
import { MockLanguageModelV4 } from 'ai/test';
import { PiiVault, StreamResolver, createPiiFirewall } from './pii-firewall';

/**
 * Compliance PR-1: nothing that leaves for an AI provider carries a raw phone
 * number, email, address or tax id; what comes back is resolved locally.
 */
describe('PiiVault', () => {
  it('tokenises Indian mobiles and emails in free text, stably within a request', () => {
    const v = new PiiVault();
    const a = v.tokenizeText(
      'Call 98765 43210 or +91-9876543210, mail priya@x.in',
    );
    expect(a).not.toMatch(/98765|9876543210|priya@x\.in/);
    expect(a).toMatch(
      /\[PHONE_[0-9a-f]{8}\].*\[PHONE_[0-9a-f]{8}\].*\[EMAIL_[0-9a-f]{8}\]/,
    );
    expect(v.tokenizeText('priya@x.in')).toBe(
      /\[EMAIL_[0-9a-f]{8}\]/.exec(a)?.[0],
    );
  });

  it('leaves ids, UUIDs, order numbers, dates and amounts alone', () => {
    const v = new PiiVault();
    const text =
      'Order ORD-20261017-0001 (id 12345678-1234-5678-9abc-123456789012) on 2026-10-17T10:00:00Z, total 1500.00, 42 covers, invoice INV/26-27/000123';
    expect(v.tokenizeText(text)).toBe(text);
  });

  it('tokenises contact keys in structured tool output, whatever the shape', () => {
    const v = new PiiVault();
    const out = v.tokenizeValue({
      customer: {
        id: 'c-1',
        name: 'Priya',
        phone: '+919876543210',
        email: 'p@x.in',
        address: { street: '1 MG Road', city: 'Pune' },
        taxId: '27ABCDE1234F1Z5',
      },
    }) as { customer: Record<string, unknown> };
    expect(out.customer.id).toBe('c-1');
    expect(out.customer.name).toBe('Priya');
    expect(out.customer.phone).toMatch(/^\[PHONE_/);
    expect(out.customer.email).toMatch(/^\[EMAIL_/);
    expect(out.customer.address).toMatch(/^\[ADDRESS_/);
    expect(out.customer.taxId).toMatch(/^\[TAXID_/);
  });

  it('tokenises inside JSON carried as text (MCP tool results)', () => {
    const v = new PiiVault();
    const text = JSON.stringify({
      rows: [{ phone: '9876543210', note: 'mail a@b.in' }],
    });
    const out = v.tokenizeValue(text) as string;
    expect(out).not.toMatch(/9876543210|a@b\.in/);
    const phone: unknown = expect.stringMatching(/^\[PHONE_/);
    const note: unknown = expect.stringMatching(/^mail \[EMAIL_/);
    expect(JSON.parse(out)).toEqual({ rows: [{ phone, note }] });
  });

  it('resolves a tool-call input back to the original JSON, object values included', () => {
    const v = new PiiVault();
    const phone = v.tokenFor('PHONE', '+91 98765 43210');
    const addr = v.tokenFor('ADDRESS', { street: '1 MG Road', city: 'Pune' });
    const input = JSON.stringify({
      phone,
      address: addr,
      note: `call ${phone} "now"`,
    });
    expect(JSON.parse(v.resolveJson(input))).toEqual({
      phone: '+91 98765 43210',
      address: { street: '1 MG Road', city: 'Pune' },
      note: 'call +91 98765 43210 "now"',
    });
  });

  it('leaves an unknown placeholder as written', () => {
    const v = new PiiVault();
    v.tokenFor('PHONE', '9876543210');
    expect(v.resolveText('[PHONE_00000000]')).toBe('[PHONE_00000000]');
  });

  it('catches GSTINs, PANs and landlines in free text', () => {
    const v = new PiiVault();
    const out = v.tokenizeText(
      'GSTIN 27AAPFU0939F1ZV, PAN ABCDE1234F, office 080-41234567',
    );
    expect(out).not.toMatch(/27AAPFU0939F1ZV|ABCDE1234F|41234567/);
    expect(out.match(/\[TAXID_[0-9a-f]{8}\]/g)).toHaveLength(2);
    expect(out).toMatch(/\[PHONE_[0-9a-f]{8}\]/);
  });

  it('keeps flags, counts and already-masked values readable', () => {
    const v = new PiiVault();
    expect(
      v.tokenizeValue({ email: true, phone: '•••• 3210', address: '' }),
    ).toEqual({ email: true, phone: '•••• 3210', address: '' });
    expect(v.tokenizeValue({ gstin: '27AAPFU0939F1ZV' })).toEqual({
      gstin: expect.stringMatching(/^\[TAXID_/) as unknown,
    });
  });

  it('never sends a too-deep subtree as is', () => {
    const v = new PiiVault();
    let deep: unknown = { note: 'mail a@b.in', phone: '9876543210' };
    for (let i = 0; i < 40; i++) deep = { nested: deep };
    const out = JSON.stringify(v.tokenizeValue(deep));
    expect(out).not.toMatch(/a@b\.in|9876543210/);
  });

  it('passes bytes and non-plain objects through untouched', () => {
    const v = new PiiVault();
    const bytes = new Uint8Array([1, 2, 3]);
    expect(v.tokenizeValue({ data: bytes })).toEqual({ data: bytes });
  });
});

describe('StreamResolver', () => {
  it('resolves a placeholder split across deltas', () => {
    const v = new PiiVault();
    const t = v.tokenFor('EMAIL', 'priya@x.in');
    const r = new StreamResolver(v);
    const out = [
      r.push(`Mail ${t.slice(0, 4)}`),
      r.push(t.slice(4, 9)),
      r.push(`${t.slice(9)} now [`),
      r.flush(),
    ].join('');
    expect(out).toBe('Mail priya@x.in now [');
  });
});

describe('createPiiFirewall', () => {
  it('the provider never sees the raw values; the caller gets them back', async () => {
    let seen = '';
    const model = new MockLanguageModelV4({
      doGenerate: (options) => {
        seen = JSON.stringify(options.prompt);
        const token = /\[PHONE_[0-9a-f]{8}\]/.exec(seen)?.[0] ?? '';
        return Promise.resolve({
          content: [{ type: 'text', text: `That is ${token}.` }],
          finishReason: { unified: 'stop', raw: 'stop' },
          usage: {
            inputTokens: { total: 1, noCache: 1, cacheRead: 0, cacheWrite: 0 },
            outputTokens: { total: 1, text: 1, reasoning: 0 },
          },
          warnings: [],
        });
      },
    });
    const { text } = await generateText({
      model: wrapLanguageModel({
        model,
        middleware: createPiiFirewall().middleware,
      }),
      prompt: 'Whose number is 9876543210? Email me at me@x.in',
    });
    expect(seen).not.toMatch(/9876543210|me@x\.in/);
    expect(seen).toContain('placeholders');
    expect(text).toBe('That is 9876543210.');
  });

  it('adds no note when nothing was tokenised', async () => {
    let seen = '';
    const model = new MockLanguageModelV4({
      doGenerate: (options) => {
        seen = JSON.stringify(options.prompt);
        return Promise.resolve({
          content: [{ type: 'text', text: 'ok' }],
          finishReason: { unified: 'stop', raw: 'stop' },
          usage: {
            inputTokens: { total: 1, noCache: 1, cacheRead: 0, cacheWrite: 0 },
            outputTokens: { total: 1, text: 1, reasoning: 0 },
          },
          warnings: [],
        });
      },
    });
    await generateText({
      model: wrapLanguageModel({
        model,
        middleware: createPiiFirewall().middleware,
      }),
      prompt: 'How many covers today?',
    });
    expect(seen).not.toContain('placeholders');
  });
});
