/* eslint-disable @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-member-access -- hand-built prisma mocks are untyped */
import { listFunnel, listWhere, statusWhere } from './estimate-list-query';

/**
 * RX-70 list filters. `expired` is never stored: an open status (draft,
 * sent, accepted) past its validity date reads as expired, so an open
 * status filter only matches rows still in date, and the funnel's money
 * values exist only for those who may see totals.
 */

const TODAY = '2026-11-05';
const DAY = new Date('2026-11-05T00:00:00Z');
const OPEN = ['draft', 'sent', 'accepted'];

describe('statusWhere', () => {
  it('expired = an open status with validUntil before today', () => {
    expect(statusWhere('expired', TODAY)).toEqual({
      status: { in: OPEN },
      validUntil: { lt: DAY },
    });
  });

  it.each(OPEN)('%s only matches rows still in date', (s) => {
    expect(statusWhere(s as never, TODAY)).toEqual({
      status: s,
      validUntil: { gte: DAY },
    });
  });

  it.each(['declined', 'converted'])('%s ignores the date', (s) => {
    expect(statusWhere(s as never, TODAY)).toEqual({ status: s });
  });
});

describe('listWhere', () => {
  it('the scope comes first, then each filter', () => {
    const w = listWhere(
      { businessId: 'b', createdBy: 'u' },
      { status: 'sent', customerId: 'c', orderId: 'o', q: ' 0004 ' } as never,
      TODAY,
    );
    expect(w.AND).toEqual([
      { businessId: 'b', createdBy: 'u' },
      { status: 'sent', validUntil: { gte: DAY } },
      { customerId: 'c' },
      { convertedOrderId: 'o' },
      { number: { contains: '0004', mode: 'insensitive' } },
    ]);
  });

  it('expiring = open and valid for at most 3 more days', () => {
    const w = listWhere(
      { businessId: 'b' },
      { expiry: 'expiring' } as never,
      TODAY,
    );
    expect((w.AND as unknown[])[1]).toEqual({
      status: { in: OPEN },
      validUntil: { gte: DAY, lte: new Date('2026-11-08T00:00:00Z') },
    });
  });
});

const bucket = (status: string, n: number, total: number) => ({
  status,
  _count: { _all: n },
  _sum: { total },
});

function fakePrisma() {
  const groupBy = jest
    .fn()
    // in date
    .mockResolvedValueOnce([
      bucket('draft', 2, 100),
      bucket('sent', 3, 300),
      bucket('converted', 1, 50),
    ])
    // past their date
    .mockResolvedValueOnce([
      bucket('sent', 4, 400),
      bucket('declined', 1, 10),
      bucket('converted', 2, 70),
    ]);
  const count = jest.fn().mockResolvedValueOnce(9).mockResolvedValueOnce(3);
  return { estimate: { groupBy, count } };
}

describe('listFunnel', () => {
  const scope = { businessId: 'b', createdBy: 'u' };

  it('an open estimate past its date counts as expired, not open', async () => {
    const f = await listFunnel(fakePrisma() as never, scope, TODAY, true);
    expect(f).toMatchObject({
      open: 5,
      sent: 3,
      expired: 4,
      converted: 3,
      declined: 1,
      made: 13,
      everSent: 9,
      everAccepted: 3,
      openValue: '400.00',
      convertedValue: '120.00',
    });
  });

  it('no money values without seeTotals', async () => {
    const f = await listFunnel(fakePrisma() as never, scope, TODAY, false);
    expect(f.openValue).toBeNull();
    expect(f.convertedValue).toBeNull();
    expect(f.open).toBe(5);
  });

  it('every read is in the caller scope', async () => {
    const prisma = fakePrisma();
    await listFunnel(prisma as never, scope, TODAY, false);
    const calls = [
      ...prisma.estimate.groupBy.mock.calls,
      ...prisma.estimate.count.mock.calls,
    ];
    expect(calls).toHaveLength(4);
    for (const [arg] of calls) expect(arg.where).toMatchObject(scope);
  });
});
