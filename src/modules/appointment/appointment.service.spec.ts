import {
  BadRequestException,
  ConflictException,
  NotFoundException,
} from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { AppointmentService } from './appointment.service';

const IST = 'Asia/Kolkata';
const REST = 'r-1';
const ACTOR = 'u-1';

const makePrismaMock = () => {
  const tx = {
    appointment: { create: jest.fn(), update: jest.fn() },
  };
  return {
    tx,
    restaurant: { findUnique: jest.fn() },
    appointment: {
      findFirst: jest.fn(),
      findMany: jest.fn(),
      create: jest.fn(),
      update: jest.fn(),
    },
    businessUser: { findFirst: jest.fn() },
    customer: { findFirst: jest.fn() },
    shift: { findMany: jest.fn() },
    leaveRequest: { findMany: jest.fn() },
    $transaction: jest.fn((cb: (t: typeof tx) => unknown) =>
      Promise.resolve(cb(tx)),
    ),
  };
};

/**
 * `mock.calls` is `any[][]`, so indexing it is an unsafe member access. The
 * caller names the argument tuple it expects instead.
 */
function firstCall<T extends unknown[]>(fn: jest.Mock): T {
  return (fn.mock.calls as unknown[][])[0] as T;
}

const makeMenuMock = () => ({ getItemById: jest.fn() });
const makeAuditMock = () => ({ create: jest.fn() });

function service(overrides: Record<string, unknown> = {}) {
  return {
    id: 'svc-1',
    name: "Women's Haircut",
    price: 800,
    durationMinutes: 60,
    bufferBeforeMinutes: 0,
    bufferAfterMinutes: 0,
    eligibleStaffIds: [],
    ...overrides,
  };
}

/**
 * The shape Prisma actually raises for an exclusion violation, captured from
 * the live database. It is a `PrismaClientUnknownRequestError` -- NOT the
 * `PrismaClientKnownRequestError` the rest of this codebase's error handling
 * expects -- with `code` and `meta` both undefined, and the SQLSTATE and
 * constraint name only inside the message.
 */
function overlapError() {
  return new Prisma.PrismaClientUnknownRequestError(
    `
Invalid \`prisma.appointment.create()\` invocation:


Error occurred during query execution:
ConnectorError(ConnectorError { user_facing_error: None, kind: QueryError(PostgresError { code: "23P01", message: "conflicting key value violates exclusion constraint \\"appointments_staff_overlap_excl\\"", severity: "ERROR", detail: Some("Key (restaurant_id, staff_id, tstzrange(block_start_at, block_end_at))=(...) conflicts with existing key (...)."), column: None, hint: None }), transient: false })`,
    { clientVersion: 'test' },
  );
}

describe('AppointmentService', () => {
  let svc: AppointmentService;
  let prisma: ReturnType<typeof makePrismaMock>;
  let menu: ReturnType<typeof makeMenuMock>;
  let audit: ReturnType<typeof makeAuditMock>;

  beforeEach(() => {
    prisma = makePrismaMock();
    menu = makeMenuMock();
    audit = makeAuditMock();

    prisma.restaurant.findUnique.mockResolvedValue({
      timezone: IST,
      settings: {
        businessHours: { Sunday: { open: '09:00', close: '18:00' } },
      },
    });
    menu.getItemById.mockResolvedValue(service());
    prisma.businessUser.findFirst.mockResolvedValue({ id: 'bu-1' });
    prisma.customer.findFirst.mockResolvedValue({ id: 'cust-1' });
    prisma.tx.appointment.create.mockImplementation(
      ({ data }: { data: Record<string, unknown> }) => ({
        id: 'apt-1',
        appointmentNumber: 'APT-TEST',
        ...data,
      }),
    );

    svc = new AppointmentService(
      prisma as never,
      menu as never,
      audit as never,
    );
  });

  const createDto = (over: Record<string, unknown> = {}) => ({
    date: '2026-07-19',
    startTime: '10:00',
    services: [{ menuItemId: 'svc-1' }],
    staffId: 'bu-1',
    ...over,
  });

  describe('tenant isolation', () => {
    it('scopes a lookup by restaurant, never by id alone', async () => {
      prisma.appointment.findFirst.mockResolvedValue(null);
      await expect(svc.get(REST, 'apt-9')).rejects.toBeInstanceOf(
        NotFoundException,
      );
      expect(prisma.appointment.findFirst).toHaveBeenCalledWith({
        where: { id: 'apt-9', restaurantId: REST },
        include: { customer: { select: { id: true, name: true } } },
      });
    });

    it('scopes the calendar query by restaurant', async () => {
      prisma.appointment.findMany.mockResolvedValue([]);
      await svc.list(REST, { from: '2026-07-19', to: '2026-07-19' });
      const [{ where }] = firstCall<[{ where: Record<string, unknown> }]>(
        prisma.appointment.findMany,
      );
      expect(where.restaurantId).toBe(REST);
    });

    it('rejects a staff member belonging to another business', async () => {
      // The FK cannot catch this: appointments.staff_id references
      // business_users(id) with no tenant component, and the live database
      // accepts tenant A's appointment assigned to tenant B's staff.
      prisma.businessUser.findFirst.mockResolvedValue(null);
      await expect(svc.create(REST, ACTOR, createDto())).rejects.toThrow(
        /Staff member not found in this business/,
      );
      expect(prisma.tx.appointment.create).not.toHaveBeenCalled();
    });

    it('checks the staff member against this restaurant specifically', async () => {
      await svc.create(REST, ACTOR, createDto());
      expect(prisma.businessUser.findFirst).toHaveBeenCalledWith({
        where: { id: 'bu-1', restaurantId: REST },
        select: { id: true },
      });
    });

    it('rejects a customer belonging to another business', async () => {
      prisma.customer.findFirst.mockResolvedValue(null);
      await expect(
        svc.create(REST, ACTOR, createDto({ customerId: 'cust-9' })),
      ).rejects.toThrow(/Customer not found in this business/);
      expect(prisma.tx.appointment.create).not.toHaveBeenCalled();
    });
  });

  describe('the customer on a read', () => {
    // A calendar showing "A-4821" instead of a name is not a calendar, so both
    // read paths join the customer. The selection is deliberately two columns.
    it('joins the customer on the calendar query', async () => {
      prisma.appointment.findMany.mockResolvedValue([]);
      await svc.list(REST, { from: '2026-07-19', to: '2026-07-19' });
      const [{ include }] = firstCall<[{ include: unknown }]>(
        prisma.appointment.findMany,
      );
      expect(include).toEqual({
        customer: { select: { id: true, name: true } },
      });
    });

    it('selects only the plaintext name, never the encrypted columns', async () => {
      prisma.appointment.findMany.mockResolvedValue([]);
      await svc.list(REST, { from: '2026-07-19', to: '2026-07-19' });
      const [{ include }] = firstCall<
        [{ include: { customer: { select: Record<string, boolean> } } }]
      >(prisma.appointment.findMany);

      // `phone`, `email`, `taxId` and `address` are AES-256-GCM ciphertext with
      // a blind index. Selecting one here would hand the calendar an unreadable
      // blob and, worse, invite someone to "fix" it by wiring a decrypt into a
      // list endpoint. `name` is the only plaintext column on Customer.
      expect(Object.keys(include.customer.select).sort()).toEqual([
        'id',
        'name',
      ]);
    });
  });

  describe('the booking window is derived server-side', () => {
    it('composes instants from the outlet timezone, not the client', async () => {
      await svc.create(REST, ACTOR, createDto());
      const [{ data }] = firstCall<[{ data: Record<string, Date> }]>(
        prisma.tx.appointment.create,
      );
      // 10:00-11:00 IST.
      expect(data.startAt.toISOString()).toBe('2026-07-19T04:30:00.000Z');
      expect(data.endAt.toISOString()).toBe('2026-07-19T05:30:00.000Z');
    });

    it('reads the timezone from the promoted column', async () => {
      await svc.create(REST, ACTOR, createDto());
      const [{ select }] = firstCall<[{ select: Record<string, boolean> }]>(
        prisma.restaurant.findUnique,
      );
      // Never settings.timezone -- the two can drift and the column wins.
      expect(select.timezone).toBe(true);
    });

    it('brackets the block with the service’s buffers', async () => {
      menu.getItemById.mockResolvedValue(
        service({ bufferBeforeMinutes: 15, bufferAfterMinutes: 10 }),
      );
      await svc.create(REST, ACTOR, createDto());
      const [{ data }] = firstCall<[{ data: Record<string, Date> }]>(
        prisma.tx.appointment.create,
      );
      expect(data.blockStartAt.toISOString()).toBe('2026-07-19T04:15:00.000Z');
      expect(data.blockEndAt.toISOString()).toBe('2026-07-19T05:40:00.000Z');
    });

    it('sums durations across several services', async () => {
      menu.getItemById
        .mockResolvedValueOnce(service({ durationMinutes: 30 }))
        .mockResolvedValueOnce(service({ id: 'svc-2', durationMinutes: 45 }));
      await svc.create(
        REST,
        ACTOR,
        createDto({
          services: [{ menuItemId: 'svc-1' }, { menuItemId: 'svc-2' }],
        }),
      );
      const [{ data }] = firstCall<[{ data: Record<string, Date> }]>(
        prisma.tx.appointment.create,
      );
      expect(data.endAt.getTime() - data.startAt.getTime()).toBe(75 * 60_000);
    });

    it('refuses a service with no duration, naming it', async () => {
      // The catalog makes durationMinutes optional, so this is reachable from
      // a real row and the message has to say what to fix.
      menu.getItemById.mockResolvedValue(
        service({ durationMinutes: undefined }),
      );
      await expect(svc.create(REST, ACTOR, createDto())).rejects.toThrow(
        /Women's Haircut.*no duration/,
      );
    });

    it('refuses a booking that would cross the outlet’s midnight', async () => {
      menu.getItemById.mockResolvedValue(service({ durationMinutes: 180 }));
      await expect(
        svc.create(REST, ACTOR, createDto({ startTime: '23:00' })),
      ).rejects.toThrow(/cannot cross midnight/);
    });
  });

  describe('the services snapshot', () => {
    it('records catalog data and nothing about the customer', async () => {
      // A phone number here would be an unencrypted copy of PII that no
      // erasure path knows about -- the Order.customerInfo mistake.
      await svc.create(
        REST,
        ACTOR,
        createDto({ customerId: 'cust-1', notes: 'prefers a quiet chair' }),
      );
      const [{ data }] = firstCall<[{ data: Record<string, unknown> }]>(
        prisma.tx.appointment.create,
      );
      const snapshot = data.services as Record<string, unknown>[];
      expect(Object.keys(snapshot[0]).sort()).toEqual([
        'durationMinutes',
        'menuItemId',
        'name',
        'price',
      ]);
    });
  });

  describe('concurrent double-booking', () => {
    it('maps the exclusion violation to a conflict, not a 500', async () => {
      // SQLSTATE 23P01. Not P2002 -- the unique-constraint idiom used
      // everywhere else in this codebase would not catch it.
      prisma.tx.appointment.create.mockRejectedValue(overlapError());
      await expect(svc.create(REST, ACTOR, createDto())).rejects.toBeInstanceOf(
        ConflictException,
      );
    });

    it('tells the user what to do about it', async () => {
      prisma.tx.appointment.create.mockRejectedValue(overlapError());
      await expect(svc.create(REST, ACTOR, createDto())).rejects.toThrow(
        /Pick another slot/,
      );
    });

    it('recognises the violation from the constraint name alone', async () => {
      // A plain Error carrying only the constraint name, in case a future
      // driver version stops wrapping it in a ConnectorError string.
      prisma.tx.appointment.create.mockRejectedValue(
        new Error(
          'insert violates exclusion constraint "appointments_staff_overlap_excl"',
        ),
      );
      await expect(svc.create(REST, ACTOR, createDto())).rejects.toBeInstanceOf(
        ConflictException,
      );
    });

    it('lets an unrelated database error through untouched', async () => {
      prisma.tx.appointment.create.mockRejectedValue(
        new Error('connection lost'),
      );
      await expect(svc.create(REST, ACTOR, createDto())).rejects.toThrow(
        /connection lost/,
      );
    });
  });

  describe('audit trail', () => {
    it('writes the audit row inside the same transaction as the booking', async () => {
      await svc.create(REST, ACTOR, createDto());
      expect(prisma.$transaction).toHaveBeenCalledTimes(1);
      expect(audit.create).toHaveBeenCalledTimes(1);
      const [restaurantId, userId, action, resource] = firstCall<
        [string, string, string, string]
      >(audit.create);
      expect([restaurantId, userId, action, resource]).toEqual([
        REST,
        ACTOR,
        'appointment.create',
        'appointment',
      ]);
    });

    it('logs ids and timestamps, never customer data', async () => {
      await svc.create(
        REST,
        ACTOR,
        createDto({ notes: 'allergic to ammonia' }),
      );
      const [, , , , , details] = firstCall<
        [unknown, unknown, unknown, unknown, unknown, Record<string, unknown>]
      >(audit.create);
      expect(Object.keys(details).sort()).toEqual([
        'appointmentNumber',
        'endAt',
        'staffId',
        'startAt',
      ]);
    });
  });

  describe('status transitions', () => {
    const existing = (status: string) => ({
      id: 'apt-1',
      restaurantId: REST,
      status,
      startAt: new Date('2026-07-19T04:30:00Z'),
      services: [{ menuItemId: 'svc-1', durationMinutes: 60 }],
      staffId: 'bu-1',
    });

    beforeEach(() => {
      prisma.tx.appointment.update.mockImplementation(
        ({ data }: { data: Record<string, unknown> }) => ({
          id: 'apt-1',
          ...data,
        }),
      );
    });

    it.each([
      ['scheduled', 'confirmed'],
      ['confirmed', 'checked_in'],
      ['checked_in', 'in_progress'],
      ['in_progress', 'completed'],
      ['scheduled', 'cancelled'],
      ['confirmed', 'no_show'],
    ])('allows %s -> %s', async (from, to) => {
      prisma.appointment.findFirst.mockResolvedValue(existing(from));
      await expect(
        svc.updateStatus(REST, ACTOR, 'apt-1', to),
      ).resolves.toBeDefined();
    });

    it.each([
      ['completed', 'cancelled'],
      ['cancelled', 'completed'],
      ['no_show', 'confirmed'],
      ['scheduled', 'completed'],
      ['in_progress', 'no_show'],
    ])('refuses %s -> %s', async (from, to) => {
      // A cancelled appointment marked completed would re-arm the exclusion
      // constraint against whatever was booked in its place.
      prisma.appointment.findFirst.mockResolvedValue(existing(from));
      await expect(
        svc.updateStatus(REST, ACTOR, 'apt-1', to),
      ).rejects.toBeInstanceOf(BadRequestException);
    });

    it('stamps the moment the status changed', async () => {
      prisma.appointment.findFirst.mockResolvedValue(existing('checked_in'));
      await svc.updateStatus(REST, ACTOR, 'apt-1', 'completed');
      const [{ data }] = firstCall<[{ data: Record<string, unknown> }]>(
        prisma.tx.appointment.update,
      );
      expect(data.completedAt).toBeInstanceOf(Date);
    });

    it('keeps the cancellation reason', async () => {
      prisma.appointment.findFirst.mockResolvedValue(existing('scheduled'));
      await svc.updateStatus(
        REST,
        ACTOR,
        'apt-1',
        'cancelled',
        'customer rang',
      );
      const [{ data }] = firstCall<[{ data: Record<string, unknown> }]>(
        prisma.tx.appointment.update,
      );
      expect(data.cancellationReason).toBe('customer rang');
    });
  });

  describe('reschedule', () => {
    const booked = {
      id: 'apt-1',
      restaurantId: REST,
      status: 'scheduled',
      staffId: 'bu-1',
      startAt: new Date('2026-07-19T04:30:00Z'),
      services: [
        {
          menuItemId: 'svc-1',
          durationMinutes: 60,
          bufferBeforeMinutes: 0,
          bufferAfterMinutes: 0,
        },
      ],
    };

    beforeEach(() => {
      prisma.appointment.findFirst.mockResolvedValue(booked);
      prisma.tx.appointment.update.mockImplementation(
        ({ data }: { data: Record<string, unknown> }) => ({
          id: 'apt-1',
          startAt: data.startAt,
          ...data,
        }),
      );
    });

    it('re-derives the window from the stored durations', async () => {
      // Not from the catalog: the durations that produced this booking are
      // what it is, even if the service has since been edited.
      menu.getItemById.mockRejectedValue(new Error('should not be called'));
      await svc.reschedule(REST, ACTOR, 'apt-1', {
        date: '2026-07-19',
        startTime: '14:00',
      });
      const [{ data }] = firstCall<[{ data: Record<string, Date> }]>(
        prisma.tx.appointment.update,
      );
      expect(data.startAt.toISOString()).toBe('2026-07-19T08:30:00.000Z');
      expect(data.endAt.toISOString()).toBe('2026-07-19T09:30:00.000Z');
    });

    it('validates a new staff member against the tenant', async () => {
      prisma.businessUser.findFirst.mockResolvedValue(null);
      await expect(
        svc.reschedule(REST, ACTOR, 'apt-1', {
          date: '2026-07-19',
          startTime: '14:00',
          staffId: 'bu-other',
        }),
      ).rejects.toThrow(/Staff member not found/);
    });

    it.each(['cancelled', 'no_show'])(
      'refuses to move a %s booking',
      async (status) => {
        prisma.appointment.findFirst.mockResolvedValue({ ...booked, status });
        await expect(
          svc.reschedule(REST, ACTOR, 'apt-1', {
            date: '2026-07-19',
            startTime: '14:00',
          }),
        ).rejects.toThrow(/cannot be rescheduled/);
      },
    );

    it('maps a clash on the new time to a conflict', async () => {
      prisma.tx.appointment.update.mockRejectedValue(overlapError());
      await expect(
        svc.reschedule(REST, ACTOR, 'apt-1', {
          date: '2026-07-19',
          startTime: '14:00',
        }),
      ).rejects.toBeInstanceOf(ConflictException);
    });
  });

  describe('availability', () => {
    /**
     * `availability` filters out slots that have already begun, so a fixed past
     * date would return nothing and the tests would rot into vacuous passes.
     * A Sunday at least a week out keeps both the weekday key and the future.
     */
    const DAY = (() => {
      const d = new Date();
      d.setUTCDate(d.getUTCDate() + 7);
      while (d.getUTCDay() !== 0) d.setUTCDate(d.getUTCDate() + 1);
      return d.toISOString().slice(0, 10);
    })();

    const localTime = (d: Date) =>
      new Intl.DateTimeFormat('en-GB', {
        timeZone: IST,
        hour: '2-digit',
        minute: '2-digit',
        hour12: false,
      }).format(d);

    /** An instant at `HH:mm` IST on the test day. */
    const onDay = (hhmm: string) => {
      const [h, m] = hhmm.split(':').map(Number);
      return new Date(
        Date.UTC(
          Number(DAY.slice(0, 4)),
          Number(DAY.slice(5, 7)) - 1,
          Number(DAY.slice(8, 10)),
          h - 5,
          m - 30,
        ),
      );
    };

    beforeEach(() => {
      prisma.shift.findMany.mockResolvedValue([
        { businessUserId: 'bu-1', startTime: '09:00', endTime: '18:00' },
      ]);
      prisma.leaveRequest.findMany.mockResolvedValue([]);
      prisma.appointment.findMany.mockResolvedValue([]);
    });

    it('returns slots inside the shift and the opening hours', async () => {
      const { slots, timeZone } = await svc.availability(REST, {
        date: DAY,
        serviceId: 'svc-1',
        granularityMinutes: 60,
      });
      expect(timeZone).toBe(IST);
      // Opens 09:00, closes 18:00, 60-minute service -> 09:00 first, 17:00 last.
      expect(localTime(slots[0].startAt)).toBe('09:00');
      expect(localTime(slots[slots.length - 1].startAt)).toBe('17:00');
      expect(slots.every((s) => s.staffId === 'bu-1')).toBe(true);
    });

    it('offers nothing when the staff member is on approved leave', async () => {
      prisma.leaveRequest.findMany.mockResolvedValue([
        { businessUserId: 'bu-1' },
      ]);
      const { slots } = await svc.availability(REST, {
        date: DAY,
        serviceId: 'svc-1',
      });
      expect(slots).toEqual([]);
    });

    it('offers nothing when nobody is rostered', async () => {
      prisma.shift.findMany.mockResolvedValue([]);
      const { slots } = await svc.availability(REST, {
        date: DAY,
        serviceId: 'svc-1',
      });
      expect(slots).toEqual([]);
    });

    it('drops a shift whose times will not parse', async () => {
      // schedule.service.ts yields NaN here and reports no conflict; this
      // drops the row instead of generating slots from garbage.
      prisma.shift.findMany.mockResolvedValue([
        { businessUserId: 'bu-1', startTime: 'morning', endTime: '18:00' },
      ]);
      const { slots } = await svc.availability(REST, {
        date: DAY,
        serviceId: 'svc-1',
      });
      expect(slots).toEqual([]);
    });

    it('restricts to staff the service lists as eligible', async () => {
      menu.getItemById.mockResolvedValue(
        service({ eligibleStaffIds: ['bu-7'] }),
      );
      await svc.availability(REST, { date: DAY, serviceId: 'svc-1' });
      const [{ where }] = firstCall<[{ where: Record<string, unknown> }]>(
        prisma.shift.findMany,
      );
      expect(where.businessUserId).toEqual({ in: ['bu-7'] });
    });

    it('returns nothing when the requested staff member is not eligible', async () => {
      menu.getItemById.mockResolvedValue(
        service({ eligibleStaffIds: ['bu-7'] }),
      );
      const { slots } = await svc.availability(REST, {
        date: DAY,
        serviceId: 'svc-1',
        staffId: 'bu-1',
      });
      expect(slots).toEqual([]);
    });

    it('turns an unschedulable service into a 400, not a 500', async () => {
      menu.getItemById.mockResolvedValue(
        service({ durationMinutes: undefined }),
      );
      await expect(
        svc.availability(REST, { date: DAY, serviceId: 'svc-1' }),
      ).rejects.toBeInstanceOf(BadRequestException);
    });

    it('counts an existing booking that only overlaps the window edge', async () => {
      prisma.appointment.findMany.mockResolvedValue([
        {
          staffId: 'bu-1',
          blockStartAt: onDay('09:00'),
          blockEndAt: onDay('10:00'),
        },
      ]);
      const { slots } = await svc.availability(REST, {
        date: DAY,
        serviceId: 'svc-1',
        granularityMinutes: 60,
      });
      // 09:00 IST is taken; 10:00 is the first free start.
      expect(localTime(slots[0].startAt)).toBe('10:00');
    });

    it('only counts bookings that still occupy the chair', async () => {
      await svc.availability(REST, { date: DAY, serviceId: 'svc-1' });
      const [{ where }] = firstCall<
        [{ where: Record<string, { in?: string[] }> }]
      >(prisma.appointment.findMany);
      expect(where.status.in).toEqual([
        'scheduled',
        'confirmed',
        'checked_in',
        'in_progress',
        'completed',
      ]);
    });
  });
});
