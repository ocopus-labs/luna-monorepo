import { describe, expect, it } from 'vitest';
import {
  DELIVERY_TRANSITIONS,
  RIDER_FAIL_REASONS,
  RIDER_FAIL_REASON_TEXT,
  RIDER_TARGET_STATUSES,
  canMoveDelivery,
  canRiderMove,
  deliverySteps,
  guestRiderView,
  RIDER_ARRIVING_M,
  RIDER_GUEST_DECIMALS,
  isRiderTargetStatus,
  riderLocationAccepted,
  riderMoveSettled,
  riderMovesFrom,
  riderNextMove,
} from '../src';

describe('rider moves (plan §4.9)', () => {
  it('are the delivery moves minus assigning', () => {
    for (const [from, tos] of Object.entries(DELIVERY_TRANSITIONS)) {
      for (const to of tos) {
        expect(canRiderMove(from, to)).toBe(from !== 'pending');
      }
    }
  });

  it('never let a rider assign, cancel or reopen', () => {
    expect(canRiderMove('pending', 'assigned')).toBe(false);
    expect(canRiderMove('assigned', 'cancelled')).toBe(false);
    expect(canRiderMove('delivered', 'in_transit')).toBe(false);
    expect(canRiderMove('failed', 'delivered')).toBe(false);
    expect(canRiderMove('assigned', 'delivered')).toBe(false);
    expect(riderMovesFrom('delivered')).toEqual([]);
    expect(riderMovesFrom('nonsense')).toEqual([]);
  });

  it('every rider move is a delivery move', () => {
    for (const s of ['assigned', 'picked_up', 'in_transit']) {
      for (const to of riderMovesFrom(s)) expect(canMoveDelivery(s, to)).toBe(true);
    }
  });

  it('the next button walks the forward flow', () => {
    expect(riderNextMove('assigned')).toBe('picked_up');
    expect(riderNextMove('picked_up')).toBe('in_transit');
    expect(riderNextMove('in_transit')).toBe('delivered');
    expect(riderNextMove('delivered')).toBeNull();
    expect(riderNextMove('pending')).toBeNull();
  });

  it('target statuses are typed', () => {
    for (const s of RIDER_TARGET_STATUSES) expect(isRiderTargetStatus(s)).toBe(true);
    expect(isRiderTargetStatus('assigned')).toBe(false);
    expect(isRiderTargetStatus(3)).toBe(false);
  });
});

describe('a retried rider move (offline queue)', () => {
  it('is settled at or past the asked status', () => {
    expect(riderMoveSettled('picked_up', 'picked_up')).toBe(true);
    expect(riderMoveSettled('in_transit', 'picked_up')).toBe(true);
    expect(riderMoveSettled('delivered', 'in_transit')).toBe(true);
    expect(riderMoveSettled('failed', 'failed')).toBe(true);
  });

  it('is not settled before it, or when the delivery went another way', () => {
    expect(riderMoveSettled('assigned', 'picked_up')).toBe(false);
    expect(riderMoveSettled('failed', 'delivered')).toBe(false);
    expect(riderMoveSettled('cancelled', 'picked_up')).toBe(false);
    expect(riderMoveSettled('delivered', 'failed')).toBe(false);
  });
});

describe('rider location (plan §4.10)', () => {
  it('is accepted only while the food is with the rider', () => {
    expect(riderLocationAccepted('picked_up')).toBe(true);
    expect(riderLocationAccepted('in_transit')).toBe(true);
    for (const s of ['pending', 'assigned', 'delivered', 'failed', 'cancelled']) {
      expect(riderLocationAccepted(s)).toBe(false);
    }
  });
});

describe('fail reasons', () => {
  it('each has staff words', () => {
    for (const r of RIDER_FAIL_REASONS) expect(RIDER_FAIL_REASON_TEXT[r].length).toBeGreaterThan(5);
  });
});

describe('the guest delivery steps (plan §6.1)', () => {
  const at = (orderStatus: string, deliveryStatus: string | null) =>
    deliverySteps({ orderStatus, deliveryStatus }).find((s) => s.state === 'current')?.id ?? 'all-done';

  it('follows the order until the rider has it, then the delivery', () => {
    expect(at('pending_approval', 'pending')).toBe('placed');
    expect(at('active', 'pending')).toBe('preparing');
    expect(at('preparing', 'assigned')).toBe('preparing');
    expect(at('ready', 'assigned')).toBe('preparing');
    expect(at('ready', 'picked_up')).toBe('picked_up');
    expect(at('ready', 'in_transit')).toBe('on_the_way');
    expect(at('ready', 'delivered')).toBe('all-done');
    expect(at('completed', null)).toBe('all-done');
  });

  it('marks earlier steps done and later ones upcoming', () => {
    const s = deliverySteps({ orderStatus: 'ready', deliveryStatus: 'picked_up' });
    expect(s.map((x) => x.state)).toEqual(['done', 'done', 'current', 'upcoming', 'upcoming']);
  });
});

describe('guest view of the rider point (CX8 privacy)', () => {
  const drop = { lat: 18.52043, lng: 73.85674 };

  it('rounds a far point to 3 decimals (~100 m), never the ~1 m fix', () => {
    const v = guestRiderView({ lat: 18.530987, lng: 73.871234 }, drop);
    expect(v).toEqual({ kind: 'point', lat: 18.531, lng: 73.871 });
    expect(RIDER_GUEST_DECIMALS).toBe(3);
  });

  it('says arriving instead of a point inside 150 m of the drop pin', () => {
    // ~0.001 deg latitude ≈ 111 m.
    expect(guestRiderView({ lat: drop.lat + 0.001, lng: drop.lng }, drop)).toEqual({ kind: 'arriving' });
    expect(guestRiderView(drop, drop)).toEqual({ kind: 'arriving' });
    expect(RIDER_ARRIVING_M).toBe(150);
  });

  it('sends a rounded point just outside 150 m', () => {
    // ~0.0015 deg latitude ≈ 167 m.
    const v = guestRiderView({ lat: drop.lat + 0.0015, lng: drop.lng }, drop);
    expect(v.kind).toBe('point');
  });

  it('sends nothing when there is no drop pin to measure against', () => {
    expect(guestRiderView({ lat: 18.5204321, lng: 73.8567456 }, null)).toEqual({ kind: 'hidden' });
    expect(guestRiderView({ lat: 18.52, lng: 73.85 }, { lat: Number.NaN, lng: 73.85 })).toEqual({ kind: 'hidden' });
  });
});
