/* eslint-disable @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-call, @typescript-eslint/no-unsafe-return, @typescript-eslint/no-unsafe-argument -- jest mock args are untyped */
// UI-4d: GET …/orders/activity, counts per business day and hour.
import { BadRequestException } from '@nestjs/common';
import type { BusinessId } from '@ocopus/domain';
import {
  activityHoursGranted,
  dayKeys,
  foldActivity,
  orderActivity,
} from './order-activity';

const BIZ = 'biz-1' as BusinessId;

function prismaWith(rows: unknown[], timezone: string | null = 'Asia/Kolkata') {
  return {
    business: {
      findUnique: jest.fn(() => Promise.resolve({ timezone, currency: 'INR' })),
    },
    $queryRaw: jest.fn(() => Promise.resolve(rows)),
  } as any;
}

describe('dayKeys', () => {
  it('lists every calendar day, inclusive, across a month end', () => {
    expect(dayKeys('2026-10-30', '2026-11-02')).toEqual([
      '2026-10-30',
      '2026-10-31',
      '2026-11-01',
      '2026-11-02',
    ]);
  });
  it('one day is one key', () => {
    expect(dayKeys('2026-10-30', '2026-10-30')).toEqual(['2026-10-30']);
  });
});

describe('foldActivity', () => {
  it('fills zero days and all 24 hours, and sums the hours across days', () => {
    const out = foldActivity(
      [
        { day: '2026-10-28', hour: 13, orders: 4n, cancelled: 1n },
        { day: '2026-10-30', hour: 13, orders: 2, cancelled: 0 },
        { day: '2026-10-30', hour: 20, orders: 5, cancelled: 2 },
      ],
      '2026-10-28',
      '2026-10-30',
      'Asia/Kolkata',
    );
    expect(out.days).toEqual([
      { date: '2026-10-28', orders: 4, cancelled: 1 },
      { date: '2026-10-29', orders: 0, cancelled: 0 },
      { date: '2026-10-30', orders: 7, cancelled: 2 },
    ]);
    expect(out.hours).toHaveLength(24);
    expect(out.hours[13]).toEqual({ hour: 13, orders: 6 });
    expect(out.hours[20]).toEqual({ hour: 20, orders: 5 });
    expect(out.hours[0]).toEqual({ hour: 0, orders: 0 });
    expect(out.timeZone).toBe('Asia/Kolkata');
  });

  it('ignores a row outside the window or with a bad hour', () => {
    const out = foldActivity(
      [
        { day: '2026-10-27', hour: 9, orders: 3, cancelled: 0 },
        { day: '2026-10-28', hour: 24, orders: 3, cancelled: 0 },
      ],
      '2026-10-28',
      '2026-10-28',
      'UTC',
    );
    expect(out.days).toEqual([{ date: '2026-10-28', orders: 3, cancelled: 0 }]);
    expect(out.hours.every((h) => h.hour !== 9 || h.orders === 3)).toBe(true);
    expect(out.hours.reduce((a, h) => a + h.orders, 0)).toBe(3);
  });
});

describe('orderActivity', () => {
  it('is scoped to the business, skips deleted orders and buckets in the business zone', async () => {
    const prisma = prismaWith([
      { day: '2026-10-30', hour: 9, orders: 1, cancelled: 0 },
    ]);
    const out = await orderActivity(prisma, BIZ, '2026-10-30', '2026-10-30');
    expect(prisma.business.findUnique).toHaveBeenCalledWith(
      expect.objectContaining({ where: { id: BIZ } }),
    );
    const sql = prisma.$queryRaw.mock.calls[0][0];
    expect(sql.sql).toContain('o.business_id = ?');
    expect(sql.sql).toContain('o.deleted_at IS NULL');
    // UTC-naive columns: read as UTC, then into the business clock.
    expect(sql.sql).toContain(
      "(o.created_at AT TIME ZONE 'UTC') AT TIME ZONE ?",
    );
    expect(sql.values).toContain(BIZ);
    expect(sql.values).toContain('Asia/Kolkata');
    // 30 Oct in IST = 29 Oct 18:30 UTC .. 30 Oct 18:30 UTC.
    const dates = sql.values.filter(
      (v: unknown) => v instanceof Date,
    ) as Date[];
    expect(dates.map((d) => d.toISOString())).toEqual([
      '2026-10-29T18:30:00.000Z',
      '2026-10-30T18:30:00.000Z',
    ]);
    expect(out.days).toEqual([{ date: '2026-10-30', orders: 1, cancelled: 0 }]);
  });

  it('never carries money: only counts come back', async () => {
    const prisma = prismaWith([]);
    const out = await orderActivity(prisma, BIZ, '2026-10-01', '2026-10-02');
    const sql = prisma.$queryRaw.mock.calls[0][0].sql as string;
    expect(sql).not.toMatch(/pricing|amount|total/i);
    expect(Object.keys(out.days[0]).sort()).toEqual([
      'cancelled',
      'date',
      'orders',
    ]);
  });

  it('falls back to UTC for a business with no valid zone', async () => {
    const prisma = prismaWith([], null);
    const out = await orderActivity(prisma, BIZ, '2026-10-01', '2026-10-01');
    expect(out.timeZone).toBe('UTC');
  });

  it('refuses a reversed or over-long window before touching orders', async () => {
    const prisma = prismaWith([]);
    await expect(
      orderActivity(prisma, BIZ, '2026-10-02', '2026-10-01'),
    ).rejects.toBeInstanceOf(BadRequestException);
    await expect(
      orderActivity(prisma, BIZ, '2024-01-01', '2026-10-01'),
    ).rejects.toBeInstanceOf(BadRequestException);
    expect(prisma.$queryRaw).not.toHaveBeenCalled();
  });
});

describe('activityHoursGranted (the peak-hours plan gate)', () => {
  it('is off on Free and without a business', () => {
    expect(activityHoursGranted({ tier: 'FREE', enabledFeatures: [] })).toBe(
      false,
    );
    expect(activityHoursGranted(null)).toBe(false);
    expect(activityHoursGranted({})).toBe(false);
  });
  it('is on where the plan grants full analytics, or a grant adds it', () => {
    expect(activityHoursGranted({ tier: 'GROWTH', enabledFeatures: [] })).toBe(
      true,
    );
    expect(activityHoursGranted({ tier: 'ENTERPRISE' })).toBe(true);
    expect(
      activityHoursGranted({
        tier: 'FREE',
        enabledFeatures: [],
        grants: ['full-analytics'],
      }),
    ).toBe(true);
  });
});
