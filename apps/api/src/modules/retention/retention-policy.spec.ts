import { RETENTION_POLICY, RETENTION_SWEEPS } from '@ocopus/domain';
import { retentionMode, retentionOnly } from './retention.config';
import {
  RetentionService,
  describe as describeSweep,
} from './retention.service';
import { runBatched } from './retention-sweeps';

/**
 * The engine against the policy table (compliance PR-3): every sweep row of
 * RETENTION_POLICY has a sweep the service runs, the gate is off by
 * default, and log lines carry counts only. The per-policy before/after
 * fixtures run on a real database in test/retention.e2e-spec.ts.
 */
describe('retention gate (RETENTION_ENABLE)', () => {
  it('is off when unset, whatever NODE_ENV says', () => {
    expect(retentionMode({})).toBe('off');
    expect(retentionMode({ NODE_ENV: 'production' })).toBe('off');
    expect(
      retentionMode({ NODE_ENV: 'development', RETENTION_ENABLE: '' }),
    ).toBe('off');
    expect(retentionMode({ RETENTION_ENABLE: 'nonsense' })).toBe('off');
  });

  it('reads on and dry-run', () => {
    expect(retentionMode({ RETENTION_ENABLE: 'on' })).toBe('on');
    expect(retentionMode({ RETENTION_ENABLE: 'ON' })).toBe('on');
    expect(retentionMode({ RETENTION_ENABLE: 'dry-run' })).toBe('dry-run');
  });

  it('limits to known sweep ids', () => {
    expect(retentionOnly({})).toBeNull();
    expect([
      ...(retentionOnly({
        RETENTION_ONLY: 'staff-sessions, bogus,audit-logs',
      }) ?? []),
    ]).toEqual(['staff-sessions', 'audit-logs']);
  });
});

describe('RetentionService', () => {
  const svc = (calls: string[]) => {
    const inactive = {
      sweep: jest.fn(
        () => (
          calls.push('inactive-guests'),
          Promise.resolve({ sweep: 'inactive-guests' })
        ),
      ),
    };
    const offboarding = {
      sweep: jest.fn(
        () => (
          calls.push('business-offboarding'),
          Promise.resolve({ sweep: 'business-offboarding' })
        ),
      ),
    };
    const prisma = {
      $queryRaw: jest.fn(() => Promise.resolve([{ n: 0 }])),
      $executeRaw: jest.fn(() => Promise.resolve(0)),
    };
    return {
      s: new RetentionService(
        prisma as never,
        inactive as never,
        offboarding as never,
      ),
      prisma,
    };
  };

  it('has a sweep for every sweep row of the policy table', async () => {
    const policySweeps = RETENTION_POLICY.flatMap((r) =>
      r.enforcedBy.kind === 'sweep' ? [r.enforcedBy.sweep] : [],
    );
    expect(new Set(policySweeps)).toEqual(new Set(RETENTION_SWEEPS));
    const calls: string[] = [];
    const { s } = svc(calls);
    const results = await s.run(new Date(), { dryRun: true });
    expect(results.map((r) => r.sweep)).toEqual([...RETENTION_SWEEPS]);
  });

  it('does nothing on the schedule while the gate is off', async () => {
    const before = process.env.RETENTION_ENABLE;
    delete process.env.RETENTION_ENABLE;
    const { s, prisma } = svc([]);
    await expect(s.scheduled()).resolves.toBeNull();
    expect(prisma.$queryRaw).not.toHaveBeenCalled();
    expect(prisma.$executeRaw).not.toHaveBeenCalled();
    if (before !== undefined) process.env.RETENTION_ENABLE = before;
  });

  it('a dry run never writes', async () => {
    const { s, prisma } = svc([]);
    prisma.$queryRaw.mockResolvedValue([{ n: 7 }]);
    await s.run(new Date(), { dryRun: true });
    expect(prisma.$executeRaw).not.toHaveBeenCalled();
  });

  it('logs counts only', () => {
    const line = describeSweep({
      sweep: 'order-guest-contacts',
      dryRun: false,
      due: 3,
      affected: 2,
      batches: 1,
      capped: false,
      detail: { orders: 2 },
    });
    expect(line).toBe(
      'Retention order-guest-contacts: due=3 affected=2 batches=1 orders=2',
    );
  });
});

describe('runBatched', () => {
  it('stops at a short batch, and reports capped at maxBatches', async () => {
    const opts = { dryRun: false, batchSize: 2, maxBatches: 3 };
    const short = jest.fn().mockResolvedValueOnce(2).mockResolvedValueOnce(1);
    await expect(
      runBatched(opts, () => Promise.resolve(3), short),
    ).resolves.toEqual({
      due: 3,
      affected: 3,
      batches: 2,
      capped: false,
    });
    const full = jest.fn().mockResolvedValue(2);
    await expect(
      runBatched(opts, () => Promise.resolve(10), full),
    ).resolves.toMatchObject({
      batches: 3,
      capped: true,
    });
  });

  it('runs nothing when nothing is due or in a dry run', async () => {
    const step = jest.fn();
    await runBatched(
      { dryRun: false, batchSize: 5, maxBatches: 2 },
      () => Promise.resolve(0),
      step,
    );
    await runBatched(
      { dryRun: true, batchSize: 5, maxBatches: 2 },
      () => Promise.resolve(9),
      step,
    );
    expect(step).not.toHaveBeenCalled();
  });
});
