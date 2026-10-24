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
    business: { findUnique: jest.fn() },
    appointment: {
      findFirst: jest.fn(),
      findMany: jest.fn(),
      create: jest.fn(),
      update: jest.fn(),
    },
    businessUser: { findFirst: jest.fn() },
    customer: { findFirst: jest.fn() },
    resource: { findFirst: jest.fn(), findMany: jest.fn() },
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

const makeMenuMock = () => ({
  getItemById: jest.fn(),
  getMenu: jest.fn(),
  // CAT-4: checkout reads only the booked services; served from `getMenu`.
  getItemsByIds(this: { getMenu: (b: string) => unknown }, b: string): unknown {
    return this.getMenu(b);
  },
});
const makeOrderMock = () => ({ createOrder: jest.fn() });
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
ConnectorError(ConnectorError { user_facing_error: None, kind: QueryError(PostgresError { code: "23P01", message: "conflicting key value violates exclusion constraint \\"appointments_staff_overlap_excl\\"", severity: "ERROR", detail: Some("Key (business_id, staff_id, tstzrange(block_start_at, block_end_at))=(...) conflicts with existing key (...)."), column: None, hint: None }), transient: false })`,
    { clientVersion: 'test' },
  );
}

describe('AppointmentService', () => {
  let svc: AppointmentService;
  let prisma: ReturnType<typeof makePrismaMock>;
  let menu: ReturnType<typeof makeMenuMock>;
  let orders: ReturnType<typeof makeOrderMock>;
  let audit: ReturnType<typeof makeAuditMock>;

  beforeEach(() => {
    prisma = makePrismaMock();
    menu = makeMenuMock();
    orders = makeOrderMock();
    audit = makeAuditMock();

    prisma.business.findUnique.mockResolvedValue({
      timezone: IST,
      settings: {
        businessHours: { Sunday: { open: '09:00', close: '18:00' } },
      },
    });
    menu.getItemById.mockResolvedValue(service());
    prisma.businessUser.findFirst.mockResolvedValue({ id: 'bu-1' });
    prisma.customer.findFirst.mockResolvedValue({ id: 'cust-1' });
    prisma.resource.findFirst.mockResolvedValue({
      id: 'res-1',
      status: 'active',
    });
    prisma.resource.findMany.mockResolvedValue([{ id: 'res-1' }]);
    prisma.tx.appointment.create.mockImplementation(
      ({ data }: { data: Record<string, unknown> }) => ({
        id: 'apt-1',
        appointmentNumber: 'APT-TEST',
        ...data,
      }),
    );

    menu.getMenu.mockResolvedValue({ items: [service()] });
    orders.createOrder.mockResolvedValue({
      order: { id: 'ord-1', orderNumber: 'ORD-1' },
    });

    svc = new AppointmentService(
      prisma as never,
      menu as never,
      orders as never,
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
        where: { id: 'apt-9', businessId: REST },
        include: { customer: { select: { id: true, name: true } } },
      });
    });

    it('scopes the calendar query by restaurant', async () => {
      prisma.appointment.findMany.mockResolvedValue([]);
      await svc.list(REST, { from: '2026-07-19', to: '2026-07-19' });
      const [{ where }] = firstCall<[{ where: Record<string, unknown> }]>(
        prisma.appointment.findMany,
      );
      expect(where.businessId).toBe(REST);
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
        where: { id: 'bu-1', businessId: REST, status: { not: 'removed' } },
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
        prisma.business.findUnique,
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
      const [businessId, userId, action, resource] = firstCall<
        [string, string, string, string]
      >(audit.create);
      expect([businessId, userId, action, resource]).toEqual([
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
      businessId: REST,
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
      businessId: REST,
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

  /**
   * Money path. The rule these assert is a single sentence — an appointment
   * never computes a price — and most of them exist to keep the snapshot in
   * `appointment.services` from becoming an input to the bill.
   */
  describe('checkout', () => {
    interface CheckoutLine {
      menuItemId: string;
      name: string;
      quantity: number;
      basePrice: number;
    }

    /** The argument tuple `createOrder` is called with. */
    type OrderCall = [
      string,
      string,
      string,
      { orderType: string; customerId?: string; items: CheckoutLine[] },
      unknown,
      {
        orderSource?: string;
        orderChannel?: string;
        appointmentId?: string;
        performedBy?: (string | null)[];
        allowUnavailableItems?: boolean;
      },
    ];

    const booked = (over: Record<string, unknown> = {}) => ({
      id: 'apt-1',
      businessId: REST,
      customerId: 'cust-1',
      staffId: 'bu-1',
      status: 'completed',
      orderId: null,
      // What the customer was quoted when the booking was taken.
      services: [
        {
          menuItemId: 'svc-1',
          name: "Women's Haircut",
          price: 800,
          durationMinutes: 60,
        },
      ],
      ...over,
    });

    const run = () => svc.checkout(REST, ACTOR, 'Priya', 'apt-1');
    const orderCall = () => firstCall<OrderCall>(orders.createOrder);

    describe('what may be checked out', () => {
      it.each([
        'scheduled',
        'confirmed',
        'checked_in',
        'in_progress',
        'cancelled',
        'no_show',
      ])('refuses a %s appointment', async (status) => {
        prisma.appointment.findFirst.mockResolvedValue(booked({ status }));
        await expect(run()).rejects.toBeInstanceOf(BadRequestException);
        expect(orders.createOrder).not.toHaveBeenCalled();
      });

      it('refuses one that already has an order', async () => {
        prisma.appointment.findFirst.mockResolvedValue(
          booked({ orderId: 'ord-existing' }),
        );
        await expect(run()).rejects.toBeInstanceOf(ConflictException);
        expect(orders.createOrder).not.toHaveBeenCalled();
      });

      it('scopes the lookup by restaurant', async () => {
        prisma.appointment.findFirst.mockResolvedValue(null);
        await expect(run()).rejects.toBeInstanceOf(NotFoundException);
        const [{ where }] = firstCall<[{ where: Record<string, string> }]>(
          prisma.appointment.findFirst,
        );
        expect(where).toEqual({ id: 'apt-1', businessId: REST });
      });
    });

    describe('pricing', () => {
      beforeEach(() => {
        prisma.appointment.findFirst.mockResolvedValue(booked());
      });

      it('charges the catalog price, not the one quoted at booking', async () => {
        // The salon put its haircut up by 150 while this booking sat in the
        // diary. The snapshot still says 800; the till must say 950.
        menu.getMenu.mockResolvedValue({ items: [service({ price: 950 })] });

        await run();

        const [, , , dto] = orderCall();
        expect(dto.items).toEqual([
          {
            menuItemId: 'svc-1',
            name: "Women's Haircut",
            quantity: 1,
            basePrice: 950,
          },
        ]);
      });

      it('reports the difference rather than swallowing it', async () => {
        menu.getMenu.mockResolvedValue({ items: [service({ price: 950 })] });

        const result = await run();

        expect(result.priceChanges).toEqual([
          {
            menuItemId: 'svc-1',
            name: "Women's Haircut",
            bookedPrice: 800,
            chargedPrice: 950,
          },
        ]);
      });

      it('reports nothing when the price has not moved', async () => {
        const result = await run();
        expect(result.priceChanges).toEqual([]);
      });

      it('takes the name from the catalog too', async () => {
        menu.getMenu.mockResolvedValue({
          items: [service({ name: 'Ladies Cut & Finish' })],
        });

        await run();

        const [, , , dto] = orderCall();
        expect(dto.items[0].name).toBe('Ladies Cut & Finish');
      });

      it('bills one line per booked block', async () => {
        // Two of the same service is two blocks of time, so two lines — never
        // one line of quantity two.
        prisma.appointment.findFirst.mockResolvedValue(
          booked({
            services: [
              { menuItemId: 'svc-1', name: 'Cut', price: 800 },
              { menuItemId: 'svc-1', name: 'Cut', price: 800 },
            ],
          }),
        );

        await run();

        const [, , , dto] = orderCall();
        expect(dto.items).toHaveLength(2);
        expect(dto.items.every((i) => i.quantity === 1)).toBe(true);
      });

      it('reads the catalog for this tenant only', async () => {
        await run();
        expect(menu.getMenu).toHaveBeenCalledWith(REST);
      });

      it('refuses when a booked service has left the catalog', async () => {
        // There is no price to re-read, and falling back to the snapshot is
        // the exact thing this method exists to prevent.
        menu.getMenu.mockResolvedValue({ items: [] });

        await expect(run()).rejects.toBeInstanceOf(BadRequestException);
        expect(orders.createOrder).not.toHaveBeenCalled();
      });

      it('names the missing service so the operator can act', async () => {
        menu.getMenu.mockResolvedValue({ items: [] });
        await expect(run()).rejects.toThrow(/Women's Haircut/);
      });

      it('refuses an appointment with no services recorded', async () => {
        prisma.appointment.findFirst.mockResolvedValue(
          booked({ services: [] }),
        );
        await expect(run()).rejects.toBeInstanceOf(BadRequestException);
      });
    });

    describe('what it hands the order', () => {
      beforeEach(() => {
        prisma.appointment.findFirst.mockResolvedValue(booked());
      });

      it('claims the appointment inside the order transaction', async () => {
        await run();
        const [, , , , , options] = orderCall();
        expect(options.appointmentId).toBe('apt-1');
      });

      it('marks the revenue as booked, not walk-in', async () => {
        await run();
        const [, , , , , options] = orderCall();
        expect(options.orderSource).toBe('appointment');
        expect(options.orderChannel).toBe('appointment');
      });

      it('ORD-1: files the checkout as a service order (no kitchen, direct flow)', async () => {
        await run();
        const [, , , dto] = orderCall();
        expect(dto.orderType).toBe('service');
      });

      it('bills work performed even if the service is now unavailable', async () => {
        await run();
        const [, , , , , options] = orderCall();
        expect(options.allowUnavailableItems).toBe(true);
      });

      describe('who performed each line, for commission', () => {
        it('attributes to the booking staff by default', async () => {
          await run();
          const [, , , , , options] = orderCall();
          expect(options.performedBy).toEqual(['bu-1']);
        });

        it("prefers a line's own staff member over the booking's", async () => {
          // A colour by one stylist and the cut by another is one booking with
          // two payouts. The commission has to follow the line.
          prisma.appointment.findFirst.mockResolvedValue(
            booked({
              staffId: 'bu-1',
              services: [
                {
                  menuItemId: 'svc-1',
                  name: 'Colour',
                  price: 800,
                  staffId: 'bu-2',
                },
                { menuItemId: 'svc-1', name: 'Cut', price: 800 },
              ],
            }),
          );

          await run();

          const [, , , , , options] = orderCall();
          expect(options.performedBy).toEqual(['bu-2', 'bu-1']);
        });

        it('stays aligned with items when a line is skipped', async () => {
          // `createOrder` reads `performedBy` by index. The two arrays are
          // built in one loop precisely so this cannot drift — assert it, since
          // a mismatch would pay the wrong person rather than fail loudly.
          prisma.appointment.findFirst.mockResolvedValue(
            booked({
              services: [
                {
                  menuItemId: 'svc-1',
                  name: 'Cut',
                  price: 800,
                  staffId: 'bu-2',
                },
              ],
            }),
          );

          await run();

          const [, , , dto, , options] = orderCall();
          expect(options.performedBy).toHaveLength(dto.items.length);
        });

        it('attributes nothing for an unassigned booking', async () => {
          prisma.appointment.findFirst.mockResolvedValue(
            booked({ staffId: null }),
          );
          await run();
          const [, , , , , options] = orderCall();
          expect(options.performedBy).toEqual([null]);
        });
      });

      it('carries the customer through, so loyalty and history attach', async () => {
        await run();
        const [businessId, actorId, actorName, dto] = orderCall();
        expect(businessId).toBe(REST);
        expect(actorId).toBe(ACTOR);
        expect(actorName).toBe('Priya');
        expect(dto.customerId).toBe('cust-1');
      });

      it('leaves customerId unset for a walk-in booking', async () => {
        prisma.appointment.findFirst.mockResolvedValue(
          booked({ customerId: null }),
        );
        await run();
        const [, , , dto] = orderCall();
        expect(dto.customerId).toBeUndefined();
      });

      it('computes no prices of its own', async () => {
        // No tax, no discount, no service charge, no total. The appointment
        // contributes which services and for whom; the order does the money.
        await run();
        const [, , , dto] = orderCall();
        expect(Object.keys(dto).sort()).toEqual([
          'customerId',
          'items',
          'orderType',
        ]);
      });
    });

    describe('after the order exists', () => {
      beforeEach(() => {
        prisma.appointment.findFirst.mockResolvedValue(booked());
      });

      it('returns the order and the now-linked appointment', async () => {
        const result = await run();
        expect(result.order).toEqual({ id: 'ord-1', orderNumber: 'ORD-1' });
        expect(result.appointment.orderId).toBe('ord-1');
      });

      it('audits the checkout against the appointment', async () => {
        await run();
        const [businessId, actorId, action, resource, resourceId, details] =
          firstCall<
            [string, string, string, string, string, { orderId?: string }]
          >(audit.create);
        expect([businessId, actorId, action, resource, resourceId]).toEqual([
          REST,
          ACTOR,
          'appointment.checkout',
          'appointment',
          'apt-1',
        ]);
        expect(details.orderId).toBe('ord-1');
      });

      it('records a price change in the audit trail', async () => {
        menu.getMenu.mockResolvedValue({ items: [service({ price: 950 })] });
        await run();
        const [, , , , , details] = firstCall<
          [string, string, string, string, string, { priceChanges?: unknown[] }]
        >(audit.create);
        expect(details.priceChanges).toHaveLength(1);
      });

      it('does not audit a price change that did not happen', async () => {
        await run();
        const [, , , , , details] = firstCall<
          [string, string, string, string, string, { priceChanges?: unknown[] }]
        >(audit.create);
        expect(details.priceChanges).toBeUndefined();
      });

      it('does not audit an order that failed to create', async () => {
        orders.createOrder.mockRejectedValue(
          new ConflictException('already checked out'),
        );
        await expect(run()).rejects.toBeInstanceOf(ConflictException);
        expect(audit.create).not.toHaveBeenCalled();
      });
    });
  });

  /**
   * The second exclusion constraint, and the half of double-booking the staff
   * one never saw: a stylist free at 10:00 in a salon whose only treatment room
   * is already occupied.
   */
  describe('resources', () => {
    const REQUIRES = () => service({ requiresResource: true });

    describe('tenant isolation', () => {
      it('rejects a resource belonging to another business', async () => {
        // `appointments.resource_id` references `resources(id)` with no tenant
        // component -- the same hole `staff_id` has. Without this check, one
        // salon's booking could hold another salon's room against its own
        // diary, because the constraint keys on (business_id, resource_id).
        prisma.resource.findFirst.mockResolvedValue(null);
        await expect(
          svc.create(REST, ACTOR, createDto({ resourceId: 'res-elsewhere' })),
        ).rejects.toThrow(/Resource not found in this business/);
        expect(prisma.tx.appointment.create).not.toHaveBeenCalled();
      });

      it('checks the resource against this restaurant specifically', async () => {
        await svc.create(REST, ACTOR, createDto({ resourceId: 'res-1' }));
        expect(prisma.resource.findFirst).toHaveBeenCalledWith({
          where: { id: 'res-1', businessId: REST },
          select: { id: true, status: true },
        });
      });

      it('refuses a retired resource', async () => {
        prisma.resource.findFirst.mockResolvedValue({
          id: 'res-1',
          status: 'inactive',
        });
        await expect(
          svc.create(REST, ACTOR, createDto({ resourceId: 'res-1' })),
        ).rejects.toThrow(/no longer in use/);
      });
    });

    describe('choosing one', () => {
      it('leaves it null when no service needs one', async () => {
        // Every booking in every business that has not configured any rooms.
        await svc.create(REST, ACTOR, createDto());
        const [{ data }] = firstCall<[{ data: Record<string, unknown> }]>(
          prisma.tx.appointment.create,
        );
        expect(data.resourceId).toBeNull();
        expect(prisma.resource.findMany).not.toHaveBeenCalled();
      });

      it('picks the first free one when the service needs one', async () => {
        menu.getItemById.mockResolvedValue(REQUIRES());
        prisma.resource.findMany.mockResolvedValue([
          { id: 'res-1' },
          { id: 'res-2' },
        ]);
        prisma.appointment.findMany.mockResolvedValue([]);

        await svc.create(REST, ACTOR, createDto());

        const [{ data }] = firstCall<[{ data: Record<string, unknown> }]>(
          prisma.tx.appointment.create,
        );
        expect(data.resourceId).toBe('res-1');
      });

      it('skips one that is already booked for that block', async () => {
        menu.getItemById.mockResolvedValue(REQUIRES());
        prisma.resource.findMany.mockResolvedValue([
          { id: 'res-1' },
          { id: 'res-2' },
        ]);
        prisma.appointment.findMany.mockResolvedValue([
          { resourceId: 'res-1' },
        ]);

        await svc.create(REST, ACTOR, createDto());

        const [{ data }] = firstCall<[{ data: Record<string, unknown> }]>(
          prisma.tx.appointment.create,
        );
        expect(data.resourceId).toBe('res-2');
      });

      it('refuses when every eligible room is taken', async () => {
        menu.getItemById.mockResolvedValue(REQUIRES());
        prisma.resource.findMany.mockResolvedValue([{ id: 'res-1' }]);
        prisma.appointment.findMany.mockResolvedValue([
          { resourceId: 'res-1' },
        ]);

        await expect(
          svc.create(REST, ACTOR, createDto()),
        ).rejects.toBeInstanceOf(ConflictException);
        expect(prisma.tx.appointment.create).not.toHaveBeenCalled();
      });

      it('says so when the salon has configured no rooms at all', async () => {
        // A different failure from "all busy", with a different fix -- so it
        // gets its own sentence rather than a confusing 409.
        menu.getItemById.mockResolvedValue(REQUIRES());
        prisma.resource.findMany.mockResolvedValue([]);

        await expect(svc.create(REST, ACTOR, createDto())).rejects.toThrow(
          /none is set up/,
        );
      });

      it('only considers active resources in this tenant', async () => {
        menu.getItemById.mockResolvedValue(REQUIRES());
        prisma.appointment.findMany.mockResolvedValue([]);

        await svc.create(REST, ACTOR, createDto());

        const [{ where }] = firstCall<[{ where: Record<string, unknown> }]>(
          prisma.resource.findMany,
        );
        expect(where.businessId).toBe(REST);
        expect(where.status).toBe('active');
      });

      it('narrows to the eligible list when the catalog sets one', async () => {
        menu.getItemById.mockResolvedValue(
          service({ requiresResource: true, eligibleResourceIds: ['res-2'] }),
        );
        prisma.appointment.findMany.mockResolvedValue([]);

        await svc.create(REST, ACTOR, createDto());

        const [{ where }] = firstCall<
          [{ where: { AND?: { id: { in: string[] } }[] } }]
        >(prisma.resource.findMany);
        expect(where.AND).toEqual([{ id: { in: ['res-2'] } }]);
      });

      it('checks occupancy half-open, like the constraint', async () => {
        // A booking that ends exactly when this one starts does not collide.
        menu.getItemById.mockResolvedValue(REQUIRES());
        prisma.appointment.findMany.mockResolvedValue([]);

        await svc.create(REST, ACTOR, createDto());

        const [{ where }] = firstCall<
          [{ where: { blockStartAt: object; blockEndAt: object } }]
        >(prisma.appointment.findMany);
        expect(Object.keys(where.blockStartAt)).toEqual(['lt']);
        expect(Object.keys(where.blockEndAt)).toEqual(['gt']);
      });

      it('honours a resource the client named instead of picking one', async () => {
        menu.getItemById.mockResolvedValue(REQUIRES());

        await svc.create(REST, ACTOR, createDto({ resourceId: 'res-7' }));

        const [{ data }] = firstCall<[{ data: Record<string, unknown> }]>(
          prisma.tx.appointment.create,
        );
        expect(data.resourceId).toBe('res-7');
        expect(prisma.resource.findMany).not.toHaveBeenCalled();
      });
    });

    describe('the conflict message', () => {
      const resourceViolation = () =>
        new Prisma.PrismaClientUnknownRequestError(
          `ConnectorError(PostgresError { code: "23P01", message: "conflicting key value violates exclusion constraint \\"appointments_resource_overlap_excl\\"" })`,
          { clientVersion: 'test' },
        );

      it('names the room, not the stylist, when the room collided', async () => {
        // "That slot has since been booked for this staff member" would send a
        // receptionist looking for a diary clash that does not exist.
        prisma.$transaction.mockRejectedValue(resourceViolation());
        await expect(svc.create(REST, ACTOR, createDto())).rejects.toThrow(
          /resource is already booked/,
        );
      });

      it('still names the stylist when the staff constraint collided', async () => {
        prisma.$transaction.mockRejectedValue(overlapError());
        await expect(svc.create(REST, ACTOR, createDto())).rejects.toThrow(
          /this staff member/,
        );
      });

      it('recognises the resource constraint as an overlap at all', async () => {
        prisma.$transaction.mockRejectedValue(resourceViolation());
        await expect(
          svc.create(REST, ACTOR, createDto()),
        ).rejects.toBeInstanceOf(ConflictException);
      });
    });

    describe('reschedule', () => {
      const inRoom = (over: Record<string, unknown> = {}) => ({
        id: 'apt-1',
        businessId: REST,
        status: 'scheduled',
        staffId: 'bu-1',
        resourceId: 'res-1',
        services: [
          { menuItemId: 'svc-1', name: 'Cut', price: 800, durationMinutes: 60 },
        ],
        startAt: new Date('2026-07-19T04:30:00.000Z'),
        ...over,
      });

      beforeEach(() => {
        prisma.appointment.findFirst.mockResolvedValue(inRoom());
        prisma.tx.appointment.update.mockImplementation(
          ({ data }: { data: Record<string, unknown> }) => ({
            id: 'apt-1',
            startAt: new Date('2026-07-19T05:30:00.000Z'),
            ...data,
          }),
        );
      });

      it('keeps the booking in the room it is already in', async () => {
        // One deliberately placed in Room 2 must not hop to Room 1 because
        // somebody moved it by ten minutes.
        await svc.reschedule(REST, ACTOR, 'apt-1', {
          date: '2026-07-19',
          startTime: '11:00',
        });
        const [{ data }] = firstCall<[{ data: Record<string, unknown> }]>(
          prisma.tx.appointment.update,
        );
        expect(data.resourceId).toBe('res-1');
      });

      it('moves it when the caller names a different room', async () => {
        await svc.reschedule(REST, ACTOR, 'apt-1', {
          date: '2026-07-19',
          startTime: '11:00',
          resourceId: 'res-2',
        });
        const [{ data }] = firstCall<[{ data: Record<string, unknown> }]>(
          prisma.tx.appointment.update,
        );
        expect(data.resourceId).toBe('res-2');
      });

      it('checks the new room belongs to this business', async () => {
        prisma.resource.findFirst.mockResolvedValue(null);
        await expect(
          svc.reschedule(REST, ACTOR, 'apt-1', {
            date: '2026-07-19',
            startTime: '11:00',
            resourceId: 'res-elsewhere',
          }),
        ).rejects.toThrow(/Resource not found in this business/);
        expect(prisma.tx.appointment.update).not.toHaveBeenCalled();
      });
    });

    describe('what counts as busy', () => {
      it('counts a booking with a room but no assigned stylist', async () => {
        // The old query filtered on `staffId: { not: null }`. An unstaffed
        // booking still holds its room, and dropping it would offer that room
        // to somebody else.
        prisma.appointment.findMany.mockResolvedValue([]);
        prisma.shift.findMany.mockResolvedValue([]);
        prisma.leaveRequest.findMany.mockResolvedValue([]);
        await svc.availability(REST, {
          date: '2026-07-19',
          serviceId: 'svc-1',
        });
        const [{ where }] = firstCall<
          [{ where: { OR?: unknown[]; staffId?: unknown } }]
        >(prisma.appointment.findMany);
        expect(where.OR).toEqual([
          { staffId: { not: null } },
          { resourceId: { not: null } },
        ]);
        expect(where.staffId).toBeUndefined();
      });
    });
  });
});
