import type { SubprocessorChange } from '@ocopus/domain';
import { SubprocessorNoticeService } from './subprocessor-notice.service';

/**
 * The owners' 30-day sub-processor change notice (compliance PR-5): each
 * change is announced once, only to owners who kept the notice on, and the
 * platform audit row carries counts, never addresses.
 */
const change = (
  over: Partial<SubprocessorChange> = {},
): SubprocessorChange => ({
  id: '2026-12-add-example',
  kind: 'add',
  subprocessor: 'Example SMS Ltd',
  summary: 'Sends sign-in codes by SMS.',
  effectiveFrom: '2026-12-31',
  ...over,
});

const make = () => {
  const prisma = {
    platformAuditLog: {
      findFirst: jest.fn().mockResolvedValue(null),
      create: jest.fn().mockResolvedValue({}),
    },
    user: {
      findMany: jest.fn().mockResolvedValue([
        { id: 'u-1', email: 'owner1@x.test', preferences: null },
        {
          id: 'u-2',
          email: 'owner2@x.test',
          preferences: { subprocessorNotices: false },
        },
      ]),
    },
  };
  const mail = {
    sendBillingNotice: jest.fn().mockResolvedValue({ suppressed: true }),
  };
  return {
    service: new SubprocessorNoticeService(prisma as any, mail as any),
    prisma,
    mail,
  };
};

const NOW = new Date('2026-11-01T00:00:00Z');

describe('SubprocessorNoticeService', () => {
  it('emails subscribed owners once and records counts only', async () => {
    const { service, prisma, mail } = make();
    const res = await service.run(NOW, [change()]);
    expect(res).toEqual([
      { changeId: '2026-12-add-example', recipients: 1, late: false },
    ]);
    expect(mail.sendBillingNotice).toHaveBeenCalledTimes(1);
    expect(mail.sendBillingNotice.mock.calls[0][0]).toBe('owner1@x.test');
    expect(mail.sendBillingNotice.mock.calls[0][2]).toBe(
      'subprocessor-notice:2026-12-add-example:u-1',
    );
    const audit = prisma.platformAuditLog.create.mock.calls[0][0].data;
    expect(audit).toEqual(
      expect.objectContaining({
        action: 'subprocessor.change_notice',
        targetType: 'subprocessor',
        targetId: '2026-12-add-example',
      }),
    );
    expect(JSON.stringify(audit)).not.toContain('@');
  });

  it('skips a change already announced or already in effect', async () => {
    const { service, prisma, mail } = make();
    prisma.platformAuditLog.findFirst.mockResolvedValueOnce({ id: 'p-1' });
    const res = await service.run(NOW, [
      change(),
      change({ id: 'past', effectiveFrom: '2026-10-01' }),
    ]);
    expect(res).toEqual([]);
    expect(mail.sendBillingNotice).not.toHaveBeenCalled();
  });

  it('holds every notice without recording it when SUBPROCESSOR_NOTICES=off', async () => {
    const { service, prisma, mail } = make();
    const before = process.env.SUBPROCESSOR_NOTICES;
    process.env.SUBPROCESSOR_NOTICES = 'off';
    try {
      expect(await service.run(NOW, [change()])).toEqual([]);
    } finally {
      if (before === undefined) delete process.env.SUBPROCESSOR_NOTICES;
      else process.env.SUBPROCESSOR_NOTICES = before;
    }
    expect(mail.sendBillingNotice).not.toHaveBeenCalled();
    expect(prisma.platformAuditLog.create).not.toHaveBeenCalled();
    // Left on, the same change still goes out once.
    expect(await service.run(NOW, [change()])).toHaveLength(1);
  });

  it('flags a notice given less than 30 days ahead', async () => {
    const { service } = make();
    const [r] = await service.run(NOW, [
      change({ effectiveFrom: '2026-11-15' }),
    ]);
    expect(r.late).toBe(true);
  });

  it('only asks owners of live businesses who are not being deleted', async () => {
    const { service, prisma } = make();
    await service.recipients();
    expect(prisma.user.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          deletionRequestedAt: null,
          ownedRestaurants: { some: { status: { not: 'deleted' } } },
        },
      }),
    );
  });
});
