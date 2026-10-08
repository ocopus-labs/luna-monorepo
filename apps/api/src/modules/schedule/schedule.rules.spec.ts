jest.mock('@thallesp/nestjs-better-auth', () => {
  const noopDecorator = () => () => undefined;
  return {
    AllowAnonymous: noopDecorator,
    OptionalAuth: noopDecorator,
    Session: noopDecorator,
    Roles: noopDecorator,
    Hook: noopDecorator,
    BeforeHook: noopDecorator,
    AfterHook: noopDecorator,
    AuthGuard: class {},
    AuthService: class {},
    AuthModule: class {},
  };
});

jest.mock('better-auth/node', () => ({
  fromNodeHeaders: () => new Headers(),
  toNodeHandler: () => () => undefined,
}));

import { HttpException } from '@nestjs/common';
import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import {
  ScheduleService,
  parseDateKey,
  shiftLengthMinutes,
} from './schedule.service';
import { parseRange } from './schedule.controller';
import {
  BulkCreateShiftsDto,
  CreateShiftDto,
  LeaveRequestQueryDto,
} from './dto';
import type { PrismaService } from 'src/modules/prisma/prisma.service';
import type { AuditLogService } from 'src/lib/common/services/audit-log.service';

/**
 * The rota and leave fixes from the team brief (BE-TEAM-19..25, 27, 29):
 * tenant-checked members, structured conflicts under a per-member lock,
 * date keys, zero-length and over-long-break refusals, bulk per-row results,
 * edit and cancel, and leave that can't be self-approved or double-decided.
 */

/** The JSON body of a thrown HttpException, as the tests read it. */
interface ErrorBody {
  code?: string;
  details?: unknown;
}

const REST = 'rest-A';
const day = (key: string) => new Date(`${key}T00:00:00.000Z`);

interface Member {
  id: string;
  restaurantId: string;
  status: string;
  userId: string;
}

interface Shift {
  id: string;
  restaurantId: string;
  businessUserId: string;
  templateId: string | null;
  date: Date;
  startTime: string;
  endTime: string;
  breakMinutes: number;
  status: string;
  notes: string | null;
}

interface Leave {
  id: string;
  restaurantId: string;
  businessUserId: string;
  status: string;
  startDate: Date;
  endDate: Date;
}

const MEMBERS: Member[] = [
  { id: 'bu-1', restaurantId: REST, status: 'active', userId: 'u-1' },
  { id: 'bu-mgr', restaurantId: REST, status: 'active', userId: 'u-mgr' },
  { id: 'bu-susp', restaurantId: REST, status: 'suspended', userId: 'u-s' },
  // A member of another business.
  { id: 'bu-B', restaurantId: 'rest-B', status: 'active', userId: 'u-B' },
];

const memberView = (id: string) => ({
  id,
  role: 'staff',
  user: { id: `u-${id}`, name: 'Priya' },
});

const matches = (
  row: Record<string, unknown>,
  where: Record<string, unknown>,
) =>
  Object.entries(where).every(([k, v]) => {
    if (v && typeof v === 'object' && !(v instanceof Date)) {
      const cond = v as { not?: unknown };
      if ('not' in cond) return row[k] !== cond.not;
      return true;
    }
    return row[k] === v;
  });

function makeService(
  opts: { shifts?: Shift[]; leaves?: Leave[]; templates?: string[] } = {},
) {
  const shifts = [...(opts.shifts ?? [])];
  const leaves = [...(opts.leaves ?? [])];
  const calls: string[] = [];
  const prisma = {
    businessUser: {
      findFirst: jest.fn(({ where }: { where: Record<string, unknown> }) =>
        Promise.resolve(
          MEMBERS.find((m) => matches(m as never, where)) ?? null,
        ),
      ),
    },
    shiftTemplate: {
      findFirst: jest.fn(({ where }: { where: { id: string } }) =>
        Promise.resolve(
          (opts.templates ?? []).includes(where.id)
            ? {
                id: where.id,
                name: 'Morning',
                startTime: '09:00',
                endTime: '17:00',
                breakMinutes: 30,
                color: null,
                createdAt: new Date(0),
                updatedAt: new Date(0),
              }
            : null,
        ),
      ),
      create: jest.fn(({ data }: { data: Record<string, unknown> }) =>
        Promise.resolve({
          id: 't-new',
          color: null,
          createdAt: new Date(0),
          updatedAt: new Date(0),
          ...data,
        }),
      ),
      deleteMany: jest.fn(() => Promise.resolve({ count: 1 })),
    },
    shift: {
      findMany: jest.fn(({ where }: { where: Record<string, unknown> }) => {
        calls.push('findMany');
        return Promise.resolve(
          shifts.filter((s) => {
            if (where.NOT && s.id === (where.NOT as { id: string }).id) {
              return false;
            }
            const rest = { ...where };
            delete rest.date;
            delete rest.NOT;
            return matches(s as never, rest);
          }),
        );
      }),
      findFirst: jest.fn(({ where }: { where: Record<string, unknown> }) =>
        Promise.resolve(
          (() => {
            const s = shifts.find((x) => matches(x as never, where));
            return s
              ? {
                  ...s,
                  template: null,
                  businessUser: memberView(s.businessUserId),
                }
              : null;
          })(),
        ),
      ),
      create: jest.fn(({ data }: { data: Record<string, unknown> }) =>
        Promise.resolve({
          id: 's-new',
          status: 'scheduled',
          templateId: null,
          notes: null,
          ...data,
          template: null,
          businessUser: memberView(data.businessUserId as string),
        }),
      ),
      updateMany: jest.fn(
        ({
          where,
          data,
        }: {
          where: Record<string, unknown>;
          data: Record<string, unknown>;
        }) => {
          const hit = shifts.filter((s) => matches(s as never, where));
          hit.forEach((s) => Object.assign(s, data));
          return Promise.resolve({ count: hit.length });
        },
      ),
    },
    leaveRequest: {
      findFirst: jest.fn(({ where }: { where: Record<string, unknown> }) => {
        const l = leaves.find((x) => matches(x as never, where));
        if (!l) return Promise.resolve(null);
        const m = MEMBERS.find((x) => x.id === l.businessUserId);
        return Promise.resolve({
          ...l,
          type: 'Annual',
          reason: 'family',
          approvedBy: null,
          approvedAt: null,
          createdAt: new Date(0),
          businessUser: { ...memberView(l.businessUserId), userId: m?.userId },
        });
      }),
      updateMany: jest.fn(
        ({
          where,
          data,
        }: {
          where: Record<string, unknown>;
          data: Record<string, unknown>;
        }) => {
          const hit = leaves.filter((l) => matches(l as never, where));
          hit.forEach((l) => Object.assign(l, data));
          return Promise.resolve({ count: hit.length });
        },
      ),
      findMany: jest.fn((args: { where: unknown }) =>
        Promise.resolve(args ? [] : []),
      ),
    },
    $executeRaw: jest.fn(() => {
      calls.push('lock');
      return Promise.resolve(1);
    }),
  };
  // The transaction runs its callback against the same mock.
  const $transaction = jest.fn((cb: (tx: typeof prisma) => unknown) =>
    cb(prisma),
  );
  Object.assign(prisma, { $transaction });
  const audit = {
    create: jest.fn((...args: unknown[]) => Promise.resolve(args.length)),
  };
  const service = new ScheduleService(
    prisma as unknown as PrismaService,
    audit as unknown as AuditLogService,
  );
  jest.spyOn(service['logger'], 'warn').mockImplementation(() => undefined);
  return { service, prisma, audit, shifts, leaves, calls };
}

const shiftRow = (over: Partial<Shift> = {}): Shift => ({
  id: 's-1',
  restaurantId: REST,
  businessUserId: 'bu-1',
  templateId: null,
  date: day('2026-08-11'),
  startTime: '09:00',
  endTime: '17:00',
  breakMinutes: 0,
  status: 'scheduled',
  notes: null,
  ...over,
});

const dto = (over: Partial<CreateShiftDto> = {}): CreateShiftDto => ({
  businessUserId: 'bu-1',
  date: '2026-08-11',
  startTime: '09:00',
  endTime: '17:00',
  ...over,
});

async function codeOf(
  p: Promise<unknown>,
): Promise<{ status: number; body: ErrorBody }> {
  try {
    await p;
  } catch (e) {
    if (e instanceof HttpException) {
      return { status: e.getStatus(), body: e.getResponse() as ErrorBody };
    }
    throw e;
  }
  throw new Error('expected a rejection');
}

describe('BE-TEAM-19: the rostered member must belong to this business', () => {
  it('refuses a member of another business and writes no row', async () => {
    const { service, prisma } = makeService();
    const { status, body } = await codeOf(
      service.createShift(REST, dto({ businessUserId: 'bu-B' }), 'u-mgr'),
    );
    expect(status).toBe(400);
    expect(body.code).toBe('SHIFT_MEMBER_INVALID');
    expect(prisma.shift.create).not.toHaveBeenCalled();
    // The lookup is tenant-scoped, not by id alone.
    expect(prisma.businessUser.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: 'bu-B', restaurantId: REST, status: 'active' },
      }),
    );
  });

  it('refuses a suspended member', async () => {
    const { service, prisma } = makeService();
    const { body } = await codeOf(
      service.createShift(REST, dto({ businessUserId: 'bu-susp' }), 'u-mgr'),
    );
    expect(body.code).toBe('SHIFT_MEMBER_INVALID');
    expect(prisma.shift.create).not.toHaveBeenCalled();
  });

  it("won't read another business's member's shifts through the conflict check", async () => {
    const { service, prisma } = makeService();
    const { body } = await codeOf(
      service.detectConflicts(
        REST,
        'bu-B',
        day('2026-08-11'),
        '09:00',
        '17:00',
      ),
    );
    expect(body.code).toBe('SHIFT_MEMBER_INVALID');
    expect(prisma.shift.findMany).not.toHaveBeenCalled();
  });
});

describe('BE-TEAM-21: times and dates', () => {
  it('refuses start = end, for shifts and templates', async () => {
    const { service, prisma } = makeService();
    expect(
      (await codeOf(service.createShift(REST, dto({ endTime: '09:00' }), 'u')))
        .body.code,
    ).toBe('SHIFT_ZERO_LENGTH');
    expect(
      (
        await codeOf(
          service.createShiftTemplate(
            REST,
            { name: 'X', startTime: '10:00', endTime: '10:00' },
            'u',
          ),
        )
      ).body.code,
    ).toBe('SHIFT_ZERO_LENGTH');
    expect(prisma.shift.create).not.toHaveBeenCalled();
    expect(prisma.shiftTemplate.create).not.toHaveBeenCalled();
  });

  it('refuses a break as long as the shift (overnight aware)', async () => {
    const { service } = makeService();
    const { body } = await codeOf(
      service.createShift(
        REST,
        dto({ startTime: '23:30', endTime: '00:30', breakMinutes: 60 }),
        'u',
      ),
    );
    expect(body.code).toBe('SHIFT_BREAK_TOO_LONG');
    expect(shiftLengthMinutes('22:00', '02:00')).toBe(240);
  });

  it('stores the date key at UTC midnight, never a shifted instant', async () => {
    const { service, prisma } = makeService();
    const shift = await service.createShift(REST, dto(), 'u');
    const data = prisma.shift.create.mock.calls[0][0].data;
    expect(data.date).toEqual(day('2026-08-11'));
    expect(shift.date).toBe('2026-08-11');
  });

  it('takes an instant by its calendar prefix and refuses impossible dates', () => {
    expect(parseDateKey('2026-08-10T00:30:00+05:30')).toEqual(
      day('2026-08-10'),
    );
    expect(() => parseDateKey('2026-02-30')).toThrow();
    expect(() => parseDateKey('soon')).toThrow();
  });

  it('accepts only YYYY-MM-DD on the HTTP DTO', async () => {
    const bad = plainToInstance(
      CreateShiftDto,
      dto({ date: '2026-08-11T10:00:00Z' }),
    );
    expect((await validate(bad)).map((e) => e.property)).toContain('date');
    const big = plainToInstance(CreateShiftDto, dto({ breakMinutes: 121 }));
    expect((await validate(big)).map((e) => e.property)).toContain(
      'breakMinutes',
    );
  });
});

describe('BE-TEAM-20: conflicts', () => {
  it('returns a 409 with the clashing shifts, checked under the member lock', async () => {
    const { service, prisma, calls } = makeService({
      shifts: [shiftRow({ id: 's-9', startTime: '12:00', endTime: '20:00' })],
    });
    const { status, body } = await codeOf(
      service.createShift(REST, dto(), 'u'),
    );
    expect(status).toBe(409);
    expect(body).toMatchObject({
      code: 'SHIFT_CONFLICT',
      details: {
        conflicts: [
          {
            shiftId: 's-9',
            date: '2026-08-11',
            startTime: '12:00',
            endTime: '20:00',
          },
        ],
      },
    });
    expect(prisma.shift.create).not.toHaveBeenCalled();
    // Lock first, then read: the check and the write can't interleave.
    expect(calls.indexOf('lock')).toBeLessThan(calls.indexOf('findMany'));
  });

  it('ignores cancelled shifts when checking', async () => {
    const { service } = makeService({
      shifts: [shiftRow({ id: 's-9', status: 'cancelled' })],
    });
    await expect(service.createShift(REST, dto(), 'u')).resolves.toMatchObject({
      id: 's-new',
    });
  });
});

describe('BE-TEAM-22: bulk', () => {
  it('caps the request at 200 and refuses an empty one', async () => {
    const make = (n: number) =>
      plainToInstance(BulkCreateShiftsDto, {
        shifts: Array.from({ length: n }, () => dto()),
      });
    expect(await validate(make(200))).toHaveLength(0);
    expect((await validate(make(201))).map((e) => e.property)).toEqual([
      'shifts',
    ]);
    expect((await validate(make(0))).map((e) => e.property)).toEqual([
      'shifts',
    ]);
  });

  it('reports each failed row by index, with its code and clashes', async () => {
    const { service, audit } = makeService({
      shifts: [shiftRow({ id: 's-9', date: day('2026-08-12') })],
    });
    const result = await service.bulkCreateShifts(
      REST,
      [dto(), dto({ businessUserId: 'bu-B' }), dto({ date: '2026-08-12' })],
      'u-mgr',
    );
    expect(result.created).toHaveLength(1);
    expect(result.errors).toEqual([
      expect.objectContaining({ index: 1, code: 'SHIFT_MEMBER_INVALID' }),
      expect.objectContaining({
        index: 2,
        code: 'SHIFT_CONFLICT',
        conflicts: [expect.objectContaining({ shiftId: 's-9' })],
      }),
    ]);
    // One summary audit row, not one per shift.
    expect(audit.create).toHaveBeenCalledTimes(1);
    expect(audit.create.mock.calls[0][2]).toBe('BULK_CREATE_SHIFTS');
  });
});

describe('BE-TEAM-23: edit and cancel', () => {
  it('refuses to edit a cancelled shift', async () => {
    const { service } = makeService({
      shifts: [shiftRow({ status: 'cancelled' })],
    });
    const { status, body } = await codeOf(
      service.updateShift(REST, 's-1', { startTime: '10:00' }, 'u'),
    );
    expect(status).toBe(409);
    expect(body.code).toBe('SHIFT_NOT_EDITABLE');
  });

  it('edits without clashing with itself', async () => {
    const { service, prisma } = makeService({ shifts: [shiftRow()] });
    const saved = await service.updateShift(
      REST,
      's-1',
      { endTime: '18:00' },
      'u',
    );
    expect(saved.endTime).toBe('18:00');
    expect(prisma.shift.findMany.mock.calls[0][0].where.NOT).toEqual({
      id: 's-1',
    });
    expect(prisma.shift.updateMany.mock.calls[0][0].where).toEqual({
      id: 's-1',
      restaurantId: REST,
    });
  });

  it('cancels (keeps the row) and refuses a second cancel', async () => {
    const { service, shifts } = makeService({ shifts: [shiftRow()] });
    const cancelled = await service.cancelShift(REST, 's-1', 'u');
    expect(cancelled.status).toBe('cancelled');
    expect(shifts[0].status).toBe('cancelled');
    expect(
      (await codeOf(service.cancelShift(REST, 's-1', 'u'))).body.code,
    ).toBe('SHIFT_NOT_EDITABLE');
  });

  it("can't cancel another business's shift", async () => {
    const { service } = makeService({
      shifts: [shiftRow({ restaurantId: 'rest-B' })],
    });
    expect((await codeOf(service.cancelShift(REST, 's-1', 'u'))).status).toBe(
      404,
    );
  });

  it('unlinks shifts when a template is deleted, in one transaction', async () => {
    const { service, prisma, shifts } = makeService({
      shifts: [shiftRow({ templateId: 't-1' })],
      templates: ['t-1'],
    });
    const { unlinkedShifts } = await service.deleteShiftTemplate(
      REST,
      't-1',
      'u',
    );
    expect(unlinkedShifts).toBe(1);
    expect(shifts[0].templateId).toBeNull();
    expect(prisma.shiftTemplate.deleteMany).toHaveBeenCalledWith({
      where: { id: 't-1', restaurantId: REST },
    });
  });

  it('roster skips cancelled shifts and carries no emails', async () => {
    const { service, prisma } = makeService();
    await service.getRoster(REST, day('2026-08-10'), day('2026-08-16'));
    const args = prisma.shift.findMany.mock.calls[0][0];
    expect(args.where).toMatchObject({
      restaurantId: REST,
      status: { not: 'cancelled' },
    });
    expect(
      JSON.stringify((args as { include?: unknown }).include),
    ).not.toContain('email');
  });

  it("staff see notes on their own shifts only; managers see everyone's", async () => {
    const mk = (id: string, businessUserId: string): Shift => ({
      id,
      restaurantId: REST,
      businessUserId,
      templateId: null,
      date: day('2026-08-11'),
      startTime: '09:00',
      endTime: '17:00',
      breakMinutes: 0,
      status: 'scheduled',
      notes: `note for ${businessUserId}`,
    });
    const { service } = makeService({
      shifts: [mk('s-own', 'bu-1'), mk('s-other', 'bu-mgr')],
    });
    const notesOf = (
      roster: { shifts: { id: string; notes: string | null }[] }[],
    ) =>
      Object.fromEntries(
        roster.flatMap((e) => e.shifts.map((s) => [s.id, s.notes])),
      );

    const staffView = await service.getRoster(
      REST,
      day('2026-08-10'),
      day('2026-08-16'),
      {
        businessUserId: 'bu-1',
        seesAllNotes: false,
      },
    );
    expect(notesOf(staffView)).toEqual({
      's-own': 'note for bu-1',
      's-other': null,
    });

    const managerView = await service.getRoster(
      REST,
      day('2026-08-10'),
      day('2026-08-16'),
      {
        businessUserId: 'bu-mgr',
        seesAllNotes: true,
      },
    );
    expect(notesOf(managerView)['s-own']).toBe('note for bu-1');
  });
});

describe('BE-TEAM-24: ranges', () => {
  it('refuses a backwards or over-long range', () => {
    expect(() =>
      parseRange({ startDate: '2026-08-10', endDate: '2026-08-09' }),
    ).toThrow();
    expect(() =>
      parseRange({ startDate: '2026-08-01', endDate: '2026-09-12' }),
    ).toThrow();
    expect(
      parseRange({ startDate: '2026-08-01', endDate: '2026-09-11' }).end,
    ).toEqual(day('2026-09-11'));
  });
});

describe('BE-TEAM-25: leave', () => {
  const pending = (over: Partial<Leave> = {}): Leave => ({
    id: 'lr-1',
    restaurantId: REST,
    businessUserId: 'bu-mgr',
    status: 'pending',
    startDate: day('2026-08-10'),
    endDate: day('2026-08-12'),
    ...over,
  });

  it('refuses a manager approving or rejecting their own request', async () => {
    const { service, prisma } = makeService({ leaves: [pending()] });
    for (const call of [
      service.approveLeaveRequest('lr-1', REST, 'u-mgr'),
      service.rejectLeaveRequest('lr-1', REST, 'u-mgr'),
    ]) {
      const { status, body } = await codeOf(call);
      expect(status).toBe(403);
      expect(body.code).toBe('LEAVE_SELF_APPROVAL');
    }
    expect(prisma.leaveRequest.updateMany).not.toHaveBeenCalled();
  });

  it('approves once; a second decision is LEAVE_NOT_PENDING', async () => {
    const { service, prisma, audit } = makeService({
      leaves: [pending({ businessUserId: 'bu-1' })],
    });
    const approved = await service.approveLeaveRequest('lr-1', REST, 'u-mgr');
    expect(approved.status).toBe('approved');
    expect(prisma.leaveRequest.updateMany.mock.calls[0][0].where).toEqual({
      id: 'lr-1',
      restaurantId: REST,
      status: 'pending',
    });
    const { status, body } = await codeOf(
      service.rejectLeaveRequest('lr-1', REST, 'u-mgr'),
    );
    expect(status).toBe(409);
    expect(body.code).toBe('LEAVE_NOT_PENDING');
    // The reason text never reaches the audit row.
    expect(JSON.stringify(audit.create.mock.calls)).not.toContain('family');
  });

  it("is a 404 for another business's request", async () => {
    const { service } = makeService({
      leaves: [pending({ restaurantId: 'rest-B' })],
    });
    expect(
      (await codeOf(service.approveLeaveRequest('lr-1', REST, 'u-x'))).status,
    ).toBe(404);
  });

  it('filters by overlap, so leave running into the range is found', async () => {
    const { service, prisma } = makeService();
    await service.getLeaveRequests(REST, {
      startDate: day('2026-08-10'),
      endDate: day('2026-08-16'),
    });
    expect(prisma.leaveRequest.findMany.mock.calls[0][0].where).toEqual({
      restaurantId: REST,
      startDate: { lte: day('2026-08-16') },
      endDate: { gte: day('2026-08-10') },
    });
  });

  it('lets only the requester cancel, and only while pending', async () => {
    const { service } = makeService({
      leaves: [pending({ businessUserId: 'bu-1' })],
    });
    expect(
      (
        await codeOf(
          service.cancelLeaveRequest('lr-1', REST, 'bu-mgr', 'u-mgr'),
        )
      ).status,
    ).toBe(404);
    const cancelled = await service.cancelLeaveRequest(
      'lr-1',
      REST,
      'bu-1',
      'u-1',
    );
    expect(cancelled.status).toBe('cancelled');
    expect(
      (await codeOf(service.cancelLeaveRequest('lr-1', REST, 'bu-1', 'u-1')))
        .body.code,
    ).toBe('LEAVE_NOT_PENDING');
  });

  it('validates the status filter', async () => {
    const bad = plainToInstance(LeaveRequestQueryDto, { status: 'everything' });
    expect((await validate(bad)).map((e) => e.property)).toEqual(['status']);
  });
});

describe('BE-TEAM-27: audit', () => {
  it('audits a shift create without the notes body', async () => {
    const { service, audit } = makeService();
    await service.createShift(
      REST,
      dto({ notes: 'keys under the mat' }),
      'u-mgr',
    );
    expect(audit.create).toHaveBeenCalledWith(
      REST,
      'u-mgr',
      'CREATE_SHIFT',
      'schedule',
      's-new',
      expect.objectContaining({
        after: expect.objectContaining({ hasNotes: true }) as unknown,
      }) as unknown,
      undefined,
    );
    expect(JSON.stringify(audit.create.mock.calls)).not.toContain('mat');
  });
});
