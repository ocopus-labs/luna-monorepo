import { describe, expect, it } from 'vitest';
import {
  OFFLINE_APPROVAL_METHOD,
  isOfflineApprover,
  offlineApprovalOf,
  offlineApproverChoices,
  offlineDiscountFigures,
  offlineDiscountVerdict,
} from '../src/offline-approval';
import { offlineCommandShapeError } from '../src/offline-commands';
import {
  DEFAULT_OFFLINE_SETTINGS,
  offlineCapsFor,
  offlineGrantLimitsOf,
  type OfflineGrantStaff,
} from '../src/offline-grant';

const settings = { ...DEFAULT_OFFLINE_SETTINGS };
const staffCaps = offlineCapsFor('staff', settings)!;
const managerCaps = offlineCapsFor('manager', settings)!;
const limits = offlineGrantLimitsOf(settings, 'INR');

describe('offlineDiscountFigures', () => {
  it('prices like the order routes: capped at the subtotal, to the paisa', () => {
    expect(offlineDiscountFigures({ type: 'percentage', value: 30 }, 1000)).toEqual({
      percent: 30,
      amount: 300,
    });
    expect(offlineDiscountFigures({ type: 'fixed', value: 250 }, 1000)).toEqual({
      percent: 25,
      amount: 250,
    });
    expect(offlineDiscountFigures({ type: 'fixed', value: 5000 }, 1000).amount).toBe(1000);
    expect(offlineDiscountFigures({ type: 'percentage', value: 33.333 }, 99.99).amount).toBe(33.33);
    expect(offlineDiscountFigures({ type: 'fixed', value: 10 }, 0)).toEqual({ percent: 0, amount: 0 });
  });
});

describe('offlineDiscountVerdict (§9 defaults: 50 %, ₹2 000 per order, ₹10 000 per period)', () => {
  const base = { subtotal: 4000, limits, usedThisPeriod: 0 };

  it('up to 20 % needs nothing and counts nothing', () => {
    const v = offlineDiscountVerdict({
      ...base,
      discount: { type: 'percentage', value: 20 },
      actorCaps: staffCaps,
    });
    expect(v).toMatchObject({ aboveStaff: false, within: true, needsApproval: false });
  });

  it('a STAFF discount above 20 % needs a manager; a manager approves within the limits', () => {
    const v = offlineDiscountVerdict({
      ...base,
      discount: { type: 'percentage', value: 30 },
      actorCaps: staffCaps,
    });
    expect(v).toMatchObject({ aboveStaff: true, ownOk: false, needsApproval: true, within: false });
    expect(v.beyondApproval).toBeNull();
    const approved = offlineDiscountVerdict({
      ...base,
      discount: { type: 'percentage', value: 30 },
      actorCaps: staffCaps,
      approverCaps: managerCaps,
    });
    expect(approved).toMatchObject({ approverOk: true, within: true, amount: 1200 });
  });

  it('refuses above 50 %, above ₹2 000 on one order, and past ₹10 000 this period', () => {
    const pct = offlineDiscountVerdict({
      ...base,
      discount: { type: 'percentage', value: 55 },
      actorCaps: staffCaps,
      approverCaps: managerCaps,
    });
    expect(pct).toMatchObject({ within: false, beyondApproval: 'percent' });
    const amount = offlineDiscountVerdict({
      ...base,
      subtotal: 10_000,
      discount: { type: 'percentage', value: 25 },
      actorCaps: staffCaps,
      approverCaps: managerCaps,
    });
    expect(amount).toMatchObject({ within: false, beyondApproval: 'amount', amount: 2500 });
    const period = offlineDiscountVerdict({
      ...base,
      usedThisPeriod: 9_000,
      discount: { type: 'percentage', value: 30 },
      actorCaps: staffCaps,
      approverCaps: managerCaps,
    });
    expect(period).toMatchObject({ within: false, beyondApproval: 'period' });
    // Exactly at the period limit still passes.
    const edge = offlineDiscountVerdict({
      ...base,
      usedThisPeriod: 8_800,
      discount: { type: 'percentage', value: 30 },
      actorCaps: staffCaps,
      approverCaps: managerCaps,
    });
    expect(edge.within).toBe(true);
  });

  it("a manager's own discount is implicit within their own caps", () => {
    const v = offlineDiscountVerdict({
      ...base,
      discount: { type: 'percentage', value: 40 },
      actorCaps: managerCaps,
    });
    expect(v).toMatchObject({ ownOk: true, needsApproval: false, within: true });
  });

  it('no grant limits = nothing above 20 %', () => {
    const v = offlineDiscountVerdict({
      ...base,
      limits: null,
      discount: { type: 'percentage', value: 25 },
      actorCaps: managerCaps,
      approverCaps: managerCaps,
    });
    expect(v).toMatchObject({ within: false, beyondApproval: 'percent' });
  });
});

describe('approvers', () => {
  const entry = (uid: string, role: OfflineGrantStaff['role']): OfflineGrantStaff => ({
    uid,
    name: uid,
    role,
    caps: offlineCapsFor(role, settings)!,
  });
  const claims = {
    staff: [
      entry('asha', 'staff'),
      entry('meera', 'manager'),
      entry('owner', 'restaurant_owner'),
      entry('nopin', 'manager'),
    ],
  };

  it('MANAGER+ with approveOffline only', () => {
    expect(isOfflineApprover(claims.staff[0])).toBe(false);
    expect(isOfflineApprover(claims.staff[1])).toBe(true);
    const off = offlineCapsFor('manager', { ...settings, approvePerPeriod: 0 })!;
    expect(isOfflineApprover({ role: 'manager', caps: off })).toBe(false);
    // A forged caps flag on a STAFF entry is not enough.
    expect(isOfflineApprover({ role: 'staff', caps: { ...staffCaps, approveOffline: true } })).toBe(
      false,
    );
  });

  it('lists managers with a PIN here, never the person asking', () => {
    expect(offlineApproverChoices(claims, 'asha', ['asha', 'meera', 'owner']).map((s) => s.uid)).toEqual(
      ['meera', 'owner'],
    );
    expect(offlineApproverChoices(claims, 'meera', ['meera']).map((s) => s.uid)).toEqual([]);
  });

  it('builds an approval the command envelope accepts', () => {
    const a = offlineApprovalOf('meera', Date.UTC(2026, 9, 16, 9, 30));
    expect(a).toEqual({
      approverUserId: 'meera',
      method: OFFLINE_APPROVAL_METHOD,
      at: '2026-10-16T09:30:00.000Z',
    });
    expect(offlineCommandShapeError({ approval: a })).not.toBe('approval');
  });
});
