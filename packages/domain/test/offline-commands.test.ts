import { describe, expect, it } from 'vitest';
import {
  OFFLINE_SYNC_LIMITS,
  canonical,
  canonicalJson,
  capturedUnitPriceOf,
  isOrderItemInvalidError,
  offlineCommandShapeError,
  offlineCommandSigningInput,
  offlineFieldsOf,
  tillTrackingToken,
  offlineTenderCapCheck,
  offlineTenderDetailsError,
  priceOrder,
  priceSubmittedLines,
  sameMoney,
  type OfflineCommand,
} from '../src';

const UUID = '0192f3a1-7c00-7abc-8def-0123456789ab';
const UUID2 = '0192f3a1-7c00-7abc-8def-0123456789ac';

const base = (): OfflineCommand => ({
  v: 1,
  id: UUID,
  businessId: 'b-1',
  deviceId: 'd-1',
  seq: 1,
  prevHash: '',
  actorUserId: 'u-1',
  capturedAt: '2026-10-15T10:00:00.000Z',
  clock: { skewMs: 0, highWater: '2026-10-15T10:00:00.000Z' },
  grantId: 'g-1',
  menuRevision: 3,
  kind: 'order.create',
  dependsOn: [],
  payload: { orderType: 'takeaway', items: [] },
  sig: 'c2ln',
});

describe('offline command envelope (offline-write-brief §3.2)', () => {
  it('accepts a well-formed command', () => {
    expect(offlineCommandShapeError(base())).toBeNull();
  });

  it.each([
    ['version', { v: 2 }],
    ['id', { id: 'not-a-uuid' }],
    ['seq', { seq: 0 }],
    ['prev_hash', { seq: 2, prevHash: 'abc' }],
    ['prev_hash', { seq: 1, prevHash: 'a'.repeat(64) }],
    ['captured_at', { capturedAt: 'yesterday' }],
    ['clock', { clock: { skewMs: 'x', highWater: '2026-10-15T10:00:00Z' } }],
    ['menu_revision', { menuRevision: -1 }],
    ['kind', { kind: 'order.refund' }],
    ['depends_on', { dependsOn: [UUID] }],
    ['depends_on', { dependsOn: ['x'] }],
    ['payload', { payload: [] }],
    [
      'approval',
      {
        approval: {
          approverUserId: 'm',
          method: 'till_pin',
          at: '2026-10-15T10:00:00Z',
        },
      },
    ],
    ['signature', { sig: 'not base64url!' }],
  ])('rejects a bad %s', (code, patch) => {
    expect(offlineCommandShapeError({ ...base(), ...patch })).toBe(code);
  });

  it('caps dependsOn', () => {
    const many = Array.from(
      { length: OFFLINE_SYNC_LIMITS.maxDependsOn + 1 },
      (_, i) => `0192f3a1-7c00-7abc-8def-${String(i).padStart(12, '0')}`,
    );
    expect(offlineCommandShapeError({ ...base(), dependsOn: many })).toBe(
      'depends_on',
    );
  });

  it('signs the canonical JSON of everything but sig (key order never matters)', () => {
    const a = base();
    const b = {
      ...a,
      payload: { items: [], orderType: 'takeaway' },
      sig: 'other',
    };
    expect(offlineCommandSigningInput(a)).toBe(offlineCommandSigningInput(b));
    expect(offlineCommandSigningInput(a)).not.toContain('"sig"');
    expect(offlineCommandSigningInput(a)).toBe(
      canonicalJson({ ...a, sig: undefined }),
    );
  });
});

const V4 = '0f8e2b1c-6d3a-4f5e-9b7c-2a1d4e6f8a0b';

describe('offlineFieldsOf', () => {
  it('reads and lower-cases client ids', () => {
    expect(
      offlineFieldsOf({
        offline: {
          orderId: UUID.toUpperCase(),
          lineIds: [UUID2],
          localRef: 'A1-0042',
          callLabel: 'A12',
          trackingToken: V4.toUpperCase(),
          capturedUnitPrices: [10, 20.5],
          capturedTotal: 30.5,
          stockOverrideReason: 'offline',
        },
      }),
    ).toEqual({
      orderId: UUID,
      lineIds: [UUID2],
      localRef: 'A1-0042',
      callLabel: 'A12',
      trackingToken: V4,
      capturedUnitPrices: [10, 20.5],
      capturedTotal: 30.5,
      stockOverrideReason: 'offline',
    });
    expect(offlineFieldsOf({})).toEqual({});
  });

  it.each([
    { orderId: 'x' },
    { lineIds: [UUID, UUID] },
    { localRef: 'nope' },
    { trackingToken: 'guessable' },
    { trackingToken: UUID2 }, // a v7: time-ordered, not random
    { trackingToken: '00000000-0000-0000-0000-000000000000' },
    { capturedUnitPrices: [-1] },
    { unknownField: 1 },
  ])('refuses %o', (offline) => {
    expect(offlineFieldsOf({ offline })).toBeNull();
  });
});

describe('money helpers', () => {
  it('captured unit price = item + options, to the paisa', () => {
    expect(
      capturedUnitPriceOf({ basePrice: 10.1, modifierUnitPrice: 0.2 }),
    ).toBe(10.3);
    expect(sameMoney(10, 10.004)).toBe(true);
    expect(sameMoney(10, 10.01)).toBe(false);
  });
});

describe('canonical (the idempotency fingerprint input)', () => {
  it('sorts keys at every depth, drops undefined, keeps arrays and dates', () => {
    const d = new Date('2026-10-15T00:00:00Z');
    expect(
      JSON.stringify(
        canonical({ b: 1, a: { d: [3, { z: 1, y: undefined }], c: d } }),
      ),
    ).toBe('{"a":{"c":"2026-10-15T00:00:00.000Z","d":[3,{"z":1}]},"b":1}');
  });
});

describe('pricing moved from the API (OFF-03a)', () => {
  const menu = {
    items: [
      { id: 'm-1', name: 'Tea', price: 20, isAvailable: true },
      { id: 'm-2', name: 'Cake', price: 100, isAvailable: false },
    ],
    modifierGroups: [],
  };

  it('prices lines from the menu and totals them with tax', () => {
    const lines = priceSubmittedLines(menu, [
      { menuItemId: 'm-1', quantity: 3, basePrice: 20 },
    ]);
    expect(lines[0]).toMatchObject({
      basePrice: 20,
      totalPrice: 60,
      name: 'Tea',
    });
    const total = priceOrder({
      lines: [{ id: 'l', name: 'Tea', amount: 60, taxRate: 5 }],
      discount: { type: 'percentage', value: 10 },
      tax: { mode: 'flat' },
    });
    expect(total).toMatchObject({
      subtotal: 60,
      discountAmount: 6,
      taxAmount: 2.7,
      total: 56.7,
    });
  });

  it('throws a plain OrderItemInvalidError (no framework) for an 86’d item, unless allowed', () => {
    try {
      priceSubmittedLines(menu, [{ menuItemId: 'm-2', quantity: 1 }]);
      throw new Error('expected a throw');
    } catch (e) {
      expect(isOrderItemInvalidError(e)).toBe(true);
      expect((e as { details: { reason: string } }).details.reason).toBe(
        'item_unavailable',
      );
    }
    expect(
      priceSubmittedLines(menu, [{ menuItemId: 'm-2', quantity: 1 }], {
        allowUnavailable: true,
      }),
    ).toHaveLength(1);
  });
});

describe('tillTrackingToken (OFF-05a)', () => {
  it('binds the device token to the business, shaped as a v8 UUID, deterministic', async () => {
    const a = await tillTrackingToken('biz-1', V4);
    expect(a).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-8[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
    expect(await tillTrackingToken('biz-1', V4.toUpperCase())).toBe(a);
    expect(await tillTrackingToken('biz-2', V4)).not.toBe(a);
    expect(a).not.toBe(V4);
  });
});

describe('offline tenders (OFF-06, §8.1)', () => {
  it('a card needs its last 4 and the approval code; UPI may carry a UTR or its last 4; nothing else is a tender', () => {
    expect(offlineTenderDetailsError({ method: 'cash' })).toBeNull();
    expect(offlineTenderDetailsError({ method: 'card', cardLast4: '4242', approvalCode: 'AB12' })).toBeNull();
    expect(offlineTenderDetailsError({ method: 'card', cardLast4: '4242' })).toMatch(/approval/);
    expect(offlineTenderDetailsError({ method: 'card', approvalCode: 'AB12' })).toMatch(/last 4/);
    expect(offlineTenderDetailsError({ method: 'card', cardLast4: '4242424242424242', approvalCode: 'AB12' })).toMatch(/last 4/);
    expect(offlineTenderDetailsError({ method: 'upi' })).toBeNull();
    expect(offlineTenderDetailsError({ method: 'upi', upiReference: '412345678901' })).toBeNull();
    expect(offlineTenderDetailsError({ method: 'upi', upiReference: '1234' })).toBeNull();
    expect(offlineTenderDetailsError({ method: 'upi', upiReference: '12345' })).toMatch(/UTR/);
    expect(offlineTenderDetailsError({ method: 'cash', cardLast4: '4242' })).toMatch(/card/);
    expect(offlineTenderDetailsError({ method: 'cash', upiReference: '1234' })).toMatch(/UPI/);
    expect(offlineTenderDetailsError({ method: 'wallet' })).toMatch(/Only cash/);
  });

  it('caps: cash + card + UPI per offline period, and UPI per payment', () => {
    const limits = { cashPerPeriod: 50_000, upiPerTxn: 10_000 };
    expect(offlineTenderCapCheck({ method: 'cash', amount: 1000, usedThisPeriod: 49_000, limits })).toEqual({
      overPeriod: false,
      overUpiTxn: false,
    });
    expect(offlineTenderCapCheck({ method: 'card', amount: 1000.01, usedThisPeriod: 49_000, limits }).overPeriod).toBe(true);
    expect(offlineTenderCapCheck({ method: 'upi', amount: 10_000.5, usedThisPeriod: 0, limits })).toEqual({
      overPeriod: false,
      overUpiTxn: true,
    });
    expect(offlineTenderCapCheck({ method: 'cash', amount: 10_001, usedThisPeriod: 0, limits }).overUpiTxn).toBe(false);
  });
});
