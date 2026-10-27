import { ConflictException } from '@nestjs/common';
import { bookDate } from 'src/modules/ledger';
import {
  assertBooksOpen,
  booksLockedThrough,
  isInClosedPeriod,
} from './books-period';

const lockedAt = (key: string | null) => ({
  ledgerPeriodLock: {
    findUnique: jest
      .fn()
      .mockResolvedValue(
        key ? { lockedThrough: new Date(`${key}T00:00:00.000Z`) } : null,
      ),
  },
});

describe('RX-45 hard lock for back-office documents', () => {
  it('refuses a date on or before the lock with 409 PERIOD_CLOSED and the lock date', async () => {
    const db = lockedAt('2026-09-30');
    await expect(
      assertBooksOpen(db, 'b-1', '2026-09-30'),
    ).rejects.toMatchObject({
      response: {
        code: 'PERIOD_CLOSED',
        details: { lockedThrough: '2026-09-30', date: '2026-09-30' },
      },
    });
    await expect(
      assertBooksOpen(db, 'b-1', new Date('2026-09-15T00:00:00.000Z')),
    ).rejects.toBeInstanceOf(ConflictException);
    expect(db.ledgerPeriodLock.findUnique).toHaveBeenCalledWith({
      where: { businessId: 'b-1' },
      select: { lockedThrough: true },
    });
  });

  it('lets an open date through, and checks every date given (an edit moving out of a closed month is refused)', async () => {
    const db = lockedAt('2026-09-30');
    await expect(
      assertBooksOpen(db, 'b-1', '2026-10-01'),
    ).resolves.toBeUndefined();
    await expect(
      assertBooksOpen(db, 'b-1', '2026-09-20', '2026-10-05'),
    ).rejects.toMatchObject({ response: { code: 'PERIOD_CLOSED' } });
    await expect(
      assertBooksOpen(db, 'b-1', null, undefined),
    ).resolves.toBeUndefined();
  });

  it('nothing closed: everything passes (and a client without the model is "nothing closed")', async () => {
    await expect(
      assertBooksOpen(lockedAt(null), 'b-1', '2020-01-01'),
    ).resolves.toBeUndefined();
    await expect(booksLockedThrough({}, 'b-1')).resolves.toBeNull();
    expect(isInClosedPeriod(null, '2020-01-01')).toBe(false);
    expect(isInClosedPeriod('2026-09-30', '2026-09-30')).toBe(true);
  });

  it('holds the shared side of the month-close lock before reading the lock', async () => {
    const order: string[] = [];
    const db = {
      $executeRaw: jest.fn(async (q: { sql: string; values: unknown[] }) => {
        order.push('lock');
        expect(q.sql).toContain('pg_advisory_xact_lock_shared');
        expect(q.values).toEqual(['ledger-close:b-1']);
        return 1;
      }),
      ledgerPeriodLock: {
        findUnique: jest.fn(async () => {
          order.push('read');
          return null;
        }),
      },
    };
    await assertBooksOpen(db, 'b-1', '2026-10-01');
    expect(order).toEqual(['lock', 'read']);
  });

  it('a till sale dated in a closed month is never refused: it books on the first open day', () => {
    // The till never calls assertBooksOpen; the projector moves its posting.
    expect(bookDate('2026-09-28', '2026-09-30')).toBe('2026-10-01');
    expect(bookDate('2026-10-02', '2026-09-30')).toBe('2026-10-02');
  });
});
