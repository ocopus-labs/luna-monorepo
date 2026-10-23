/* eslint-disable @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-assignment, @typescript-eslint/unbound-method -- jest mock calls and decorator metadata reads */
jest.mock('src/modules/prisma/prisma.service', () => ({
  PrismaService: class PrismaService {},
}));

import {
  ForbiddenException,
  GoneException,
  NotFoundException,
} from '@nestjs/common';
import { DeliveryPublicController } from './delivery-tracking.controller';
import {
  DELIVERY_TRACKING_TTL_DAYS,
  DeliveryService,
} from './delivery.service';

/**
 * `GET public/delivery/track/:token` (CX1): the guest-safe delivery tracker
 * the guest host's API proxy forwards. Nothing about the guest, nothing
 * internal, the rider's number only while the delivery is under way.
 */

const NOW = new Date('2026-10-21T12:00:00Z');
const DAY = 86_400_000;

function row(over: Record<string, unknown> = {}) {
  return {
    status: 'in_transit',
    deliveryFee: { toString: () => '40.00', valueOf: () => 40 },
    estimatedMinutes: 25,
    assignedAt: new Date('2026-10-21T11:20:00Z'),
    pickedUpAt: new Date('2026-10-21T11:40:00Z'),
    deliveredAt: null,
    createdAt: new Date('2026-10-21T11:00:00Z'),
    updatedAt: new Date('2026-10-21T11:40:00Z'),
    driver: { name: 'Ravi', phone: '+919811111111', vehicleType: 'bike' },
    restaurant: {
      name: 'Apla Adda',
      slug: 'apla-adda',
      status: 'active',
      enabledFeatures: ['delivery'],
    },
    ...over,
  };
}

function setup(found: unknown) {
  const prisma = {
    delivery: { findUnique: jest.fn().mockResolvedValue(found) },
  };
  return { prisma, service: new DeliveryService(prisma as never) };
}

describe('DeliveryService.trackDeliveryPublic', () => {
  it('selects only safe columns: never the guest name, phone, address or pin', async () => {
    const { prisma, service } = setup(row());
    const res = await service.trackDeliveryPublic('tok', NOW);
    const select = prisma.delivery.findUnique.mock.calls[0][0].select;
    for (const k of [
      'customerName',
      'customerPhone',
      'customerAddress',
      'notes',
      'driverId',
      'orderId',
    ]) {
      expect(select).not.toHaveProperty(k);
    }
    expect(select.driver.select).toEqual({
      name: true,
      phone: true,
      vehicleType: true,
    });
    expect(select).not.toHaveProperty('riderToken');
    expect(res).toEqual({
      delivery: {
        state: 'active',
        status: 'in_transit',
        orderNumber: null,
        deliveryFee: 40,
        feeTax: 0,
        estimatedMinutes: 25,
        etaFrom: null,
        etaTo: null,
        assignedAt: row().assignedAt,
        pickedUpAt: row().pickedUpAt,
        deliveredAt: null,
        endedAt: null,
        createdAt: row().createdAt,
        driver: {
          name: 'Ravi',
          vehicleType: 'bike',
          phone: '+919811111111',
          location: null,
          arriving: false,
        },
      },
      business: { name: 'Apla Adda', slug: 'apla-adda' },
    });
    // CX8: the drop pin is read only to measure "arriving", never sent.
    expect(select.latitude).toBe(true);
    expect(JSON.stringify(res)).not.toMatch(/latitude|longitude/);
  });

  describe('CX8: the rider point a guest sees', () => {
    const PIN = { latitude: 18.5312345, longitude: 73.8512345 };
    const fresh = new Date(NOW.getTime() - 30_000);

    it('is rounded to 3 decimals (~100 m) far from the drop pin', async () => {
      const { service } = setup(
        row({
          ...PIN,
          riderLat: 18.5255432,
          riderLng: 73.8455432,
          riderLocatedAt: fresh,
        }),
      );
      const res = await service.trackDeliveryPublic('tok', NOW);
      expect(res.delivery.driver?.location).toEqual({
        lat: 18.526,
        lng: 73.846,
        at: fresh.toISOString(),
      });
      expect(res.delivery.driver?.arriving).toBe(false);
      const json = JSON.stringify(res);
      expect(json).not.toContain('18.5255432');
      expect(json).not.toContain('18.5312345');
    });

    it('is not sent at all without a drop pin to measure against', async () => {
      const { service } = setup(
        row({
          riderLat: 18.5255432,
          riderLng: 73.8455432,
          riderLocatedAt: fresh,
        }),
      );
      const res = await service.trackDeliveryPublic('tok', NOW);
      expect(res.delivery.driver?.location).toBeNull();
      expect(res.delivery.driver?.arriving).toBe(false);
    });

    it('is not sent within ~150 m of the drop pin: "arriving" instead', async () => {
      const { service } = setup(
        row({
          ...PIN,
          riderLat: 18.5320345,
          riderLng: 73.8512345,
          riderLocatedAt: fresh,
        }),
      );
      const res = await service.trackDeliveryPublic('tok', NOW);
      expect(res.delivery.driver?.location).toBeNull();
      expect(res.delivery.driver?.arriving).toBe(true);
      expect(JSON.stringify(res)).not.toMatch(/18\.532|73\.851/);
    });
  });

  it.each(['delivered', 'failed', 'cancelled', 'pending'])(
    'hides the rider number when the delivery is %s',
    async (status) => {
      const { service } = setup(
        row({ status, deliveredAt: status === 'delivered' ? NOW : null }),
      );
      const res = await service.trackDeliveryPublic('tok', NOW);
      expect(res.delivery.driver?.phone).toBeNull();
    },
  );

  it('answers like an unknown link when the business has delivery off', async () => {
    const off = row({
      restaurant: { ...row().restaurant, enabledFeatures: ['online-ordering'] },
    });
    await expect(
      setup(off).service.trackDeliveryPublic('tok', NOW),
    ).rejects.toBeInstanceOf(NotFoundException);
    await expect(
      setup(null).service.trackDeliveryPublic('tok', NOW),
    ).rejects.toBeInstanceOf(NotFoundException);
  });

  it('is closed for a suspended business', async () => {
    const s = row({ restaurant: { ...row().restaurant, status: 'suspended' } });
    await expect(
      setup(s).service.trackDeliveryPublic('tok', NOW),
    ).rejects.toBeInstanceOf(ForbiddenException);
  });

  it(`expires ${DELIVERY_TRACKING_TTL_DAYS} days after the delivery ended`, async () => {
    const ended = (days: number) =>
      row({
        status: 'delivered',
        deliveredAt: new Date(NOW.getTime() - days * DAY),
      });
    await expect(
      setup(ended(29)).service.trackDeliveryPublic('tok', NOW),
    ).resolves.toBeDefined();
    const err = await setup(ended(31))
      .service.trackDeliveryPublic('tok', NOW)
      .catch((e: unknown) => e);
    expect(err).toBeInstanceOf(GoneException);
    expect((err as GoneException).getResponse()).toMatchObject({
      code: 'TRACKING_EXPIRED',
      details: { business: { name: 'Apla Adda', slug: 'apla-adda' } },
    });
    // A failed delivery ends at its last update.
    const failed = row({
      status: 'failed',
      updatedAt: new Date(NOW.getTime() - 31 * DAY),
    });
    await expect(
      setup(failed).service.trackDeliveryPublic('tok', NOW),
    ).rejects.toBeInstanceOf(GoneException);
  });
});

describe('DeliveryPublicController', () => {
  it('throttles per IP + token (3 / 2 s) with per-IP ceilings (QA-7)', async () => {
    const handler = DeliveryPublicController.prototype.trackDelivery;
    const meta = (k: string): unknown => Reflect.getMetadata(k, handler);
    expect(meta('THROTTLER:LIMITshort')).toBe(3);
    expect(meta('THROTTLER:TTLshort')).toBe(2000);
    expect(meta('THROTTLER:LIMITmedium')).toBe(300);
    expect(meta('THROTTLER:TTLmedium')).toBe(10000);
    expect(meta('THROTTLER:LIMITlong')).toBe(1200);
    const tracker = meta('THROTTLER:TRACKERshort') as (
      r: unknown,
    ) => Promise<string>;
    await expect(
      tracker({ ip: '1.2.3.4', params: { token: 'ABC' } }),
    ).resolves.toContain('abc');
  });

  it('clips the token before the lookup', async () => {
    const service = { trackDeliveryPublic: jest.fn().mockResolvedValue({}) };
    await new DeliveryPublicController(service as never).trackDelivery(
      't'.repeat(500),
    );
    expect(service.trackDeliveryPublic).toHaveBeenCalledWith('t'.repeat(128));
  });
});

describe('legacy GET delivery/track/:token (CX1)', () => {
  it('answers with the same guest-safe projection', async () => {
    const { DeliveryTrackingController } =
      await import('./delivery-tracking.controller');
    const service = {
      trackDeliveryPublic: jest.fn().mockResolvedValue({ delivery: {} }),
    };
    const c = new DeliveryTrackingController(service as never, {} as never);
    await expect(c.trackDelivery('tok')).resolves.toEqual({ delivery: {} });
    expect(service.trackDeliveryPublic).toHaveBeenCalledWith('tok');
  });
});
