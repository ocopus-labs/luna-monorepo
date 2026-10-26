// RX-12 scan stock audit on a REAL database (pos_test): the row locks the
// unit tests can only assume. Many devices scanning one item at once never
// lose a scan (the line is locked FOR UPDATE, the count FOR SHARE); the same
// attempt key sent four times at once counts once (unique index + replay); a
// typed entry saved among scans keeps counted = typed + scanned; two
// take-backs of a whole zone at once can't both pass; a post racing scans
// doesn't deadlock, each scan lands before it or is refused, and the post
// moves stock by the variance and writes one `stock_adjustment` outbox row.
//
// Opt-in, and it refuses any database but pos_test:
//
//   DATABASE_URL=<pos_test url> pnpm --filter api exec jest \
//     --config ./test/jest-e2e.json test/count-scan.e2e-spec.ts
import { randomUUID } from 'crypto';
import { Logger } from '@nestjs/common';
import { PrismaService } from 'src/modules/prisma/prisma.service';
import { CountService } from 'src/modules/inventory/count.service';
import { StockAvailabilityService } from 'src/modules/inventory/stock-availability.service';
import { purgeBusinesses, rowsLeft } from './helpers/golden-cleanup';

const url = process.env.DATABASE_URL ?? '';
const enabled = /\/pos_test(\?|$)/.test(url);
const d = enabled ? describe : describe.skip;

d('RX-12 count by scan on pos_test (locks, idempotency, post)', () => {
  let prisma: PrismaService;
  let counts: CountService;
  const run = randomUUID().slice(0, 8);
  const ownerId = randomUUID();
  const businessId = randomUUID();
  const itemId = randomUUID();
  const owner = { userId: ownerId, name: 'Owner', role: 'restaurant_owner' };
  const staff = { userId: ownerId, name: 'Owner', role: 'staff' };
  let countId = '';

  beforeAll(async () => {
    Logger.overrideLogger(['error']);
    prisma = new PrismaService();
    await prisma.$connect();
    counts = new CountService(prisma, new StockAvailabilityService(prisma), {
      emit: () => true,
    } as never);
    await prisma.user.create({
      data: { id: ownerId, email: `rx12-${run}@example.test`, name: 'Owner' },
    });
    await prisma.business.create({
      data: {
        id: businessId,
        name: `RX-12 ${run}`,
        slug: `rx12-${run}`,
        type: 'retail',
        timezone: 'Asia/Kolkata',
        currency: 'INR',
        ownerId,
        address: { country: 'IN' },
        contact: {},
        businessInfo: {},
        enabledFeatures: ['inventory'],
        settings: { inventory: {} },
      },
    });
    await prisma.businessUser.create({
      data: { businessId, userId: ownerId, role: 'restaurant_owner' },
    });
    await prisma.inventoryItem.create({
      data: {
        id: itemId,
        businessId,
        name: 'Tee',
        sku: `TEE-${run}`,
        category: 'retail',
        currentStock: 30,
        minimumStock: 0,
        unit: 'pc',
        costPerUnit: 200,
        totalValue: 6000,
        baseUnit: 'pc',
        displayUnit: 'piece',
        stockBase: 30,
        avgCostBase: 200,
      },
    });
    const started = await counts.start(
      businessId,
      { type: 'full', idempotencyKey: `rx12-start-${run}` },
      owner,
    );
    countId = started.count.id;
  });

  afterAll(async () => {
    if (!prisma) return;
    await purgeBusinesses(prisma, [businessId]);
    await prisma.user.deleteMany({ where: { id: ownerId } });
    expect(await rowsLeft(prisma, [businessId])).toEqual({});
    await prisma.$disconnect();
  });

  const line = () =>
    prisma.stockCountLine.findFirstOrThrow({
      where: { businessId, countId, inventoryItemId: itemId },
    });

  it('24 scans at once from two zones: every one counted, the line = Σ scans', async () => {
    await Promise.all(
      Array.from({ length: 24 }, (_, i) =>
        counts.scan(
          businessId,
          countId,
          {
            code: `TEE-${run}`,
            zone: i % 2 ? 'Rack A' : 'Rack B',
            idempotencyKey: `rx12-${run}-p${i}`,
          },
          staff,
        ),
      ),
    );
    const l = await line();
    expect(Number(l.scannedBase)).toBe(24);
    expect(Number(l.countedBase)).toBe(24);
    expect(
      await prisma.stockCountScan.count({ where: { businessId, countId } }),
    ).toBe(24);
  });

  it('one attempt key sent four times at once counts once', async () => {
    const key = `rx12-${run}-same`;
    const results = await Promise.all(
      Array.from({ length: 4 }, () =>
        counts.scan(
          businessId,
          countId,
          { code: `TEE-${run}`, zone: 'Rack A', idempotencyKey: key },
          staff,
        ),
      ),
    );
    expect(new Set(results.map((r) => r.scan.id)).size).toBe(1);
    expect(results.filter((r) => r.idempotentReplay)).toHaveLength(3);
    expect(Number((await line()).scannedBase)).toBe(25);
  });

  it('a typed entry saved while scans land keeps counted = typed + scanned', async () => {
    const results = await Promise.allSettled([
      ...Array.from({ length: 8 }, (_, i) =>
        counts.scan(
          businessId,
          countId,
          {
            code: `TEE-${run}`,
            zone: 'Rack B',
            idempotencyKey: `rx12-${run}-t${i}`,
          },
          staff,
        ),
      ),
      counts.saveLines(
        businessId,
        countId,
        {
          lines: [
            { inventoryItemId: itemId, entry: [{ unit: 'piece', qty: 3 }] },
          ],
        },
        staff,
      ),
    ]);
    expect(results.every((r) => r.status === 'fulfilled')).toBe(true);
    const l = await line();
    expect(Number(l.scannedBase)).toBe(33);
    expect(Number(l.countedBase)).toBe(36);
    // Typed back out: the scans stay counted.
    await counts.saveLines(
      businessId,
      countId,
      { lines: [{ inventoryItemId: itemId, entry: [] }] },
      staff,
    );
    expect(Number((await line()).countedBase)).toBe(33);
  });

  it('two take-backs of a whole zone at once: one goes through, one is STOCK_AUDIT_BELOW_ZERO', async () => {
    await counts.scan(
      businessId,
      countId,
      {
        code: `TEE-${run}`,
        zone: 'Rack C',
        qty: 2,
        idempotencyKey: `rx12-${run}-c`,
      },
      staff,
    );
    const results = await Promise.allSettled(
      [1, 2].map((n) =>
        counts.scan(
          businessId,
          countId,
          {
            code: `TEE-${run}`,
            zone: 'Rack C',
            qty: -2,
            idempotencyKey: `rx12-${run}-cb${n}`,
          },
          staff,
        ),
      ),
    );
    const ok = results.filter((r) => r.status === 'fulfilled');
    const refused = results.flatMap((r) =>
      r.status === 'rejected'
        ? [r.reason as { response?: { code?: string } }]
        : [],
    );
    expect(ok).toHaveLength(1);
    expect(refused.map((e) => e.response?.code)).toEqual([
      'STOCK_AUDIT_BELOW_ZERO',
    ]);
    expect(Number((await line()).scannedBase)).toBe(33);
  });

  it('a post racing 10 scans: no deadlock; each scan lands before it or is refused; stock and the outbox follow the frozen count', async () => {
    const scans = Array.from({ length: 10 }, (_, i) =>
      counts.scan(
        businessId,
        countId,
        {
          code: `TEE-${run}`,
          zone: 'Rack D',
          idempotencyKey: `rx12-${run}-r${i}`,
        },
        staff,
      ),
    );
    const posting = counts.post(
      businessId,
      countId,
      {
        reasons: [{ inventoryItemId: itemId, reasonCode: 'found' }],
        idempotencyKey: `rx12-post-${run}`,
      },
      owner,
    );
    const [post, ...settled] = await Promise.allSettled([posting, ...scans]);
    expect(post.status).toBe('fulfilled');
    for (const r of settled) {
      if (r.status === 'rejected') {
        expect(
          (r.reason as { response?: { code?: string } }).response?.code,
        ).toBe('COUNT_STATUS_CHANGED');
      }
    }
    const landed = settled.filter((r) => r.status === 'fulfilled').length;
    const l = await line();
    // The line holds exactly the scans that committed, frozen at the post.
    const rows = await prisma.stockCountScan.findMany({
      where: { businessId, countId },
      select: { qtyBase: true },
    });
    const sum = rows.reduce((t, r) => t + Number(r.qtyBase), 0);
    expect(Number(l.scannedBase)).toBe(sum);
    expect(sum).toBe(33 + landed);
    // Books 30, counted 33 + landed: stock is what was counted.
    const item = await prisma.inventoryItem.findUniqueOrThrow({
      where: { id: itemId },
      select: { stockBase: true },
    });
    expect(Number(item.stockBase)).toBe(33 + landed);
    expect(Number(l.varianceValue)).toBe((3 + landed) * 200);
    const outbox = await prisma.accountingOutbox.findMany({
      where: { businessId },
    });
    expect(outbox).toEqual([
      expect.objectContaining({ docType: 'stock_adjustment', docId: countId }),
    ]);
    await expect(
      counts.scan(
        businessId,
        countId,
        { code: `TEE-${run}`, idempotencyKey: `rx12-${run}-late` },
        staff,
      ),
    ).rejects.toMatchObject({ response: { code: 'COUNT_STATUS_CHANGED' } });
  });
});
