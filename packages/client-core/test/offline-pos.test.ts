import { tillTrackingToken } from '@ocopus/domain/browser';
import { describe, expect, it } from 'vitest';
import {
  applyCommand,
  type LocalOrder,
  type OfflineCommand,
  type OfflineGrantClaims,
} from '@ocopus/domain/browser';
import {
  discountWithinCaps,
  isKitchenItem,
  kitchenKnows,
  localKot,
  localOrderLabel,
  offlineReducerContext,
  provisionalBillData,
  provisionalBillNote,
  addOfflineTaking,
  offlineTakingsFor,
  offlineApprovedDiscountsFor,
  addOfflineApprovedDiscount,
  offlineTakingsTotal,
  tillTrackingUrl,
  syncIndicator,
  unsentKitchenLineIds,
  type OfflineWriteGate,
  type OutboxStatusSnapshot,
} from '../src';
import { kotDataFromPosKot } from '../src/print/documents';
import { CTX } from './outbox-helpers';

/**
 * OFF-04: what the offline till prints and says, from its own projection.
 */

const NOW = '2026-10-15T10:00:00.000Z';

function create(extra: Record<string, unknown> = {}): OfflineCommand {
  return {
    v: 1,
    id: 'c-1',
    businessId: 'b-1',
    deviceId: 'dev-1',
    seq: 1,
    prevHash: '',
    actorUserId: 'u-1',
    capturedAt: NOW,
    clock: { skewMs: 0, highWater: NOW },
    grantId: 'g-1',
    menuRevision: 7,
    kind: 'order.create',
    dependsOn: [],
    payload: {
      orderType: 'dine_in',
      tableNumber: 'T4',
      items: [
        {
          menuItemId: 'm-dosa',
          name: 'Dosa',
          quantity: 2,
          basePrice: 120,
          modifiers: { removals: ['onion'], specialInstructions: 'crisp' },
        },
        { menuItemId: 'm-water', name: 'Water', quantity: 1, basePrice: 15 },
      ],
      idempotencyKey: 'c-1',
      offline: {
        orderId: 'o-1',
        lineIds: ['l-1', 'l-2'],
        localRef: 'A-0042',
        callLabel: 'A12',
        capturedUnitPrices: [120, 15],
      },
      ...extra,
    },
    sig: 'x',
  } as unknown as OfflineCommand;
}

function order(): LocalOrder {
  return applyCommand({}, create(), CTX)['o-1']!;
}

describe('offline documents', () => {
  it('a KOT carries the call label, the device reference and only kitchen lines', () => {
    const o = order();
    expect(unsentKitchenLineIds(o)).toEqual(['l-1']);
    expect(o.items.filter(isKitchenItem).map((i) => i.id)).toEqual(['l-1']);
    const kot = localKot(o, { printedAt: NOW, staffName: 'Asha' })!;
    expect(kot).toMatchObject({
      orderNumber: 'A-0042',
      callLabel: 'A12',
      tableNumber: 'T4',
      isReprint: false,
      kind: 'kot',
    });
    expect(kot.items).toEqual([
      { name: 'Dosa', quantity: 2, details: ['No onion'], note: 'crisp', categoryId: null, picks: [], removals: ['onion'] },
    ]);
    const data = kotDataFromPosKot(kot, { orderTypeLabel: 'Dine in' });
    expect(data.callNumber).toBe('A12');
    expect(data.orderNumber).toBe('A-0042');
  });

  it('nothing to print once every kitchen line has a ticket; a VOID slip names its line', () => {
    const o = order();
    const printed = {
      ...o,
      items: o.items.map((i) => (i.id === 'l-1' ? { ...i, kotPrintedAt: NOW } : i)),
    };
    expect(localKot(printed, { printedAt: NOW })).toBeNull();
    expect(kitchenKnows(printed.items[0]!)).toBe(true);
    expect(kitchenKnows(o.items[0]!)).toBe(false);
    const slip = localKot(
      {
        ...printed,
        items: printed.items.map((i) => (i.id === 'l-1' ? { ...i, status: 'cancelled' } : i)),
      },
      { printedAt: NOW, kind: 'void', lineIds: ['l-1'], voidReason: 'Guest left' },
    )!;
    expect(slip.kind).toBe('void');
    expect(slip.items).toEqual([
      { name: 'Dosa', quantity: 2, details: ['No onion'], note: 'Guest left', categoryId: null, picks: [], removals: ['onion'] },
    ]);
    expect(kotDataFromPosKot(slip, { orderTypeLabel: 'Dine in' }).kind).toBe('void');
  });

  it('the provisional bill is not a tax invoice, shows the reference and the estimate', () => {
    const o = order();
    const bill = provisionalBillData(o, { businessName: 'Cafe', printedAt: NOW, revised: true });
    expect(bill.provisional).toEqual({
      reference: 'A-0042',
      revised: true,
      note: 'Not a tax invoice. Your tax invoice will be available at the counter.',
    });
    expect(bill.receiptNumber).toBe('A-0042');
    expect(bill).not.toHaveProperty('gstin');
    expect(bill.items.map((i) => [i.name, i.quantity, i.lineTotal])).toEqual([
      ['Dosa', 2, 240],
      ['Water', 1, 15],
    ]);
    expect(bill.subtotal).toBe(255);
    expect(bill.total).toBe(o.pricing.total);
    expect(bill.paymentMethod).toBe('unpaid');
    expect(bill.balanceDue).toBe(o.pricing.total);
  });

  it('OFF-05a: the bill says where the tax invoice will be (the business-bound tracking link)', async () => {
    const o = { ...order(), trackingToken: '7f1c2a9e-4b1d-4c3e-9a2b-1c2d3e4f5a6b' };
    const base = 'https://app.example.in/order/track/';
    const url = await tillTrackingUrl('biz-1', o, base);
    // The server stores exactly this token at sync (tillTrackingToken).
    expect(url).toBe(`${base}${await tillTrackingToken('biz-1', o.trackingToken)}`);
    expect(url).not.toContain(o.trackingToken);
    expect(await tillTrackingUrl('biz-2', o, base)).not.toBe(url);
    expect(
      provisionalBillData(o, { businessName: 'Cafe', printedAt: NOW, trackingUrl: url }).provisional
        ?.note,
    ).toBe(`Not a tax invoice. Your tax invoice will be available at ${url} or at the counter.`);
    // No token, no prefix, or a non-https prefix: the counter only.
    expect(await tillTrackingUrl('biz-1', order(), base)).toBeNull();
    expect(await tillTrackingUrl('biz-1', o, null)).toBeNull();
    expect(await tillTrackingUrl('biz-1', o, 'http://localhost:5173/order/track/')).toBeNull();
    expect(provisionalBillNote(null)).toBe(
      'Not a tax invoice. Your tax invoice will be available at the counter.',
    );
  });

  it('labels: call label, then the server daily number, then the reference', () => {
    expect(
      localOrderLabel({ callLabel: 'A12', dailyNumber: 7, orderNumber: 'ORD-1', localRef: 'A-1' }),
    ).toBe('A12');
    expect(localOrderLabel({ dailyNumber: 7, orderNumber: 'ORD-1', localRef: 'A-1' })).toBe('7');
    expect(localOrderLabel({ dailyNumber: null, orderNumber: null, localRef: 'A-1' })).toBe('A-1');
    // OFF-04b: a personal device has no code, so no local reference.
    expect(
      localOrderLabel({
        id: '0199f0aa-1b2c-7d3e-8f40-5a6b7c8d7f3a',
        dailyNumber: null,
        orderNumber: null,
      }),
    ).toBe('#7F3A');
  });
});

describe('offlineReducerContext', () => {
  it('folds the raw menu and the kit into the reducer context', () => {
    const ctx = offlineReducerContext(
      { revision: 9, items: [{ id: 'm', name: 'M', price: 10 }], categories: [{ id: 'c' }] },
      {
        tax: { mode: 'regime', regime: 'gst_india', regionCode: '29' },
        regimeDefaultRate: 5,
        flatRate: 0,
        serviceChargeRate: 10,
        taxVersion: 2,
      },
    )!;
    expect(ctx.menu.revision).toBe(9);
    expect(ctx.tax).toEqual({ mode: 'regime', regime: 'gst_india', regionCode: '29' });
    expect(ctx.taxDefaults).toEqual({ regimeDefaultRate: 5, flatRate: 0 });
    expect(ctx.serviceChargeRate).toBe(10);
  });

  it('no menu → null; no kit → flat, untaxed estimate', () => {
    expect(offlineReducerContext(null, null)).toBeNull();
    expect(offlineReducerContext({ items: 'x' }, null)).toBeNull();
    const ctx = offlineReducerContext({ items: [] }, null)!;
    expect(ctx.tax).toEqual({ mode: 'flat' });
    expect(ctx.taxDefaults).toEqual({ regimeDefaultRate: 0, flatRate: 0 });
  });
});

describe('syncIndicator (§12.2)', () => {
  const status = (over: Partial<OutboxStatusSnapshot> = {}): OutboxStatusSnapshot => ({
    state: { kind: 'idle' },
    pending: 0,
    stuck: 0,
    needsReview: 0,
    failed: 0,
    oldestPendingAt: null,
    lastSyncAt: null,
    cursor: null,
    ...over,
  });
  const claims = { tz: 'Asia/Kolkata' } as OfflineGrantClaims;
  const okGate = (expiringSoon = false): OfflineWriteGate =>
    ({
      ok: true,
      staff: { uid: 'u', name: 'Asha', role: 'staff' },
      caps: {},
      grantId: 'g',
      expiresAt: Date.parse('2026-10-15T08:30:00.000Z'),
      expiringSoon,
      claims,
    }) as unknown as OfflineWriteGate;

  it('live and empty: Online; live and sending: Sending n…', () => {
    expect(syncIndicator({ online: true, status: status(), gate: null }).label).toBe('Online');
    const s = syncIndicator({ online: true, status: status({ pending: 3 }), gate: null });
    expect([s.state, s.label]).toEqual(['sending', 'Sending 3…']);
  });

  it('offline with a grant: count and expiry in the business time zone', () => {
    const s = syncIndicator({ online: false, status: status({ pending: 4 }), gate: okGate() });
    expect(s.state).toBe('offline');
    expect(s.label).toBe('Offline · 4 to send · until Thu 14:00');
    const soon = syncIndicator({ online: false, status: status(), gate: okGate(true) });
    expect(soon.state).toBe('offline-expiring');
    expect(soon.detail).toBe('Connect before 14:00 to keep billing.');
  });

  it('expired grant stops billing; no grant is read only; attention counts review rows', () => {
    const expired = syncIndicator({
      online: false,
      status: status({ needsReview: 1, stuck: 1 }),
      gate: { ok: false, reason: 'grant-expired', claims, expiresAt: 0 },
    });
    expect(expired).toMatchObject({ state: 'offline-stopped', tone: 'destructive', attention: 2 });
    expect(expired.label).toBe('Offline billing stopped');
    expect(
      syncIndicator({
        online: false,
        status: null,
        gate: { ok: false, reason: 'unsupported', claims: null, expiresAt: null },
      }).state,
    ).toBe('offline-read-only');
  });

  it('a revoked device says so; a paused outbox asks for a sign-in', () => {
    expect(
      syncIndicator({
        online: true,
        status: status({ state: { kind: 'stopped', reason: 'device_revoked' } }),
        gate: null,
      }).label,
    ).toBe('Device removed');
    expect(
      syncIndicator({
        online: true,
        status: status({ pending: 2, state: { kind: 'paused', reason: 'unauthorized' } }),
        gate: null,
      }).label,
    ).toBe('Sign in to send · 2 to send');
  });
});

describe('discountWithinCaps (§2.2, §6.7)', () => {
  const staff = { discountPct: 20, discountMaxAmount: 0 };
  const manager = { discountPct: 50, discountMaxAmount: 2000 };
  it('anyone up to 20 %; staff never above', () => {
    expect(discountWithinCaps(null, 1000, staff)).toBe(true);
    expect(discountWithinCaps({ type: 'percentage', value: 20 }, 1000, staff)).toBe(true);
    expect(discountWithinCaps({ type: 'percentage', value: 21 }, 1000, staff)).toBe(false);
    expect(discountWithinCaps({ type: 'fixed', value: 200 }, 1000, staff)).toBe(true);
    expect(discountWithinCaps({ type: 'fixed', value: 201 }, 1000, staff)).toBe(false);
  });
  it('a manager above 20 % within the percent and amount caps', () => {
    expect(discountWithinCaps({ type: 'percentage', value: 25 }, 1000, manager)).toBe(true);
    expect(discountWithinCaps({ type: 'percentage', value: 51 }, 1000, manager)).toBe(false);
    // 25 % of 10 000 is 2 500: over the 2 000 amount cap.
    expect(discountWithinCaps({ type: 'percentage', value: 25 }, 10_000, manager)).toBe(false);
    expect(discountWithinCaps({ type: 'fixed', value: 2001 }, 5000, manager)).toBe(false);
  });
  it('a fixed amount on an empty bill is never within a cap above 20 %', () => {
    expect(discountWithinCaps({ type: 'fixed', value: 10 }, 0, staff)).toBe(false);
  });
});

describe('offline takings (OFF-06, §8.1)', () => {
  it('are per grant and per tender; another grant starts at zero', () => {
    let t = offlineTakingsFor(null, 'g1');
    t = addOfflineTaking(t, 'cash', 100.1);
    t = addOfflineTaking(t, 'card', 50);
    t = addOfflineTaking(t, 'upi', 20.2);
    t = addOfflineTaking(t, 'wallet', 999);
    expect(t).toEqual({ grantId: 'g1', cash: 100.1, card: 50, upi: 20.2 });
    expect(offlineTakingsTotal(t)).toBe(170.3);
    expect(offlineTakingsFor(t, 'g1')).toEqual(t);
    expect(offlineTakingsFor(t, 'g2')).toEqual({ grantId: 'g2', cash: 0, card: 0, upi: 0 });
    expect(offlineTakingsFor({ grantId: 'g1', cash: -5, card: 'x' }, 'g1')).toEqual({
      grantId: 'g1',
      cash: 0,
      card: 0,
      upi: 0,
    });
  });
});

describe('approved discounts per offline period (OFF-07, §9)', () => {
  it('adds up per grant and starts again with a new grant', () => {
    let t = offlineApprovedDiscountsFor(null, 'g1');
    expect(t).toEqual({ grantId: 'g1', amount: 0 });
    t = addOfflineApprovedDiscount(t, 1200);
    t = addOfflineApprovedDiscount(t, 600.105);
    t = addOfflineApprovedDiscount(t, -50);
    expect(t.amount).toBe(1800.11);
    expect(offlineApprovedDiscountsFor(t, 'g1')).toEqual(t);
    expect(offlineApprovedDiscountsFor(t, 'g2')).toEqual({ grantId: 'g2', amount: 0 });
    expect(offlineApprovedDiscountsFor({ grantId: 'g1', amount: 'x' }, 'g1').amount).toBe(0);
  });
});
