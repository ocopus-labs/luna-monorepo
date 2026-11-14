import { describe, expect, it } from 'vitest';
import type { OrderAuditEntry, OrderView } from '@ocopus/client-core';
import { describeActivity } from './activity';

/**
 * RE-4 / CQ-11: the history names who approved a void, a lower quantity, a
 * cancel or a discount (the server sends `approvedBy` and, on the detail
 * read, `approvedByName`).
 */
const order = {
  lines: [{ id: 'line-1', name: 'Butter Naan' }],
} as unknown as OrderView;
const money = (n: unknown) => `₹${String(n)}`;

function entry(action: string, details: Record<string, unknown>): OrderAuditEntry {
  return {
    action,
    details,
    actorName: 'Sam',
    actorKind: 'staff',
  } as unknown as OrderAuditEntry;
}

const approved = { approvedBy: 'u-mgr', approvedByName: 'Meera', approval: 'manager_pin' };

describe('describeActivity names the approver', () => {
  it('on a lowered quantity', () => {
    const line = describeActivity(
      entry('order.item_quantity_updated', { itemId: 'line-1', newQuantity: 2, ...approved }),
      order,
      money,
    );
    expect(line.text).toContain('Butter Naan');
    expect(line.detail).toBe('Approved by Meera');
  });

  it('on a voided line, after its reason', () => {
    const line = describeActivity(
      entry('order.item_cancelled', {
        itemId: 'line-1',
        reason: 'customer_changed_mind',
        ...approved,
      }),
      order,
      money,
    );
    expect(line.detail).toMatch(/ · Approved by Meera$/);
  });

  it('on a cancelled order and a discount', () => {
    expect(
      describeActivity(
        entry('order.cancelled', { reason: 'Walked out', ...approved }),
        order,
        money,
      ).detail,
    ).toBe('Walked out · Approved by Meera');
    expect(describeActivity(entry('order.discount_applied', approved), order, money).detail).toBe(
      'Approved by Meera',
    );
  });

  it('a change nobody had to approve has no approver', () => {
    expect(
      describeActivity(
        entry('order.item_quantity_updated', { itemId: 'line-1', newQuantity: 3 }),
        order,
        money,
      ).detail,
    ).toBeNull();
  });
});
