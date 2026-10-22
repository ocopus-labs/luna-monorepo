import { BadRequestException } from '@nestjs/common';
import { ReservationService } from './reservation.service';
import { GUEST_BOOKING_EVENT } from 'src/lib/events/guest.events';
import { qrPhoneHash } from 'src/lib/qr-abuse';

/*
 * CX11: the staff side of online bookings. Confirm / cancel of an online
 * booking writes its guest moment to the outbox inside the move's
 * transaction (and emits the fast path); reject keeps the reason for the
 * guest; reject-as-spam blocks the phone and device and tells the guest
 * nothing; manual bookings write no outbox row; the staff payload never
 * carries the tracker token or device hash.
 */

const BIZ = 'r-1';

function setup(row: Record<string, unknown>) {
  const state = { ...row };
  const calls: string[] = [];
  const prisma: any = {
    reservation: {
      findFirst: jest.fn(async () => ({ ...state })),
      updateMany: jest.fn(
        async ({ data }: { data: Record<string, unknown> }) => {
          calls.push('reservation.updateMany');
          Object.assign(state, data);
          return { count: 1 };
        },
      ),
      count: jest.fn(async () => 0),
    },
    table: { findFirst: jest.fn(async () => null) },
    restaurant: {
      findUnique: jest.fn(async () => ({ timezone: 'Asia/Kolkata' })),
    },
    qrBlock: {
      upsert: jest.fn(async () => {
        calls.push('qrBlock.upsert');
        return {};
      }),
    },
    outboxEvent: {
      create: jest.fn(async () => {
        calls.push('outboxEvent.create');
        return {};
      }),
    },
    $transaction: jest.fn(async (fn: (tx: unknown) => unknown) => {
      calls.push('tx:begin');
      const r = await fn(prisma);
      calls.push('tx:end');
      return r;
    }),
  };
  const audit = { create: jest.fn(async () => ({})) };
  const events = { emit: jest.fn() };
  const service = new ReservationService(prisma, audit as any, events as any);
  return { service, prisma, audit, events, calls, state };
}

const online = (over: Record<string, unknown> = {}) => ({
  id: 'res-1',
  restaurantId: BIZ,
  status: 'pending',
  source: 'online',
  tableId: null,
  customerName: 'Asha',
  customerPhone: '+919800000001',
  phoneIndex: 'idx',
  trackingToken: 'a'.repeat(32),
  deviceHash: 'dev-hash',
  reservationDate: '2026-10-24',
  reservationTime: '20:00',
  startsAt: new Date('2026-10-24T14:30:00Z'),
  duration: 90,
  ...over,
});

describe('ReservationService online bookings (CX11)', () => {
  it('confirm of an online booking writes booking.confirmed in the move’s transaction', async () => {
    const { service, prisma, events, calls } = setup(online());
    const out = await service.confirm(BIZ, 'res-1', 'u-1');
    expect(prisma.outboxEvent.create).toHaveBeenCalledWith({
      data: {
        type: 'booking.confirmed',
        payload: { businessId: BIZ, reservationId: 'res-1' },
      },
    });
    expect(calls.indexOf('outboxEvent.create')).toBeLessThan(
      calls.indexOf('tx:end'),
    );
    expect(events.emit).toHaveBeenCalledWith(
      GUEST_BOOKING_EVENT,
      expect.objectContaining({ moment: 'confirmed' }),
    );
    expect(out).not.toHaveProperty('trackingToken');
    expect(out).not.toHaveProperty('deviceHash');
    expect(out).not.toHaveProperty('phoneIndex');
  });

  it('a staff cancel stamps cancelledBy staff and writes booking.cancelled', async () => {
    const { service, prisma, state } = setup(online({ status: 'confirmed' }));
    await service.cancel(BIZ, 'res-1', 'u-1', 'Closed for a private event');
    expect(state).toMatchObject({
      status: 'cancelled',
      cancelledBy: 'staff',
      cancellationReason: 'Closed for a private event',
    });
    expect(prisma.outboxEvent.create.mock.calls[0][0].data.type).toBe(
      'booking.cancelled',
    );
  });

  it('a manual booking writes no outbox row (no guest to tell)', async () => {
    const { service, prisma, events } = setup(
      online({ source: 'manual', trackingToken: null }),
    );
    await service.confirm(BIZ, 'res-1', 'u-1');
    expect(prisma.outboxEvent.create).not.toHaveBeenCalled();
    expect(events.emit).not.toHaveBeenCalledWith(
      GUEST_BOOKING_EVENT,
      expect.anything(),
    );
  });

  it('reject keeps the reason for the guest and notifies', async () => {
    const { service, prisma, events, state } = setup(online());
    await service.reject(BIZ, 'res-1', 'u-1', {
      reason: 'Fully booked that night',
    });
    expect(state).toMatchObject({
      status: 'cancelled',
      cancelledBy: 'staff',
      cancellationReason: 'Fully booked that night',
    });
    expect(prisma.reservation.updateMany.mock.calls[0][0].where).toEqual({
      id: 'res-1',
      restaurantId: BIZ,
      status: 'pending',
    });
    expect(prisma.qrBlock.upsert).not.toHaveBeenCalled();
    expect(events.emit).toHaveBeenCalledWith(
      GUEST_BOOKING_EVENT,
      expect.objectContaining({ moment: 'cancelled' }),
    );
  });

  it('reject as spam blocks phone + device inside the transaction and tells the guest nothing', async () => {
    const { service, prisma, events, state, calls, audit } = setup(online());
    await service.reject(BIZ, 'res-1', 'u-1', {
      reason: 'bot',
      spam: true,
      role: 'manager',
    });
    expect(state.spamAt).toBeInstanceOf(Date);
    expect(state.cancellationReason).toBeNull();
    const kinds = prisma.qrBlock.upsert.mock.calls.map(
      (c: any[]) => c[0].create,
    );
    expect(kinds).toEqual([
      expect.objectContaining({
        restaurantId: BIZ,
        kind: 'device',
        valueHash: 'dev-hash',
        orderId: null,
      }),
      expect.objectContaining({
        restaurantId: BIZ,
        kind: 'phone',
        valueHash: qrPhoneHash('+919800000001'),
      }),
    ]);
    expect(calls.lastIndexOf('qrBlock.upsert')).toBeLessThan(
      calls.indexOf('tx:end'),
    );
    expect(events.emit).not.toHaveBeenCalledWith(
      GUEST_BOOKING_EVENT,
      expect.anything(),
    );
    const details = (audit.create.mock.calls[0] as any[])[5];
    expect(JSON.stringify(details)).not.toMatch(/bot|Asha|9800000001/);
  });

  it('spam needs a manager: STAFF (or no role) gets 403, nothing written', async () => {
    for (const role of ['staff', null]) {
      const { service, prisma } = setup(online());
      await expect(
        service.reject(BIZ, 'res-1', 'u-1', { spam: true, role }),
      ).rejects.toMatchObject({
        response: { code: 'RESERVATION_SPAM_REQUIRES_MANAGER' },
      });
      expect(prisma.reservation.updateMany).not.toHaveBeenCalled();
      expect(prisma.qrBlock.upsert).not.toHaveBeenCalled();
    }
  });

  it('spam is for online requests only', async () => {
    const { service } = setup(online({ source: 'phone' }));
    await expect(
      service.reject(BIZ, 'res-1', 'u-1', { spam: true, role: 'manager' }),
    ).rejects.toBeInstanceOf(BadRequestException);
  });

  it('a seated booking can’t be rejected', async () => {
    const { service } = setup(online({ status: 'seated' }));
    await expect(service.reject(BIZ, 'res-1', 'u-1', {})).rejects.toMatchObject(
      {
        response: { code: 'RESERVATION_INVALID_TRANSITION' },
      },
    );
  });

  it('moving an online booking’s time moves its instant (tracker, cut-off, .ics)', async () => {
    const { service, prisma } = setup(online());
    await service.update(
      BIZ,
      'res-1',
      { reservationTime: '21:00' } as any,
      'u-1',
    );
    const data = prisma.reservation.updateMany.mock.calls[0][0].data;
    expect(data.startsAt).toEqual(new Date('2026-10-24T15:30:00Z'));
  });
});
