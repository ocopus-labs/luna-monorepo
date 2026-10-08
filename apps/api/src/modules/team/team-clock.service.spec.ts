import { Prisma } from '@prisma/client';
import { TeamClockService, type ClockActor } from './team-clock.service';

/**
 * The time clock (BE-TEAM-12..15, -27): one open shift per member, 409s on a
 * double tap, the 16-hour auto-close, and managers' audited corrections.
 */

const HOUR = 3600_000;
const STAFF: ClockActor = {
  userId: 'u-s',
  role: 'staff',
  businessUserId: 'bu-s',
};
const MANAGER: ClockActor = {
  userId: 'u-m',
  role: 'manager',
  businessUserId: 'bu-m',
};
const code = (c: string) => ({
  response: expect.objectContaining({ code: c }),
});

const shiftRow = (over: Record<string, unknown> = {}) => ({
  id: 'cs-1',
  restaurantId: 'b-1',
  userId: 'u-s',
  status: 'active',
  clockInAt: new Date(Date.now() - 2 * HOUR),
  clockOutAt: null,
  durationMins: null,
  notes: null,
  closedReason: null,
  autoClosed: false,
  editedByUserId: null,
  editedAt: null,
  editReason: null,
  originalClockInAt: null,
  originalClockOutAt: null,
  createdAt: new Date(),
  updatedAt: new Date(),
  ...over,
});

function setup() {
  const prisma: Record<string, any> = {
    staffShift: {
      create: jest.fn((args: { data: Record<string, unknown> }) =>
        Promise.resolve(shiftRow({ ...args.data, clockInAt: new Date() })),
      ),
      findFirst: jest.fn().mockResolvedValue(null),
      findFirstOrThrow: jest.fn(),
      findMany: jest.fn().mockResolvedValue([]),
      count: jest.fn().mockResolvedValue(0),
      update: jest.fn((args: { data: Record<string, unknown> }) =>
        Promise.resolve(shiftRow(args.data)),
      ),
      updateMany: jest.fn().mockResolvedValue({ count: 1 }),
    },
    businessUser: {
      findFirst: jest
        .fn()
        .mockResolvedValue({ id: 'bu-s', role: 'staff', userId: 'u-s' }),
      findMany: jest.fn().mockResolvedValue([]),
    },
    user: {
      findMany: jest.fn().mockResolvedValue([{ id: 'u-m', name: 'Ravi' }]),
    },
    restaurant: {
      findUnique: jest.fn().mockResolvedValue({ franchiseId: null }),
    },
    franchiseUser: { findFirst: jest.fn().mockResolvedValue(null) },
    $queryRaw: jest.fn().mockResolvedValue([]),
  };
  const audit = { create: jest.fn().mockResolvedValue(undefined) };
  const service = new TeamClockService(prisma as never, audit as never);
  return { service, prisma, audit };
}

describe('clock in (BE-TEAM-12)', () => {
  it('creates one open shift and audits it', async () => {
    const { service, prisma, audit } = setup();
    const shift = await service.clockIn('b-1', STAFF);
    expect(shift.status).toBe('active');
    expect(prisma.staffShift.create).toHaveBeenCalledWith({
      data: { restaurantId: 'b-1', userId: 'u-s', status: 'active' },
    });
    expect(audit.create).toHaveBeenCalledWith(
      'b-1',
      'u-s',
      'CLOCK_IN',
      'staff_shift',
      'cs-1',
      { businessUserId: 'bu-s' },
      undefined,
    );
  });

  it('a concurrent second tap hits the unique index and gets 409 SHIFT_ALREADY_OPEN', async () => {
    const { service, prisma } = setup();
    prisma.staffShift.create
      .mockResolvedValueOnce(shiftRow())
      .mockRejectedValueOnce(
        new Prisma.PrismaClientKnownRequestError('unique', {
          code: 'P2002',
          clientVersion: 'x',
        }),
      );
    const [a, b] = await Promise.allSettled([
      service.clockIn('b-1', STAFF),
      service.clockIn('b-1', STAFF),
    ]);
    expect(a.status).toBe('fulfilled');
    expect(b).toMatchObject({
      status: 'rejected',
      reason: code('SHIFT_ALREADY_OPEN'),
    });
    expect(prisma.staffShift.create).toHaveBeenCalledTimes(2);
  });

  it('closes a forgotten shift (> 16 h) for this member before clocking in', async () => {
    const { service, prisma } = setup();
    await service.clockIn('b-1', STAFF);
    expect(prisma.$queryRaw).toHaveBeenCalledTimes(1);
    const values = prisma.$queryRaw.mock.calls[0].slice(1);
    expect(values).toEqual(expect.arrayContaining([16, 960, 'b-1', 'u-s']));
  });

  it('franchise-only access has no membership to clock against', async () => {
    const { service } = setup();
    await expect(
      service.clockIn('b-1', { userId: 'u-fo', role: 'franchise_owner' }),
    ).rejects.toMatchObject(code('TEAM_NO_MEMBERSHIP'));
  });
});

describe('clock out (BE-TEAM-12)', () => {
  it('closes the open shift with its duration', async () => {
    const { service, prisma } = setup();
    const open = shiftRow({ clockInAt: new Date(Date.now() - 90 * 60_000) });
    prisma.staffShift.findFirst.mockResolvedValue(open);
    prisma.staffShift.findFirstOrThrow.mockResolvedValue(
      shiftRow({
        status: 'completed',
        durationMins: 90,
        closedReason: 'clock_out',
      }),
    );

    const shift = await service.clockOut('b-1', STAFF, '  closed the bar  ');

    const args = prisma.staffShift.updateMany.mock.calls[0][0];
    expect(args.where).toEqual({
      id: 'cs-1',
      restaurantId: 'b-1',
      status: 'active',
    });
    expect(args.data).toMatchObject({
      status: 'completed',
      durationMins: 90,
      notes: 'closed the bar',
      closedReason: 'clock_out',
      autoClosed: false,
    });
    expect(shift.durationMins).toBe(90);
  });

  it('409 NO_OPEN_SHIFT when not clocked in', async () => {
    const { service } = setup();
    await expect(
      service.clockOut('b-1', STAFF, undefined),
    ).rejects.toMatchObject(code('NO_OPEN_SHIFT'));
  });

  it('409 NO_OPEN_SHIFT when a double tap already closed it', async () => {
    const { service, prisma } = setup();
    prisma.staffShift.findFirst.mockResolvedValue(shiftRow());
    prisma.staffShift.updateMany.mockResolvedValue({ count: 0 });
    await expect(
      service.clockOut('b-1', STAFF, undefined),
    ).rejects.toMatchObject(code('NO_OPEN_SHIFT'));
  });

  it('past 16 h, clocking out caps the shift at 16 h and flags it auto-closed (D7)', async () => {
    const { service, prisma, audit } = setup();
    const start = new Date(Date.now() - 20 * HOUR);
    prisma.staffShift.findFirst.mockResolvedValue(
      shiftRow({ clockInAt: start }),
    );
    prisma.staffShift.findFirstOrThrow.mockResolvedValue(
      shiftRow({ status: 'completed' }),
    );

    await service.clockOut('b-1', STAFF, undefined);

    const data = prisma.staffShift.updateMany.mock.calls[0][0].data;
    expect(data.clockOutAt).toEqual(new Date(start.getTime() + 16 * HOUR));
    expect(data).toMatchObject({
      durationMins: 960,
      autoClosed: true,
      closedReason: 'auto',
    });
    expect(audit.create.mock.calls[0][2]).toBe('CLOCK_AUTO_CLOSE');
  });
});

describe('current shift and the auto-closed notice', () => {
  it('returns the open shift and the latest uncorrected auto-close from the last 7 days', async () => {
    const { service, prisma } = setup();
    prisma.staffShift.findFirst
      .mockResolvedValueOnce(shiftRow())
      .mockResolvedValueOnce(
        shiftRow({ id: 'cs-old', status: 'completed', autoClosed: true }),
      );

    const res = await service.getCurrent('b-1', STAFF);

    expect(res.shift?.id).toBe('cs-1');
    expect(res.autoClosedNotice?.id).toBe('cs-old');
    const noticeWhere = prisma.staffShift.findFirst.mock.calls[1][0].where;
    expect(noticeWhere).toMatchObject({
      restaurantId: 'b-1',
      userId: 'u-s',
      autoClosed: true,
      editedAt: null,
    });
  });
});

describe('on duty and history (BE-TEAM-13, -14)', () => {
  it('lists open shifts with membership ids, scoped to the business', async () => {
    const { service, prisma } = setup();
    prisma.staffShift.findMany.mockResolvedValue([
      { ...shiftRow(), user: { id: 'u-s', name: 'Priya', image: null } },
    ]);
    prisma.businessUser.findMany.mockResolvedValue([
      { id: 'bu-s', userId: 'u-s' },
    ]);

    const res = await service.getActive('b-1');

    expect(res).toMatchObject({
      count: 1,
      shifts: [{ shiftId: 'cs-1', businessUserId: 'bu-s', name: 'Priya' }],
    });
    expect(prisma.staffShift.findMany.mock.calls[0][0].where).toEqual({
      restaurantId: 'b-1',
      status: 'active',
    });
    expect(
      prisma.businessUser.findMany.mock.calls[0][0].where.restaurantId,
    ).toBe('b-1');
  });

  it('filters history by start time in [from, to) and by member', async () => {
    const { service, prisma } = setup();
    await service.getHistory('b-1', {
      from: '2026-10-05T18:30:00.000Z',
      to: '2026-10-06T18:30:00.000Z',
      businessUserId: 'bu-s',
    });
    expect(prisma.businessUser.findFirst.mock.calls[0][0].where).toEqual({
      id: 'bu-s',
      restaurantId: 'b-1',
    });
    expect(prisma.staffShift.findMany.mock.calls[0][0].where).toEqual({
      restaurantId: 'b-1',
      userId: 'u-s',
      clockInAt: {
        gte: new Date('2026-10-05T18:30:00.000Z'),
        lt: new Date('2026-10-06T18:30:00.000Z'),
      },
    });
  });

  it('refuses a backwards or longer-than-62-day range', async () => {
    const { service } = setup();
    await expect(
      service.getHistory('b-1', {
        from: '2026-10-06T00:00:00Z',
        to: '2026-10-05T00:00:00Z',
      }),
    ).rejects.toThrow('after');
    await expect(
      service.getHistory('b-1', {
        from: '2026-01-01T00:00:00Z',
        to: '2026-06-01T00:00:00Z',
      }),
    ).rejects.toThrow('62 days');
  });

  it('a member of another business is not found', async () => {
    const { service, prisma } = setup();
    prisma.businessUser.findFirst.mockResolvedValue(null);
    await expect(
      service.getHistory('b-1', { businessUserId: 'bu-x' }),
    ).rejects.toThrow('not found');
  });
});

describe('corrections (BE-TEAM-15)', () => {
  const closed = () =>
    shiftRow({
      status: 'completed',
      clockInAt: new Date('2026-10-05T03:30:00Z'),
      clockOutAt: new Date('2026-10-05T19:30:00Z'),
      durationMins: 960,
      autoClosed: true,
      closedReason: 'auto',
    });

  it('corrects times with a reason, keeps the originals and audits before / after', async () => {
    const { service, prisma, audit } = setup();
    prisma.staffShift.findFirst.mockResolvedValue(closed());

    await service.correct(
      'b-1',
      'cs-1',
      { clockOutAt: '2026-10-05T12:00:00Z', reason: 'Forgot to clock out' },
      MANAGER,
    );

    const data = prisma.staffShift.update.mock.calls[0][0].data;
    expect(data).toMatchObject({
      clockOutAt: new Date('2026-10-05T12:00:00Z'),
      durationMins: 510,
      editedByUserId: 'u-m',
      editReason: 'Forgot to clock out',
      originalClockInAt: new Date('2026-10-05T03:30:00Z'),
      originalClockOutAt: new Date('2026-10-05T19:30:00Z'),
    });
    const details = audit.create.mock.calls[0][5];
    expect(details.before.durationMins).toBe(960);
    expect(details.after.durationMins).toBe(510);
    expect(JSON.stringify(details)).not.toContain('Forgot');
  });

  it('nobody corrects their own entry', async () => {
    const { service, prisma } = setup();
    prisma.staffShift.findFirst.mockResolvedValue(shiftRow({ userId: 'u-m' }));
    await expect(
      service.correct(
        'b-1',
        'cs-1',
        { clockOutAt: new Date().toISOString(), reason: 'x' },
        MANAGER,
      ),
    ).rejects.toMatchObject(code('CLOCK_SELF_CORRECTION'));
  });

  it("a manager can't correct another manager's entry", async () => {
    const { service, prisma } = setup();
    prisma.staffShift.findFirst.mockResolvedValue(closed());
    prisma.businessUser.findFirst.mockResolvedValue({
      id: 'bu-2',
      role: 'manager',
    });
    await expect(
      service.correct(
        'b-1',
        'cs-1',
        { clockOutAt: '2026-10-05T12:00:00Z', reason: 'x' },
        MANAGER,
      ),
    ).rejects.toMatchObject(code('TEAM_OWNER_REQUIRED'));
  });

  it('refuses an end before the start, in the future, or over 24 h', async () => {
    const { service, prisma } = setup();
    prisma.staffShift.findFirst.mockResolvedValue(closed());
    for (const clockOutAt of [
      '2026-10-05T03:00:00Z',
      new Date(Date.now() + 2 * HOUR).toISOString(),
      '2026-10-06T05:00:00Z',
    ]) {
      await expect(
        service.correct('b-1', 'cs-1', { clockOutAt, reason: 'x' }, MANAGER),
      ).rejects.toMatchObject(code('CLOCK_CORRECTION_INVALID'));
    }
  });

  it('an open shift needs a clock-out time', async () => {
    const { service, prisma } = setup();
    prisma.staffShift.findFirst.mockResolvedValue(shiftRow());
    await expect(
      service.correct(
        'b-1',
        'cs-1',
        { clockInAt: new Date(Date.now() - HOUR).toISOString(), reason: 'x' },
        MANAGER,
      ),
    ).rejects.toMatchObject(code('CLOCK_SHIFT_OPEN'));
  });

  it('without a membership row to rank, only an owner may correct', async () => {
    const { service, prisma } = setup();
    prisma.staffShift.findFirst.mockResolvedValue(closed());
    prisma.businessUser.findFirst.mockResolvedValue(null);
    await expect(
      service.correct(
        'b-1',
        'cs-1',
        { clockOutAt: '2026-10-05T12:00:00Z', reason: 'x' },
        MANAGER,
      ),
    ).rejects.toMatchObject(code('TEAM_OWNER_REQUIRED'));
    await expect(
      service.correct(
        'b-1',
        'cs-1',
        { clockOutAt: '2026-10-05T12:00:00Z', reason: 'x' },
        { userId: 'u-o', role: 'restaurant_owner', businessUserId: 'bu-o' },
      ),
    ).resolves.toBeDefined();
  });

  it('only finds entries of this business', async () => {
    const { service, prisma } = setup();
    await expect(
      service.correct(
        'b-1',
        'cs-x',
        { clockOutAt: '2026-10-05T12:00:00Z', reason: 'x' },
        MANAGER,
      ),
    ).rejects.toThrow('not found');
    expect(prisma.staffShift.findFirst.mock.calls[0][0].where).toEqual({
      id: 'cs-x',
      restaurantId: 'b-1',
    });
  });
});

describe('the auto-close sweep (D7)', () => {
  it('a lazy close always names the business', async () => {
    const { service } = setup();
    await expect(service.autoCloseStaleFor('')).rejects.toThrow(
      'needs a business',
    );
  });

  it('audits each shift it closed, as the system', async () => {
    const { service, prisma, audit } = setup();
    prisma.$queryRaw.mockResolvedValue([
      { id: 'cs-1', restaurant_id: 'b-1', user_id: 'u-s' },
      { id: 'cs-2', restaurant_id: 'b-2', user_id: 'u-t' },
    ]);
    await expect(service.sweepAllStale()).resolves.toBe(2);
    expect(audit.create).toHaveBeenCalledTimes(2);
    expect(audit.create.mock.calls[0]).toEqual([
      'b-1',
      null,
      'CLOCK_AUTO_CLOSE',
      'staff_shift',
      'cs-1',
      { memberUserId: 'u-s', hours: 16 },
    ]);
  });
});
