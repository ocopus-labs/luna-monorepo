import { presentToolResultContact } from './index';
import { sealContact } from 'src/lib/crypto';

const ENC_KEY = '0123456789abcdef'.repeat(4);
const INDEX_KEY = 'test-blind-index-key-32-chars-min!!';

describe('MCP tool results never carry sealed guest contact (compliance PR-2)', () => {
  const saved = {
    FIELD_ENCRYPTION_KEY: process.env.FIELD_ENCRYPTION_KEY,
    BLIND_INDEX_KEY: process.env.BLIND_INDEX_KEY,
  };
  beforeEach(() => {
    process.env.FIELD_ENCRYPTION_KEY = ENC_KEY;
    process.env.BLIND_INDEX_KEY = INDEX_KEY;
  });
  afterEach(() => {
    for (const [k, v] of Object.entries(saved)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  });

  it('masks every customerInfo in a JSON text part', () => {
    const order = {
      id: 'o1',
      total: 99,
      customerInfo: sealContact({
        name: 'Asha',
        phone: '+919876543210',
        email: 'a@b.co',
      }),
    };
    const result = {
      content: [
        {
          type: 'text',
          text: JSON.stringify({ kind: 'record', data: { order } }),
        },
      ],
    };
    const out = presentToolResultContact(result) as {
      content: { text: string }[];
    };
    const parsed = JSON.parse(out.content[0].text);
    expect(parsed.data.order.customerInfo).toEqual({
      name: 'Asha',
      phoneLast4: '3210',
    });
    expect(parsed.data.order.total).toBe(99);
    expect(out.content[0].text).not.toMatch(/v1:[0-9a-f]{8}:/);
    expect(out.content[0].text).not.toContain('phoneIndex');
  });

  it('leaves other results untouched', () => {
    const prose = { content: [{ type: 'text', text: 'Order cancelled' }] };
    expect(presentToolResultContact(prose)).toBe(prose);
    const other = { content: [{ type: 'text', text: '{"rows":[]}' }] };
    expect(presentToolResultContact(other)).toBe(other);
    expect(presentToolResultContact(undefined)).toBeUndefined();
  });
});
