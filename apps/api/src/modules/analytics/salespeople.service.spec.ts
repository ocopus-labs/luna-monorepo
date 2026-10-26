import { ForbiddenException } from '@nestjs/common';
import { USER_ROLES } from '@ocopus/domain';
import {
  SALESPEOPLE_ROLES,
  SalespeopleService,
  bucketSalespeople,
} from './salespeople.service';

/**
 * RX-33 salesperson report folding: one bucket per currency (the business
 * currency first), commission joined by user id, a member with commission
 * but no sales still listed, totals exactly the sum of the rows; and the
 * role gate (STAFF never).
 */
describe('bucketSalespeople', () => {
  const names = new Map([
    ['u-asha', 'Asha'],
    ['u-ravi', 'Ravi'],
  ]);
  const sale = (
    currency: string,
    staffId: string | null,
    net: number,
    discount = 0,
  ) => ({
    currency,
    staffId,
    quantity: 1,
    grossValue: net + discount,
    lineDiscounts: discount,
    netValue: net,
    items: 1,
  });

  it('buckets per currency, business currency first, never adding across', () => {
    const out = bucketSalespeople(
      'INR',
      [sale('USD', 'u-ravi', 40), sale('INR', 'u-asha', 100.1, 10)],
      [],
      names,
    );
    expect(out.map((b) => b.currency)).toEqual(['INR', 'USD']);
    expect(out[0].totalNetValue).toBe(100.1);
    expect(out[0].totalGrossValue).toBe(110.1);
    expect(out[1].totalNetValue).toBe(40);
  });

  it('joins commission by user id; a member with only commission still gets a row', () => {
    const out = bucketSalespeople(
      'INR',
      [sale('INR', 'u-asha', 1000), sale('INR', null, 50)],
      [
        {
          currency: 'INR',
          userId: 'u-asha',
          earned: 100,
          reversed: 10,
          net: 90,
          lines: 2,
        },
        {
          currency: 'INR',
          userId: 'u-ravi',
          earned: 5.05,
          reversed: 0,
          net: 5.05,
          lines: 1,
        },
        {
          currency: 'INR',
          userId: 'u-gone',
          earned: 1,
          reversed: 0,
          net: 1,
          lines: 1,
        },
      ],
      names,
    );
    const rows = out[0].rows;
    expect(rows.map((r) => r.name)).toEqual([
      'Asha',
      'No salesperson',
      'Ravi',
      'Removed staff',
    ]);
    expect(rows[0].commission).toEqual({
      earned: 100,
      reversed: 10,
      net: 90,
      lines: 2,
    });
    expect(rows[2]).toMatchObject({ staffId: 'u-ravi', netValue: 0 });
    expect(out[0].totalCommission).toBe(96.05);
  });

  it('totals are the exact sum of the rows (no float drift)', () => {
    const out = bucketSalespeople(
      'INR',
      [sale('INR', 'a', 0.1), sale('INR', 'b', 0.2), sale('INR', 'c', 0.7)],
      [],
      new Map(),
    );
    expect(out[0].totalNetValue).toBe(1);
  });
});

describe('SalespeopleService role gate', () => {
  const service = new SalespeopleService({} as never, {} as never);

  it('STAFF is refused before any read', async () => {
    await expect(
      service.getSalespeople('b-1', {}, USER_ROLES.STAFF),
    ).rejects.toBeInstanceOf(ForbiddenException);
    await expect(
      service.getVariants('b-1', {}, USER_ROLES.STAFF),
    ).rejects.toBeInstanceOf(ForbiddenException);
  });

  it('the payroll roles: MANAGER and above and ACCOUNTANT, never STAFF', () => {
    expect(SALESPEOPLE_ROLES).toContain(USER_ROLES.ACCOUNTANT);
    expect(SALESPEOPLE_ROLES).toContain(USER_ROLES.MANAGER);
    expect(SALESPEOPLE_ROLES).not.toContain(USER_ROLES.STAFF);
  });
});
