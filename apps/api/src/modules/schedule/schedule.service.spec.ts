import { ScheduleService } from './schedule.service';
import type { PrismaService } from 'src/modules/prisma/prisma.service';
import type { AuditLogService } from 'src/lib/common/services/audit-log.service';

/**
 * Shift conflict detection, and the overnight shift it could not see.
 *
 * `timesOverlap` compared raw `h * 60 + m` values. For a shift that crosses
 * midnight the end lands numerically *before* the start (22:00 = 1320,
 * 02:00 = 120), so `startA < endB && startB < endA` was false against almost
 * anything — including an identical copy of the same shift. A closing shift
 * could be double-booked and nothing said a word.
 *
 * The second half was in the caller. `detectConflicts` only queried shifts
 * whose `date` equalled the target, so a 22:00-02:00 Monday shift and a
 * 00:00-06:00 Tuesday shift were never compared at all. Fixing the comparison
 * without widening the query would have produced a correct function that never
 * ran on the pairs that matter.
 */

const REST = 'rest-1';
const STAFF = 'bu-1';

/** `Shift.date` is a DATE column; Prisma returns it at UTC midnight. */
const day = (key: string) => new Date(`${key}T00:00:00.000Z`);

const MON = '2026-08-10';
const TUE = '2026-08-11';
const WED = '2026-08-12';

interface ShiftRow {
  id: string;
  date: Date;
  startTime: string;
  endTime: string;
}

function makeService(existing: ShiftRow[] = []) {
  const findMany = jest.fn().mockResolvedValue(existing);
  const prisma = {
    shift: { findMany },
    // The member check (BE-TEAM-19): STAFF is an active member of REST.
    businessUser: { findFirst: jest.fn().mockResolvedValue({ id: STAFF }) },
  } as unknown as PrismaService;
  const audit = { create: jest.fn() } as unknown as AuditLogService;
  const service = new ScheduleService(prisma, audit);
  // `logger` is an instance field, so it has to be silenced per instance.
  const warn = jest
    .spyOn(service['logger'], 'warn')
    .mockImplementation(() => undefined);
  return { service, findMany, warn };
}

const shift = (
  id: string,
  date: string,
  startTime: string,
  endTime: string,
): ShiftRow => ({ id, date: day(date), startTime, endTime });

/** Conflicting shift ids for a proposed shift on `date`. */
async function conflicts(
  existing: ShiftRow[],
  date: string,
  startTime: string,
  endTime: string,
): Promise<string[]> {
  const { service } = makeService(existing);
  const found = await service.detectConflicts(
    REST,
    STAFF,
    day(date),
    startTime,
    endTime,
  );
  return found.map((s) => s.shiftId);
}

describe('detectConflicts — same day', () => {
  it('catches a straightforward overlap', async () => {
    const existing = [shift('a', TUE, '09:00', '17:00')];
    expect(await conflicts(existing, TUE, '16:00', '20:00')).toEqual(['a']);
  });

  it('treats a shared endpoint as a handover, not a clash', async () => {
    // Half-open. One shift ending at 17:00 and the next starting at 17:00 is
    // how a two-shift day is supposed to look.
    const existing = [shift('a', TUE, '09:00', '17:00')];
    expect(await conflicts(existing, TUE, '17:00', '23:00')).toEqual([]);
  });

  it('reports a shift contained entirely within another', async () => {
    const existing = [shift('a', TUE, '09:00', '18:00')];
    expect(await conflicts(existing, TUE, '12:00', '13:00')).toEqual(['a']);
  });

  it('ignores a shift that does not touch it', async () => {
    const existing = [shift('a', TUE, '09:00', '12:00')];
    expect(await conflicts(existing, TUE, '13:00', '17:00')).toEqual([]);
  });
});

describe('detectConflicts — shifts that cross midnight', () => {
  it('catches an overnight shift overlapping itself', async () => {
    // The plainest case the old comparison got wrong: 1320 < 120 is false, so
    // an exact duplicate of a closing shift was reported as no conflict.
    const existing = [shift('a', TUE, '22:00', '02:00')];
    expect(await conflicts(existing, TUE, '22:00', '02:00')).toEqual(['a']);
  });

  it('catches a partial overlap with an overnight shift', async () => {
    const existing = [shift('a', TUE, '22:00', '02:00')];
    expect(await conflicts(existing, TUE, '23:00', '01:00')).toEqual(['a']);
  });

  it('catches the morning shift the overnight one runs into', async () => {
    // Stored under Tuesday, occupying Wednesday 00:00-02:00. The old query
    // never even loaded this pair — different `date` values.
    const existing = [shift('a', TUE, '22:00', '02:00')];
    expect(await conflicts(existing, WED, '00:00', '06:00')).toEqual(['a']);
  });

  it('catches an overnight shift running into an existing morning one', async () => {
    // The mirror image: the *proposed* shift is the one that crosses midnight.
    const existing = [shift('a', WED, '00:00', '06:00')];
    expect(await conflicts(existing, TUE, '22:00', '02:00')).toEqual(['a']);
  });

  it('leaves the previous evening alone when it ends before midnight', async () => {
    // Monday 18:00-23:00 does not reach Tuesday, so a Tuesday early shift is
    // free. Widening the query must not turn every neighbouring day into a
    // conflict.
    const existing = [shift('a', MON, '18:00', '23:00')];
    expect(await conflicts(existing, TUE, '00:00', '06:00')).toEqual([]);
  });

  it('does not confuse the same clock time on different days', async () => {
    // 09:00-17:00 on Monday and on Tuesday are two ordinary shifts.
    const existing = [shift('a', MON, '09:00', '17:00')];
    expect(await conflicts(existing, TUE, '09:00', '17:00')).toEqual([]);
  });

  it('ends an overnight shift exactly at the next shift’s start', async () => {
    // Tuesday 22:00-06:00 hands over to Wednesday 06:00-14:00.
    const existing = [shift('a', TUE, '22:00', '06:00')];
    expect(await conflicts(existing, WED, '06:00', '14:00')).toEqual([]);
  });
});

describe('detectConflicts — the query', () => {
  it('looks at the day either side, because a shift can span two', async () => {
    const { service, findMany } = makeService([]);
    await service.detectConflicts(REST, STAFF, day(TUE), '09:00', '17:00');

    const [{ where }] = (findMany.mock.calls as unknown[][])[0] as [
      { where: { date: { gte: Date; lte: Date } } },
    ];
    expect(where.date.gte).toEqual(day(MON));
    expect(where.date.lte).toEqual(day(WED));
  });

  it('stays scoped to the tenant and the person', async () => {
    const { service, findMany } = makeService([]);
    await service.detectConflicts(REST, STAFF, day(TUE), '09:00', '17:00');

    const [{ where }] = (findMany.mock.calls as unknown[][])[0] as [
      { where: Record<string, unknown> },
    ];
    expect(where.restaurantId).toBe(REST);
    expect(where.businessUserId).toBe(STAFF);
  });

  it('excludes the shift being edited', async () => {
    const { service, findMany } = makeService([]);
    await service.detectConflicts(
      REST,
      STAFF,
      day(TUE),
      '09:00',
      '17:00',
      'shift-9',
    );

    const [{ where }] = (findMany.mock.calls as unknown[][])[0] as [
      { where: { NOT?: { id: string } } },
    ];
    expect(where.NOT).toEqual({ id: 'shift-9' });
  });

  it('anchors on the calendar day even when given an instant', async () => {
    const { service, findMany } = makeService([]);
    await service.detectConflicts(
      REST,
      STAFF,
      new Date('2026-08-11T13:45:00.000Z'),
      '09:00',
      '17:00',
    );

    const [{ where }] = (findMany.mock.calls as unknown[][])[0] as [
      { where: { date: { gte: Date; lte: Date } } },
    ];
    expect(where.date.gte).toEqual(day(MON));
  });
});

describe('detectConflicts — times it cannot read', () => {
  it('skips a row whose times will not parse', async () => {
    // The DTO validates HH:mm, so such a row came from a seed, a migration or
    // direct SQL. Previously `toMinutes` produced NaN, every comparison with it
    // was false, and the row silently reported no conflict. It still does not
    // block the shift — treating it as a clash would freeze that person's
    // roster forever — but it is logged now instead of vanishing.
    const { service, warn } = makeService([shift('a', TUE, '9am', '5pm')]);
    const found = await service.detectConflicts(
      REST,
      STAFF,
      day(TUE),
      '09:00',
      '17:00',
    );

    expect(found).toEqual([]);
    // Named, with the values that caused it, so the row can actually be found.
    expect(warn).toHaveBeenCalledWith(
      expect.stringContaining('Shift a has no usable window ("9am"-"5pm"'),
    );
  });

  it('treats a zero-length shift as occupying nothing', async () => {
    // `09:00`-`09:00` is a typo, not a 24-hour shift. Reading it as a full day
    // would make it collide with everything else on the roster.
    const existing = [shift('a', TUE, '09:00', '09:00')];
    expect(await conflicts(existing, TUE, '08:00', '18:00')).toEqual([]);
  });
});

describe('createLeaveRequest — tenant scope', () => {
  function leaveService(member: { id: string } | null) {
    const findFirst = jest.fn().mockResolvedValue(member);
    const create = jest.fn().mockResolvedValue({
      id: 'leave-1',
      businessUserId: STAFF,
      type: 'Annual',
      startDate: day(MON),
      endDate: day(TUE),
      reason: null,
      status: 'pending',
      approvedBy: null,
      approvedAt: null,
      createdAt: new Date(),
      businessUser: {
        id: STAFF,
        role: 'staff',
        user: { id: 'u-1', name: 'P' },
      },
    });
    const prisma = {
      businessUser: { findFirst },
      leaveRequest: { create },
    } as unknown as PrismaService;
    const audit = { create: jest.fn() } as unknown as AuditLogService;
    return { service: new ScheduleService(prisma, audit), findFirst, create };
  }

  const dto = { type: 'Annual', startDate: MON, endDate: TUE };

  it('files leave for an active member of this business', async () => {
    const { service, findFirst, create } = leaveService({ id: STAFF });
    const leave = await service.createLeaveRequest(REST, STAFF, dto, 'u-1');
    expect(leave.startDate).toBe(MON);
    expect(findFirst).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: STAFF, restaurantId: REST, status: 'active' },
      }),
    );
    expect(create).toHaveBeenCalled();
  });

  it('refuses a member of another business, and writes nothing', async () => {
    const { service, create } = leaveService(null);
    await expect(
      service.createLeaveRequest(REST, 'bu-of-business-b', dto, 'u-1'),
    ).rejects.toMatchObject({
      response: { code: 'SHIFT_MEMBER_INVALID' },
    });
    expect(create).not.toHaveBeenCalled();
  });
});
