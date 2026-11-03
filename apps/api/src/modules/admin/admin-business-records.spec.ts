/**
 * pa03 › Audit tab (UI-4g fix): the business's own audit rows are read with
 * the DTO's fields only. Reading the whole row put the hash-chain columns
 * (`chain_seq`, a BigInt) in the response, and the JSON serialiser threw:
 * the tab was a 500 for any business whose log had been sealed.
 */
import { AdminBusinessRecordsService } from './admin-business-records.service';

function harness(rows: unknown[]) {
  const findMany = jest.fn().mockResolvedValue(rows);
  const prisma = {
    auditLog: { findMany, count: jest.fn().mockResolvedValue(rows.length) },
    platformAuditLog: { create: jest.fn().mockResolvedValue({}) },
  };
  const svc = new AdminBusinessRecordsService({ prisma } as never);
  return { svc, findMany };
}

const ctx = {
  adminId: 'admin-1',
  ipAddress: '127.0.0.1',
  userAgent: 'jest',
} as unknown as Parameters<
  AdminBusinessRecordsService['adminGetBusinessAuditLogs']
>[1];

describe('adminGetBusinessAuditLogs', () => {
  it('selects only what the tab shows: never the chain columns', async () => {
    const { svc, findMany } = harness([]);
    await svc.adminGetBusinessAuditLogs('biz-1', ctx, {});
    const calls = findMany.mock.calls as unknown as [[unknown]];
    const args = calls[0][0] as {
      where: { businessId: string };
      select: Record<string, unknown>;
      include?: unknown;
    };
    expect(args.where.businessId).toBe('biz-1');
    expect(args.include).toBeUndefined();
    expect(Object.keys(args.select).sort()).toEqual(
      [
        'action',
        'createdAt',
        'details',
        'id',
        'ipAddress',
        'resource',
        'resourceId',
        'user',
      ].sort(),
    );
  });

  it('returns rows that serialise, with the email masked and the details scrubbed', async () => {
    const { svc } = harness([
      {
        id: 'a1',
        action: 'order.create',
        resource: 'order',
        resourceId: 'o1',
        createdAt: new Date('2026-11-03T10:00:00Z'),
        ipAddress: null,
        details: { customerName: 'Ravi Kumar', total: 120 },
        user: { id: 'u1', name: 'Asha', email: 'asha@example.test' },
      },
    ]);
    const out = await svc.adminGetBusinessAuditLogs('biz-1', ctx, {});
    const json = JSON.stringify(out);
    expect(json).not.toContain('asha@example.test');
    expect(json).not.toContain('Ravi Kumar');
    expect(out.data[0]).not.toHaveProperty('chainSeq');
  });
});
