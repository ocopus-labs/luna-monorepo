/* eslint-disable @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-call, @typescript-eslint/no-unsafe-argument, @typescript-eslint/require-await -- hand-built Prisma and mail mocks are untyped */
import { AuditChainService, SEAL_BATCH } from './audit-chain.service';

/**
 * The service only drives the SQL sealer/verifier (the real chain is proven
 * on pos_test by test/audit-chain.e2e-spec.ts). Here: batching, the report
 * shape and the anchor log.
 */
describe('AuditChainService', () => {
  it('seals each pending business in batches until one comes back short', async () => {
    const seals = [SEAL_BATCH, SEAL_BATCH, 7, 3, 0];
    const queries: string[] = [];
    const prisma: any = {
      $queryRaw: jest.fn(async (strings: TemplateStringsArray) => {
        const sql = strings.join('?');
        queries.push(sql);
        if (sql.includes('DISTINCT') && sql.includes('franchise_audit_logs')) {
          return [{ franchise_id: 'f1' }];
        }
        if (sql.includes('DISTINCT')) {
          return [{ business_id: 'b1' }, { business_id: 'b2' }];
        }
        if (sql.includes('franchise_audit_chain_seal(')) return [{ n: 2 }];
        return [{ n: seals.shift() ?? 0 }];
      }),
    };
    const res = await new AuditChainService(prisma).sealPending();
    // b1: 1000 + 1000 + 7; b2: 3; f1: 2 (RX-34); platform: 0.
    expect(res).toEqual({
      businesses: 2,
      franchises: 1,
      rows: 2 * SEAL_BATCH + 12,
    });
    expect(
      queries.filter((q) => q.includes(' audit_chain_seal(')),
    ).toHaveLength(4);
    expect(
      queries.filter((q) => q.includes('franchise_audit_chain_seal(')),
    ).toHaveLength(1);
    expect(
      queries.filter((q) => q.includes('platform_audit_chain_seal(')),
    ).toHaveLength(1);
  });

  it('reports the first broken row', async () => {
    const prisma: any = {
      $queryRaw: jest.fn(async (strings: TemplateStringsArray) => {
        const sql = strings.join('?');
        if (sql.includes('audit_chain_verify')) {
          return [
            {
              checked: BigInt(4),
              unsealed: BigInt(1),
              last_seq: BigInt(4),
              first_broken_id: 'row-5',
              broken_reason: 'hash_mismatch',
            },
          ];
        }
        return [{ n: 0 }];
      }),
    };
    const report = await new AuditChainService(prisma).verifyBusiness('b1');
    expect(report).toMatchObject({
      chain: 'business:b1',
      ok: false,
      checked: 4,
      unsealed: 1,
      lastSeq: 4,
      firstBrokenId: 'row-5',
      reason: 'hash_mismatch',
    });
  });

  it('an intact chain is ok', async () => {
    const prisma: any = {
      $queryRaw: jest.fn(async (strings: TemplateStringsArray) =>
        strings.join('?').includes('verify')
          ? [
              {
                checked: 10,
                unsealed: 0,
                last_seq: 10,
                first_broken_id: null,
                broken_reason: null,
              },
            ]
          : [{ n: 0 }],
      ),
    };
    const report = await new AuditChainService(prisma).verifyPlatform();
    expect(report).toMatchObject({ chain: 'platform', ok: true, checked: 10 });
  });

  it('logs one PII-free anchor line per chain head that moved', async () => {
    const prisma: any = {
      auditChainHead: {
        findMany: jest.fn(async () => [
          {
            chainKey: 'business:b1',
            lastSeq: BigInt(42),
            lastHash: 'ab'.repeat(32),
          },
          {
            chainKey: 'platform',
            lastSeq: BigInt(7),
            lastHash: 'cd'.repeat(32),
          },
        ]),
      },
    };
    const service = new AuditChainService(prisma);
    const log = jest
      .spyOn((service as any).logger, 'log')
      .mockImplementation(() => undefined);
    expect(await service.logAnchors(new Date('2026-10-17T06:00:00Z'))).toBe(2);
    expect(log).toHaveBeenCalledWith(
      `audit chain anchor business:b1 seq=42 hash=${'ab'.repeat(32)}`,
    );
    const since =
      prisma.auditChainHead.findMany.mock.calls[0][0].where.updatedAt.gte;
    expect(since.toISOString()).toBe('2026-10-17T04:55:00.000Z');
  });
});
