import { describe, expect, it } from 'vitest';
import { drawerClosedRefusal, paymentBody, splitBody } from '../src/pos/api';

describe('QA P0-3: cash with no drawer open', () => {
  it('reads the refusal and whether this caller may record it late', () => {
    expect(
      drawerClosedRefusal({ code: 'CASH_DRAWER_CLOSED', details: { canRecordLate: true } }),
    ).toEqual({ canRecordLate: true });
    expect(drawerClosedRefusal({ code: 'CASH_DRAWER_CLOSED' })).toEqual({ canRecordLate: false });
    expect(drawerClosedRefusal({ code: 'DRAWER_NOT_OPEN' })).toBeNull();
    expect(drawerClosedRefusal(null)).toBeNull();
  });

  it('sends lateCash only when asked', () => {
    const base = {
      orderId: 'o-1',
      method: 'cash' as const,
      amountMinor: 10000n,
      cashReceivedMinor: 10000n,
      idempotencyKey: 'k-1',
    };
    expect(paymentBody(base, 'INR')).not.toHaveProperty('lateCash');
    expect(paymentBody({ ...base, lateCash: true }, 'INR')).toMatchObject({
      lateCash: true,
      amount: 100,
    });
    const rows = [{ method: 'cash' as const, amountMinor: 5000n }];
    expect(splitBody('o-1', rows, 'k-2', 'INR')).not.toHaveProperty('lateCash');
    expect(splitBody('o-1', rows, 'k-2', 'INR', { lateCash: true })).toMatchObject({
      lateCash: true,
    });
  });

  it('QA P0-5: a tip is sent apart from the amount', () => {
    expect(
      paymentBody(
        {
          orderId: 'o-1',
          method: 'card',
          amountMinor: 50000n,
          tipMinor: 4000n,
          idempotencyKey: 'k-3',
        },
        'INR',
      ),
    ).toMatchObject({ amount: 500, tipAmount: 40 });
  });
});
