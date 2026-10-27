// CH-3b: a business type change and a concurrent feature toggle, against a
// REAL database (pos_test). Before CH-3b the type change revalidated the
// features after its transaction had committed, reading and writing
// `enabledFeatures` without the row lock, so a toggle that committed between
// that read and write was silently lost. Now the revalidation is part of the
// update's own locked write, and the toggle takes the same lock: whichever
// runs first, the toggled feature survives.
//
// Opt-in, and it refuses any database but pos_test:
//
//   DATABASE_URL=<pos_test url> pnpm --filter api exec jest \
//     --config ./test/jest-e2e.json test/business-type-change-race.e2e-spec.ts
import { randomBytes, randomUUID } from 'crypto';

process.env.FIELD_ENCRYPTION_KEY ??= randomBytes(32).toString('hex');
process.env.BLIND_INDEX_KEY ??= randomBytes(32).toString('hex');
process.env.MAIL_DELIVERY = 'off';

import { PrismaService } from 'src/modules/prisma/prisma.service';
import { BusinessService } from 'src/modules/business/business.service';
import { AuditLogService } from 'src/lib/common/services/audit-log.service';
import { memoryCache } from './helpers/golden-services';
import { purgeBusinesses } from './helpers/golden-cleanup';

const url = process.env.DATABASE_URL ?? '';
const enabled = /\/pos_test(\?|$)/.test(url);
const d = enabled ? describe : describe.skip;

const CORE = ['pos', 'orders', 'customers', 'analytics'];
const ROUNDS = 12;

d('CH-3b type change vs feature toggle on pos_test', () => {
  jest.setTimeout(180_000);
  let prisma: PrismaService;
  let service: BusinessService;
  const run = randomUUID().slice(0, 8);
  const ownerId = randomUUID();
  let businessId = '';

  beforeAll(async () => {
    prisma = new PrismaService();
    await prisma.onModuleInit();
    await prisma.user.create({
      data: { id: ownerId, email: `ch3b-${run}@example.test`, name: 'Owner' },
    });
    const cloudinary = {
      uploadImage: () => Promise.reject(new Error('no uploads in this test')),
      deleteImage: () => Promise.resolve(),
    };
    service = new BusinessService(
      prisma,
      cloudinary as never,
      // No subscription row: the business is on FREE.
      { startBusinessPlan: () => Promise.resolve({ kind: 'free' }) } as never,
      new AuditLogService(prisma),
      memoryCache() as never,
    );
    const biz = await service.create(
      {
        name: `CH3b Race ${run}`,
        type: 'restaurant',
        address: { street: '1 Link Rd', city: 'Pune', country: 'IN' },
        contact: { email: `ch3b-${run}@example.test`, phone: '9999999999' },
        settings: { timezone: 'Asia/Kolkata', currency: 'INR' },
      } as never,
      ownerId,
    );
    businessId = biz.id;
  });

  afterAll(async () => {
    if (prisma) {
      if (businessId) await purgeBusinesses(prisma, [businessId]);
      await prisma.businessUser.deleteMany({ where: { userId: ownerId } });
      await prisma.user.deleteMany({ where: { id: ownerId } });
      await prisma.$disconnect();
    }
  });

  const reset = (type: string) =>
    prisma.business.update({
      where: { id: businessId },
      data: { type, enabledFeatures: CORE },
    });

  it('a toggle racing a type change is never lost, in either order', async () => {
    const types = ['cafe', 'restaurant'];
    for (let round = 0; round < ROUNDS; round++) {
      const from = types[round % 2];
      const to = types[(round + 1) % 2];
      await reset(from);
      // Both orders of arrival, with the two calls in flight together.
      const ops = [
        () => service.update(businessId, { type: to } as never, ownerId),
        () => service.enableFeature(businessId, ownerId, 'expenses'),
      ];
      if (round % 4 >= 2) ops.reverse();
      await Promise.all(ops.map((op) => op()));

      const row = await prisma.business.findUniqueOrThrow({
        where: { id: businessId },
        select: { type: true, enabledFeatures: true },
      });
      expect({ round, type: row.type }).toEqual({ round, type: to });
      expect(row.enabledFeatures).toEqual(
        expect.arrayContaining([...CORE, 'expenses']),
      );
    }
  });

  it('a type change that fails keeps the old type and features together', async () => {
    await reset('restaurant');
    await prisma.business.update({
      where: { id: businessId },
      data: { enabledFeatures: [...CORE, 'tables'] },
    });
    // A stale identity version fails inside the transaction, after the
    // features were revalidated for the new type.
    await expect(
      service.update(
        businessId,
        { type: 'salon', name: 'Renamed', expectedVersion: 999 } as never,
        ownerId,
      ),
    ).rejects.toMatchObject({ response: { code: 'SETTINGS_CONFLICT' } });
    const row = await prisma.business.findUniqueOrThrow({
      where: { id: businessId },
      select: { type: true, enabledFeatures: true, name: true },
    });
    expect(row.type).toBe('restaurant');
    expect(row.enabledFeatures).toEqual([...CORE, 'tables']);
    expect(row.name).toBe(`CH3b Race ${run}`);
  });

  it('coordinates of 0 are stored as a point', async () => {
    await service.update(
      businessId,
      {
        address: { street: 'Null Island', country: 'GH', lat: 0, lng: 0 },
      },
      ownerId,
    );
    const row = await prisma.business.findUniqueOrThrow({
      where: { id: businessId },
      select: { address: true },
    });
    expect((row.address as { coordinates: unknown }).coordinates).toEqual({
      lat: 0,
      lng: 0,
    });
  });
});
