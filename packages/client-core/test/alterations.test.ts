import { describe, expect, it } from 'vitest';
import { alterationKeys } from '../src/orders/alterations';
import { parsePosOrder } from '../src/pos/model';
import { readClassOf } from '../src/query/classes';

describe('RX-49 alteration tickets', () => {
  it('ticket reads are class C (measurements never kept on a device)', () => {
    expect(readClassOf(alterationKeys.list('b1', { due: 'today' }))).toBe('C');
    expect(readClassOf(alterationKeys.ticket('b1', 't1'))).toBe('C');
  });

  it('a till order line keeps its id and catalog item (the ticket names them)', () => {
    const order = parsePosOrder({
      id: 'o1',
      currency: 'INR',
      items: [
        { id: 'l1', menuItemId: 'm-jacket', name: 'Jacket', quantity: 1, totalPrice: 2625 },
        { name: 'Legacy line', quantity: 1, totalPrice: 10 },
      ],
      pricing: {},
      payments: [],
    });
    expect(order.lines[0]).toMatchObject({ id: 'l1', menuItemId: 'm-jacket' });
    expect(order.lines[1]!.id).toBeUndefined();
  });
});
