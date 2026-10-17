import {
  contactPhoneWhere,
  hasPlainContact,
  isPlainText,
  maskContact,
  openContact,
  openJson,
  openText,
  phoneIndexFor,
  phoneIndexWhere,
  presentContactDeep,
  presentOrderContact,
  sealContact,
  sealJson,
  sealText,
} from './contact-seal';
import { customerPhoneIndex } from './customer-pii';
import { isCiphertextEnvelope } from './field-encryption';

const ENC_KEY = '0123456789abcdef'.repeat(4);
const INDEX_KEY = 'test-blind-index-key-32-chars-min!!';
const PREV_INDEX_KEY = 'previous-blind-index-key-32-chars!!';

const ENV_KEYS = [
  'FIELD_ENCRYPTION_KEY',
  'FIELD_ENCRYPTION_KEYS',
  'BLIND_INDEX_KEY',
  'BLIND_INDEX_KEY_VERSION',
  'BLIND_INDEX_KEY_PREVIOUS',
  'NODE_ENV',
] as const;
const saved: Record<string, string | undefined> = {};
beforeAll(() => {
  for (const k of ENV_KEYS) saved[k] = process.env[k];
});
afterEach(() => {
  for (const k of ENV_KEYS) {
    if (saved[k] === undefined) delete process.env[k];
    else process.env[k] = saved[k];
  }
});

function keysOn() {
  process.env.FIELD_ENCRYPTION_KEY = ENC_KEY;
  process.env.BLIND_INDEX_KEY = INDEX_KEY;
  delete process.env.FIELD_ENCRYPTION_KEYS;
  delete process.env.BLIND_INDEX_KEY_VERSION;
  delete process.env.BLIND_INDEX_KEY_PREVIOUS;
}

const env = (v: unknown) => typeof v === 'string' && isCiphertextEnvelope(v);

describe('sealContact / openContact (keys on)', () => {
  beforeEach(keysOn);

  const info = {
    name: 'Asha',
    phone: ' +91 98765 43210 ',
    email: 'asha@example.com ',
    address: { line1: '12 MG Road', city: 'Pune' },
    trackingToken: 'tok-1',
    paymentMethod: 'upi',
    endCustomerId: 'ec-1',
  };

  it('encrypts phone, email and address; keeps the name and every other key', () => {
    const sealed = sealContact(info);
    expect(env(sealed.phone)).toBe(true);
    expect(env(sealed.email)).toBe(true);
    expect(env(sealed.address)).toBe(true);
    expect(sealed.name).toBe('Asha');
    expect(sealed.trackingToken).toBe('tok-1');
    expect(sealed.paymentMethod).toBe('upi');
    expect(sealed.endCustomerId).toBe('ec-1');
    expect(sealed.phoneLast4).toBe('3210');
    expect(sealed.phoneIndex).toBe(customerPhoneIndex('+91 98765 43210'));
    expect(JSON.stringify(sealed)).not.toContain('98765');
    expect(JSON.stringify(sealed)).not.toContain('asha@example.com');
    expect(JSON.stringify(sealed)).not.toContain('MG Road');
  });

  it('round-trips through openContact (trimmed, typed address, no index)', () => {
    const opened = openContact(sealContact(info));
    expect(opened.phone).toBe('+91 98765 43210');
    expect(opened.email).toBe('asha@example.com');
    expect(opened.address).toEqual({ line1: '12 MG Road', city: 'Pune' });
    expect(opened.name).toBe('Asha');
    expect(opened).not.toHaveProperty('phoneIndex');
  });

  it('keeps a string address a string', () => {
    const opened = openContact(sealContact({ address: '12 MG Road, Pune' }));
    expect(opened.address).toBe('12 MG Road, Pune');
  });

  it('is idempotent: sealing a sealed value changes nothing', () => {
    const once = sealContact(info);
    expect(sealContact(once)).toEqual(once);
  });

  it('a request value is always encrypted, even if it looks sealed (untrusted)', () => {
    const lookalike = sealText('x')!;
    const sealed = sealContact(
      { email: lookalike, phoneIndex: 'forged', phoneLast4: '0000' },
      { untrusted: true },
    );
    expect(sealed.email).not.toBe(lookalike);
    expect(openContact(sealed).email).toBe(lookalike);
    expect(sealed).not.toHaveProperty('phoneIndex');
    expect(sealed).not.toHaveProperty('phoneLast4');
    expect(sealText(lookalike, { untrusted: true })).not.toBe(lookalike);
    expect(sealJson(lookalike, { untrusted: true })).not.toBe(lookalike);
  });

  it('passes legacy plaintext rows through openContact', () => {
    expect(openContact({ name: 'A', phone: '+919876543210' })).toEqual({
      name: 'A',
      phone: '+919876543210',
    });
  });

  it('turns non-objects into {}', () => {
    expect(sealContact(null)).toEqual({});
    expect(sealContact('x')).toEqual({});
    expect(openContact([1])).toEqual({});
    expect(maskContact(undefined)).toEqual({});
  });

  it('leaves blank values alone', () => {
    const sealed = sealContact({
      name: 'A',
      phone: '  ',
      email: '',
      address: '',
    });
    expect(sealed).toEqual({ name: 'A', phone: '  ', email: '', address: '' });
  });
});

describe('maskContact / presentOrderContact (keys on)', () => {
  beforeEach(keysOn);

  it('shows the name, last four and non-contact keys only', () => {
    const masked = maskContact(
      sealContact({
        name: 'Asha',
        phone: '+919876543210',
        email: 'a@b.co',
        source: 'qr',
      }),
    );
    expect(masked).toEqual({ name: 'Asha', phoneLast4: '3210', source: 'qr' });
  });

  it('derives the last four from a legacy plaintext row, never the number', () => {
    expect(maskContact({ name: 'B', phone: '+919876540000' })).toEqual({
      name: 'B',
      phoneLast4: '0000',
    });
  });

  it('presents an order: masked info, opened address, opened payment billing and delivery', () => {
    const order = {
      id: 'o1',
      total: 120.5,
      customerInfo: sealContact({ name: 'Asha', phone: '+919876543210' }),
      deliveryAddress: sealText('12 MG Road'),
      payments: [
        {
          id: 'p1',
          billingAddress: sealJson({ line1: 'X' }),
          customerInfo: {},
        },
      ],
      delivery: {
        customerPhone: sealText('+919876543210'),
        customerAddress: sealText('12 MG Road'),
      },
    };
    const out = presentOrderContact(order);
    expect(out.customerInfo).toEqual({ name: 'Asha', phoneLast4: '3210' });
    expect(out.deliveryAddress).toBe('12 MG Road');
    expect(out.payments[0].billingAddress).toEqual({ line1: 'X' });
    expect(out.delivery.customerPhone).toBe('+919876543210');
    expect(out.delivery.customerAddress).toBe('12 MG Road');
    expect(out.total).toBe(120.5);
  });

  it('keeps the address of a till delivery order readable for staff', () => {
    const out = presentOrderContact({
      customerInfo: sealContact({
        name: 'Asha',
        phone: '+919876543210',
        email: 'a@b.co',
        address: { line1: '12 MG Road', city: 'Pune' },
      }),
    });
    expect(out.customerInfo).toEqual({
      name: 'Asha',
      phoneLast4: '3210',
      address: { line1: '12 MG Road', city: 'Pune' },
    });
  });

  it('presentContactDeep reaches nested orders and leaves class instances alone', () => {
    const when = new Date('2026-10-17T00:00:00Z');
    const body = {
      orders: [
        {
          id: 'o1',
          createdAt: when,
          customerInfo: sealContact({ phone: '+919876543210' }),
        },
      ],
      order: { customerInfo: { name: 'X', email: 'x@y.z' } },
    };
    const out = presentContactDeep(body);
    expect(out.orders[0].customerInfo).toEqual({ phoneLast4: '3210' });
    expect(out.orders[0].createdAt).toBe(when);
    expect(out.order.customerInfo).toEqual({ name: 'X' });
    const wire = JSON.stringify(out);
    expect(wire).not.toMatch(/v1:[0-9a-f]{8}:/);
    expect(wire).not.toContain('phoneIndex');
  });
});

describe('text and JSON columns', () => {
  beforeEach(keysOn);

  it('sealText / openText round-trip, null and empty pass through, envelopes kept', () => {
    const s = sealText('+919876543210');
    expect(env(s)).toBe(true);
    expect(openText(s)).toBe('+919876543210');
    expect(sealText(s)).toBe(s);
    expect(sealText(null)).toBeNull();
    expect(sealText('')).toBe('');
    expect(openText(null)).toBeNull();
    expect(openText('legacy plain')).toBe('legacy plain');
  });

  it('sealJson / openJson round-trip; legacy objects pass through', () => {
    const s = sealJson({ line1: 'X', pin: '411001' });
    expect(env(s)).toBe(true);
    expect(openJson(s)).toEqual({ line1: 'X', pin: '411001' });
    expect(sealJson(s)).toBe(s);
    expect(sealJson(null)).toBeNull();
    expect(openJson({ line1: 'Y' })).toEqual({ line1: 'Y' });
  });

  it('hasPlainContact and isPlainText name the backfill work list', () => {
    expect(hasPlainContact({ name: 'A', phone: '+91 1' })).toBe(true);
    expect(
      hasPlainContact(sealContact({ name: 'A', phone: '+919876543210' })),
    ).toBe(false);
    expect(hasPlainContact({ name: 'A', source: 'qr' })).toBe(false);
    expect(isPlainText('12 MG Road')).toBe(true);
    expect(isPlainText(sealText('12 MG Road'))).toBe(false);
    expect(isPlainText('REDACTED')).toBe(false);
    expect(isPlainText('')).toBe(false);
    expect(isPlainText(null)).toBe(false);
  });
});

describe('phone lookups by blind index', () => {
  beforeEach(keysOn);

  it('phoneIndexFor is the customer phone index; null for a sealed value or none', () => {
    expect(phoneIndexFor('+919876543210')).toBe(
      customerPhoneIndex('+919876543210'),
    );
    expect(phoneIndexFor(sealText('+919876543210'))).toBeNull();
    expect(phoneIndexFor(null)).toBeNull();
  });

  it('one candidate normally, current then previous during a rotation', () => {
    expect(phoneIndexWhere('+919876543210')).toEqual({
      phoneIndex: customerPhoneIndex('+919876543210'),
    });
    expect(contactPhoneWhere('+919876543210')).toEqual({
      customerInfo: {
        path: ['phoneIndex'],
        equals: customerPhoneIndex('+919876543210'),
      },
    });

    process.env.BLIND_INDEX_KEY_VERSION = '2';
    process.env.BLIND_INDEX_KEY_PREVIOUS = PREV_INDEX_KEY;
    const w = phoneIndexWhere('+919876543210') as {
      phoneIndex: { in: string[] };
    };
    expect(w.phoneIndex.in).toHaveLength(2);
    expect(w.phoneIndex.in[0].startsWith('b2:')).toBe(true);
    const c = contactPhoneWhere('+919876543210') as { OR: unknown[] };
    expect(c.OR).toHaveLength(2);
  });

  it('never compares ciphertext: null with no key or no phone', () => {
    expect(phoneIndexWhere(null)).toBeNull();
    delete process.env.BLIND_INDEX_KEY;
    expect(phoneIndexWhere('+919876543210')).toBeNull();
    expect(contactPhoneWhere('+919876543210')).toBeNull();
  });
});

describe('no keys (dev)', () => {
  beforeEach(() => {
    delete process.env.FIELD_ENCRYPTION_KEY;
    delete process.env.BLIND_INDEX_KEY;
    process.env.NODE_ENV = 'test';
  });

  it('passes values through as plaintext, like Customer', () => {
    const sealed = sealContact({ name: 'A', phone: '+919876543210' });
    expect(sealed.phone).toBe('+919876543210');
    expect(sealed).not.toHaveProperty('phoneIndex');
    expect(sealed.phoneLast4).toBe('3210');
    expect(sealText('x')).toBe('x');
  });

  it('refuses to store plaintext in production', () => {
    process.env.NODE_ENV = 'production';
    expect(() => sealText('+919876543210')).toThrow(/FIELD_ENCRYPTION_KEY/);
  });
});
