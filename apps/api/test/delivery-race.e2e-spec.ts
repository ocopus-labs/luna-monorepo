// CX5 delivery core against a REAL database (pos_test): the races the unit
// specs can only simulate.
//
// 1. Two concurrent assigns of one order (different drivers): exactly one
//    wins; the loser's driver stays free.
// 2. Two concurrent assigns of one driver (different orders): exactly one
//    wins; the other order stays pending.
// 3. Two concurrent status moves from the same state: exactly one wins and
//    one audit row is written.
// 4. Tracking expiry and the rider's point: the end stamps `ended_at`,
//    clears the rider's location and shortens the rider link.
//
// Opt-in, and it refuses any database but pos_test:
//
//   DATABASE_URL=<pos_test url> pnpm --filter api exec jest \
//     --config ./test/jest-e2e.json test/delivery-race.e2e-spec.ts
import { randomUUID } from 'crypto';
import { PrismaService } from 'src/modules/prisma/prisma.service';
import { DeliveryService } from 'src/modules/delivery/delivery.service';
import { createPendingDelivery } from 'src/modules/delivery/delivery-record';
import { deleteTestAuditRows } from './helpers/audit-maintenance';

const url = process.env.DATABASE_URL ?? '';
const enabled = /\/pos_test(\?|$)/.test(url);
const d = enabled ? describe : describe.skip;

d('CX5 delivery races on pos_test', () => {
  let prisma: PrismaService;
  let service: DeliveryService;
  const run = randomUUID().slice(0, 8);
  const ownerId = randomUUID();
  const businessId = randomUUID();
  const orderIds = [randomUUID(), randomUUID(), randomUUID()];
  const driverIds = [randomUUID(), randomUUID(), randomUUID()];

  beforeAll(async () => {
    prisma = new PrismaService();
    await prisma.$connect();
    service = new DeliveryService(prisma);
    await prisma.user.create({
      data: { id: ownerId, email: `dlv-${run}@example.test`, name: 'Owner' },
    });
    await prisma.restaurant.create({
      data: {
        id: businessId,
        name: `Delivery ${run}`,
        slug: `delivery-${run}`,
        ownerId,
        address: {},
        contact: {},
        businessInfo: {},
        settings: {},
        enabledFeatures: ['delivery'],
      },
    });
    for (const [i, id] of orderIds.entries()) {
      await prisma.order.create({
        data: {
          id,
          orderNumber: `D-${run}-${i}`,
          restaurantId: businessId,
          orderType: 'delivery',
          customerInfo: {},
          items: [],
          pricing: { total: 140, deliveryFee: 40 },
          timestamps: {},
        },
      });
      await prisma.$transaction((tx) =>
        createPendingDelivery(tx, {
          restaurantId: businessId,
          orderId: id,
          customerName: 'Guest',
          customerPhone: '+919800000001',
          customerAddress: '12 MG Road, Pune',
          deliveryFee: 40,
          feeTax: 2,
          estimatedMinutes: 20,
          prepMinutes: 15,
          location: { lat: 18.52, lng: 73.85 },
        }),
      );
    }
    await prisma.deliveryDriver.createMany({
      data: driverIds.map((id, i) => ({
        id,
        restaurantId: businessId,
        name: `Rider ${i}`,
        phone: `+9198000000${10 + i}`,
        status: 'available',
      })),
    });
  });

  afterAll(async () => {
    if (!prisma) return;
    await prisma.delivery.deleteMany({ where: { restaurantId: businessId } });
    await prisma.deliveryDriver.deleteMany({
      where: { restaurantId: businessId },
    });
    await prisma.order.deleteMany({ where: { restaurantId: businessId } });
    await deleteTestAuditRows(prisma, [businessId]);
    await prisma.restaurant.deleteMany({ where: { id: businessId } });
    await prisma.user.deleteMany({ where: { id: ownerId } });
    await prisma.$disconnect();
  });

  it('two concurrent assigns of one order: exactly one wins', async () => {
    const results = await Promise.allSettled([
      service.assignDelivery(businessId, orderIds[0], driverIds[0]),
      service.assignDelivery(businessId, orderIds[0], driverIds[1]),
    ]);
    const won = results.filter((r) => r.status === 'fulfilled');
    const lost = results.filter((r) => r.status === 'rejected');
    expect(won).toHaveLength(1);
    expect(lost).toHaveLength(1);
    expect(
      ((lost[0] as PromiseRejectedResult).reason as { getResponse(): object })
        .getResponse(),
    ).toMatchObject({ code: 'DELIVERY_ALREADY_ASSIGNED' });

    const row = await prisma.delivery.findFirstOrThrow({
      where: { orderId: orderIds[0], restaurantId: businessId },
    });
    expect(row.status).toBe('assigned');
    const drivers = await prisma.deliveryDriver.findMany({
      where: { id: { in: [driverIds[0], driverIds[1]] } },
    });
    const winner = drivers.find((x) => x.id === row.driverId)!;
    const loser = drivers.find((x) => x.id !== row.driverId)!;
    expect(winner.status).toBe('busy');
    // The loser's transaction rolled back: their claim never stuck.
    expect(loser.status).toBe('available');
  });

  it('two concurrent assigns of one driver: exactly one wins', async () => {
    const free = (
      await prisma.deliveryDriver.findMany({
        where: { restaurantId: businessId, status: 'available' },
      })
    )[0];
    const results = await Promise.allSettled([
      service.assignDelivery(businessId, orderIds[1], free.id),
      service.assignDelivery(businessId, orderIds[2], free.id),
    ]);
    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    const rows = await prisma.delivery.findMany({
      where: { orderId: { in: [orderIds[1], orderIds[2]] } },
    });
    expect(rows.filter((r) => r.status === 'assigned')).toHaveLength(1);
    expect(rows.filter((r) => r.status === 'pending')).toHaveLength(1);
  });

  it('two concurrent status moves from one state: exactly one wins, one audit row', async () => {
    const row = await prisma.delivery.findFirstOrThrow({
      where: { orderId: orderIds[0] },
    });
    const results = await Promise.allSettled([
      service.updateDeliveryStatus(businessId, row.id, 'picked_up'),
      service.updateDeliveryStatus(businessId, row.id, 'failed', 'Closed gate'),
    ]);
    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    const audits = await prisma.auditLog.count({
      where: {
        restaurantId: businessId,
        resourceId: row.id,
        action: 'delivery.status_changed',
      },
    });
    expect(audits).toBe(1);
  });

  it('the end stamps ended_at, clears the rider point and shortens the link', async () => {
    const row = await prisma.delivery.findFirstOrThrow({
      where: { orderId: orderIds[0] },
    });
    if (row.status === 'failed') return; // the other branch of the race won
    await service.updateDeliveryStatus(businessId, row.id, 'in_transit');
    const link = await service.issueRiderLink(businessId, row.id, null);
    expect(link.url).toMatch(/\/r\/[A-Za-z0-9_-]{22}$/);
    await prisma.delivery.update({
      where: { id: row.id },
      data: { riderLat: 18.5, riderLng: 73.8, riderLocatedAt: new Date() },
    });
    const before = Date.now();
    await service.updateDeliveryStatus(businessId, row.id, 'delivered');
    const ended = await prisma.delivery.findFirstOrThrow({
      where: { id: row.id },
    });
    expect(ended.endedAt).not.toBeNull();
    expect(ended.riderLat).toBeNull();
    expect(ended.riderLng).toBeNull();
    expect(ended.riderLocatedAt).toBeNull();
    // 2 h grace after the end, not the 24 h it was issued with.
    const grace = ended.riderTokenExpiresAt!.getTime() - before;
    expect(grace).toBeGreaterThan(115 * 60_000);
    expect(grace).toBeLessThan(125 * 60_000);
    // The token itself is never stored, only its hash.
    expect(ended.riderToken).toMatch(/^[0-9a-f]{64}$/);
    expect(link.url.endsWith(ended.riderToken!)).toBe(false);

    // The public link answers until the TTL, then 410.
    const later = new Date(ended.endedAt!.getTime() + 31 * 86_400_000);
    await expect(
      service.trackDeliveryPublic(ended.trackingToken, later),
    ).rejects.toMatchObject({ status: 410 });
    const live = await service.trackDeliveryPublic(ended.trackingToken);
    expect(live.delivery.state).toBe('ended');
    expect(live.delivery.driver?.location).toBeNull();
    expect(live.delivery.driver?.phone).toBeNull();
  });
});
