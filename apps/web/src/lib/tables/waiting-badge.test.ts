import { describe, expect, it } from 'vitest';
import type { TableCallBadge } from '$lib/service-calls/state.svelte';
import { tableBadge, waitingOrderBadge } from './waiting-badge';

const openCall: TableCallBadge = { icon: 'call-staff', text: '0:40', tone: 'open', label: 'Call' };
const takenCall: TableCallBadge = { icon: 'on-my-way', text: 'Asha', tone: 'taken', label: 'Asha' };

describe('waitingOrderBadge (CQ-12)', () => {
  it('marks a table with a QR order waiting, in the warning tone', () => {
    expect(waitingOrderBadge(1)).toMatchObject({
      icon: 'qr',
      text: 'Order',
      tone: 'late',
      label: 'QR orders waiting for approval: 1',
    });
    expect(waitingOrderBadge(2)).toMatchObject({
      text: '2 orders',
      label: 'QR orders waiting for approval: 2',
    });
  });

  it('is nothing when no order waits', () => {
    expect(waitingOrderBadge(0)).toBeNull();
    expect(waitingOrderBadge(Number.NaN)).toBeNull();
  });
});

describe('tableBadge', () => {
  it('keeps an open guest call first (its timer matters most)', () => {
    expect(tableBadge(openCall, 1)).toBe(openCall);
  });

  it('shows the waiting order over a call someone already took', () => {
    expect(tableBadge(takenCall, 1)?.icon).toBe('qr');
    expect(tableBadge(takenCall, 0)).toBe(takenCall);
  });

  it('shows the waiting order alone, or nothing', () => {
    expect(tableBadge(null, 1)?.text).toBe('Order');
    expect(tableBadge(undefined, 0)).toBeNull();
  });
});
