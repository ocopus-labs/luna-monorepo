import { describe, expect, it } from 'vitest';
import { emptyCart, type PosCart } from '@ocopus/client-core';
import { planTillEntry } from './entry';

const line = { lineId: 'l1', menuItemId: 'm1', quantity: 2 } as unknown as PosCart['lines'][number];

function cart(over: Partial<PosCart> = {}): PosCart {
  return { ...emptyCart('dine_in'), ...over };
}

describe('opening the till for a table or a round (NAT-04)', () => {
  it('keeps the cart when nothing is asked for, or it is already for that table or round', () => {
    expect(planTillEntry(cart({ lines: [line] }), { tableId: null, roundOrderId: null }).kind).toBe(
      'keep',
    );
    expect(
      planTillEntry(cart({ lines: [line], tableId: 't5' }), { tableId: 't5', roundOrderId: null })
        .kind,
    ).toBe('keep');
    const round = cart({
      lines: [line],
      appendTo: { orderId: 'A', orderNumber: 'ORD-1', tableNumber: '5' },
    });
    expect(planTillEntry(round, { tableId: null, roundOrderId: 'A' }).kind).toBe('keep');
  });

  it('never sends a leftover round to another table: a free table asks first', () => {
    const round = cart({
      lines: [line],
      appendTo: { orderId: 'A', orderNumber: 'ORD-1', tableNumber: '5' },
    });
    expect(planTillEntry(round, { tableId: 't7', roundOrderId: null })).toEqual({
      kind: 'confirm',
      lines: 2,
    });
  });

  it('never moves table 5’s unsent lines onto table 7 silently', () => {
    expect(
      planTillEntry(cart({ lines: [line], tableId: 't5' }), { tableId: 't7', roundOrderId: null }),
    ).toEqual({
      kind: 'confirm',
      lines: 2,
    });
    expect(
      planTillEntry(cart({ lines: [line], tableId: 't5' }), { tableId: null, roundOrderId: 'B' })
        .kind,
    ).toBe('confirm');
  });

  it('clears a stale table or an empty round without asking', () => {
    expect(planTillEntry(cart({ tableId: 't5' }), { tableId: 't7', roundOrderId: null }).kind).toBe(
      'apply',
    );
    const emptyRound = cart({ appendTo: { orderId: 'A', orderNumber: 'ORD-1', tableNumber: '5' } });
    expect(planTillEntry(emptyRound, { tableId: 't7', roundOrderId: null }).kind).toBe('apply');
  });

  it('won’t touch an order whose placing is still unresolved', () => {
    const locked = cart({
      lines: [line],
      tableId: 't5',
      attempt: { key: 'k', hash: 'h', unresolved: true },
    });
    expect(planTillEntry(locked, { tableId: 't7', roundOrderId: null }).kind).toBe('blocked');
  });
});
