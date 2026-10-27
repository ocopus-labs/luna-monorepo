/* eslint-disable @typescript-eslint/no-explicit-any, @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-call, @typescript-eslint/no-unsafe-return -- hand-built prisma double */
import { LedgerService } from './ledger.service';

/** RX-45: the period lock is hard: it moves forward only (back = the owner's reopen). */
function env(lockedThrough: string | null) {
  const log: string[] = [];
  const tx: any = {
    $executeRaw: jest.fn(async (q: any) => {
      log.push(
        String(q?.[0] ?? q?.sql ?? '').includes('advisory')
          ? 'close-lock'
          : 'exec',
      );
      return 1;
    }),
    ledgerPeriodLock: {
      findUnique: jest.fn(async () =>
        lockedThrough
          ? {
              lockedThrough: new Date(`${lockedThrough}T00:00:00Z`),
              updatedAt: new Date(),
            }
          : null,
      ),
      upsert: jest.fn(async () => log.push('upsert')),
    },
    auditLog: { create: jest.fn(async () => log.push('audit')) },
  };
  const prisma: any = {
    business: {
      findUnique: jest.fn(async () => ({
        currency: 'INR',
        timezone: 'Asia/Kolkata',
      })),
    },
    ledgerPeriodLock: tx.ledgerPeriodLock,
    $transaction: jest.fn(async (cb: any) => cb(tx)),
  };
  return { service: new LedgerService(prisma), log, tx };
}

describe('LedgerService.setPeriodLock (RX-45 hard lock)', () => {
  beforeEach(() =>
    jest.useFakeTimers({ now: new Date('2026-10-27T06:00:00Z') }),
  );
  afterEach(() => jest.useRealTimers());

  it('moving back is refused (409 PERIOD_REOPEN_REQUIRED) and nothing is written', async () => {
    const e = env('2026-09-30');
    await expect(
      e.service.setPeriodLock('b-1', '2026-08-31', { userId: 'u-1' }),
    ).rejects.toMatchObject({
      response: {
        code: 'PERIOD_REOPEN_REQUIRED',
        details: { lockedThrough: '2026-09-30' },
      },
    });
    expect(e.tx.ledgerPeriodLock.upsert).not.toHaveBeenCalled();
    expect(e.log[0]).toBe('close-lock');
  });

  it('forward takes the close lock first, then writes the lock and its audit row', async () => {
    const e = env('2026-08-31');
    await e.service.setPeriodLock('b-1', '2026-09-30', { userId: 'u-1' });
    expect(e.log).toEqual(['close-lock', 'upsert', 'audit']);
  });
});
