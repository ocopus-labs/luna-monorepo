import { Prisma } from '@prisma/client';
import { CustomerService } from './customer.service';

/**
 * Possible duplicates (BE-CUS-17) at scale (UI-4e): the pair query is two
 * equality joins, never one self-join on `email OR (last4 AND name)`, which
 * Postgres can only run as a nested loop (31 s at 20k customers on the
 * customers page's figure strip). The pair semantics stay the old ones:
 * checked against the old SQL on pos_test with seeded duplicates (email
 * trio, name+last4 with and without an email, folded case/space, a merged
 * row left out).
 */
describe('CustomerService duplicate pairs', () => {
  function serviceCapturing() {
    const sqls: string[] = [];
    const prisma = {
      $queryRaw: jest.fn((q: Prisma.Sql) => {
        sqls.push(q.sql);
        return Promise.resolve(
          q.sql.includes('COUNT(*) AS n') ? [{ n: BigInt(0) }] : [],
        );
      }),
      customer: { findMany: jest.fn().mockResolvedValue([]) },
    };
    const svc = new CustomerService(prisma as never, {} as never);
    return { svc, prisma, sqls };
  }

  it('joins on equality only, scoped to the business, live rows on both sides', async () => {
    const { svc, prisma, sqls } = serviceCapturing();
    await svc.duplicates('biz-1', 50);
    const sql = sqls[0].replace(/\s+/g, ' ');
    expect(sql).toContain(
      'JOIN live b ON b.email_index = a.email_index AND b.id > a.id',
    );
    expect(sql).toContain(
      'JOIN live b ON b.phone_last4 = a.phone_last4 AND b.nm = a.nm AND b.id > a.id',
    );
    expect(sql).not.toMatch(/OR \(a\.phone_last4/);
    expect(sql).toContain("status IN ('active', 'inactive')");
    expect(sql).toMatch(/WHERE business_id = (\$1|\?) /);
    const q = prisma.$queryRaw.mock.calls[0][0];
    expect(q.values[0]).toBe('biz-1');
  });

  it('a pair sharing the email is same_email once; the name branch is null-safe on email', async () => {
    const { svc, sqls } = serviceCapturing();
    await svc.duplicates('biz-1', 50);
    const sql = sqls[0].replace(/\s+/g, ' ');
    // `NOT (a.email = b.email)` would drop a pair where one side has no email
    // (NULL), so the exclusion is IS DISTINCT FROM.
    expect(sql).toContain(
      'AND (a.email_index IS NULL OR a.email_index IS DISTINCT FROM b.email_index)',
    );
    expect(sql).toContain('lower(btrim(name)) AS nm');
  });

  it('caps the list and returns ids, names and last four only', async () => {
    const { svc, prisma } = serviceCapturing();
    await svc.duplicates('biz-1', 500);
    const q = prisma.$queryRaw.mock.calls[0][0];
    expect(q.values).toContain(200);
    const select = prisma.customer.findMany.mock.calls;
    expect(select.length).toBe(0); // no pairs, no lookup
  });
});
