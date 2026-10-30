import { foldUpiAgeing, upiAgeingSql } from './upi-ageing';
import { listUpiToVerify } from './upi-to-verify';

/** UI-4d: how long the UPI still to verify has been waiting. */

describe('foldUpiAgeing', () => {
  it('one entry per currency, every bucket in order, paise-exact', () => {
    const a = foldUpiAgeing([
      { currency: 'INR', bucket: 'older', count: 1, amount: '0.10' },
      { currency: 'INR', bucket: 'recent', count: 2, amount: '0.20' },
      { currency: 'AED', bucket: 'week', count: 1, amount: '12.50' },
    ]);
    expect(a).toEqual([
      {
        currency: 'AED',
        count: 1,
        amount: 12.5,
        buckets: [
          { id: 'recent', count: 0, amount: 0 },
          { id: 'week', count: 1, amount: 12.5 },
          { id: 'older', count: 0, amount: 0 },
        ],
      },
      {
        currency: 'INR',
        count: 3,
        amount: 0.3,
        buckets: [
          { id: 'recent', count: 2, amount: 0.2 },
          { id: 'week', count: 0, amount: 0 },
          { id: 'older', count: 1, amount: 0.1 },
        ],
      },
    ]);
  });
  it('nothing waiting: no entries', () => {
    expect(foldUpiAgeing([])).toEqual([]);
  });
});

describe('upiAgeingSql', () => {
  const q = upiAgeingSql('biz-1', 'Asia/Kolkata');
  it('reads only this business’s unverified UPI', () => {
    expect(q.sql).toContain('p.business_id = ?');
    expect(q.sql).toContain("p.method = 'upi'");
    expect(q.sql).toContain("p.verification = 'unverified'");
    expect(q.sql).toContain('p.deleted_at IS NULL');
    expect(q.values).toContain('biz-1');
  });
  it('counts days on the business calendar from when the till took it', () => {
    expect(q.sql).toContain('COALESCE(p.client_captured_at, p.created_at)');
    // UTC-naive columns: read as UTC, then into the business clock.
    expect(q.sql.replace(/\s+/g, ' ')).toContain(
      "(COALESCE(p.client_captured_at, p.created_at) AT TIME ZONE 'UTC') AT TIME ZONE ?",
    );
    expect(q.sql).toContain('(now() AT TIME ZONE ?)::date');
    expect(q.values.filter((v) => v === 'Asia/Kolkata')).toHaveLength(2);
    expect(q.sql).toContain(
      "WHEN q.age <= 1 THEN 'recent' WHEN q.age <= 6 THEN 'week' ELSE 'older'",
    );
  });
});

describe('listUpiToVerify carries the ageing', () => {
  it('in the business time zone, beside the rows', async () => {
    const queryRaw = jest
      .fn()
      .mockResolvedValue([
        { currency: 'INR', bucket: 'week', count: 4, amount: '880' },
      ]);
    const prisma = {
      business: {
        findUnique: jest
          .fn()
          .mockResolvedValue({ timezone: 'Asia/Dubai', currency: 'AED' }),
      },
      payment: {
        findMany: jest.fn().mockResolvedValue([]),
        count: jest.fn().mockResolvedValue(4),
      },
      device: { findMany: jest.fn() },
      $queryRaw: queryRaw,
    };
    const r = await listUpiToVerify(
      { prisma, tx: {} as never, notify: jest.fn() } as never,
      'biz-9',
      'unverified',
    );
    expect(r.openCount).toBe(4);
    expect(r.ageing).toEqual([
      {
        currency: 'INR',
        count: 4,
        amount: 880,
        buckets: [
          { id: 'recent', count: 0, amount: 0 },
          { id: 'week', count: 4, amount: 880 },
          { id: 'older', count: 0, amount: 0 },
        ],
      },
    ]);
    expect(prisma.business.findUnique).toHaveBeenCalledWith(
      expect.objectContaining({ where: { id: 'biz-9' } }),
    );
    const sql = (queryRaw.mock.calls as { values: unknown[] }[][])[0][0];
    expect(sql.values).toEqual(['Asia/Dubai', 'Asia/Dubai', 'biz-9']);
  });
});
