import type { Prisma } from '@prisma/client';
import {
  CAMPAIGN_RETURN_DAYS,
  campaignReturn,
  foldReturn,
} from './campaign-return';

describe('campaign return (UI-4e funnel)', () => {
  it('is null before anything was sent, with no query', async () => {
    const prisma = { $queryRaw: jest.fn() };
    expect(
      await campaignReturn(prisma as never, 'b-1', 'c-1', null),
    ).toBeNull();
    expect(prisma.$queryRaw).not.toHaveBeenCalled();
  });

  it('folds the count and whether windows are still open', () => {
    expect(foldReturn({ customers: BigInt(7), open: true })).toEqual({
      days: CAMPAIGN_RETURN_DAYS,
      customers: 7,
      open: true,
    });
    expect(foldReturn(undefined)).toEqual({
      days: 14,
      customers: 0,
      open: false,
    });
  });

  it('counts distinct sent recipients with an order in this business, no PII column', async () => {
    const prisma = {
      $queryRaw: jest.fn().mockResolvedValue([{ customers: 3, open: false }]),
    };
    const now = new Date('2026-10-30T00:00:00Z');
    const out = await campaignReturn(
      prisma as never,
      'b-1',
      'c-1',
      new Date('2026-10-01T05:00:00Z'),
      now,
    );
    expect(out).toEqual({ days: 14, customers: 3, open: false });
    const q = (prisma.$queryRaw.mock.calls as unknown as [Prisma.Sql][])[0][0];
    // Both tables scoped to the business; only sent recipients; cancelled
    // and deleted orders left out; the window from the email onwards.
    expect(q.sql.match(/business_id = /g)).toHaveLength(2);
    expect(q.sql).toContain("r.status = 'sent'");
    expect(q.sql).toContain("o.status NOT IN ('cancelled', 'refunded')");
    expect(q.sql).toContain('o.deleted_at IS NULL');
    expect(q.sql).toContain('o.created_at >= r.sent_at');
    expect(q.sql).not.toMatch(/phone|email_|name|address/i);
    expect(q.values.filter((v) => v === 'b-1')).toHaveLength(2);
    expect(q.values).toEqual(expect.arrayContaining(['c-1', 14, now]));
  });
});
