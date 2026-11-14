// CQ-24 (fix-plan §11, VE-2): a transfer of an item the receiving outlet
// doesn't carry never strands goods in transit. On the throwaway pos_test
// database only (skipped elsewhere):
//
// 1. create warns, dispatch refuses 422 TRANSFER_DEST_UNPLACEABLE naming the
//    line, and nothing leaves the warehouse;
// 2. the sender confirms (`createAtDestination`), the stock goes out;
// 3. the receiver is told it can create the item here; receiving with
//    `createMissing` makes exactly one stock item at the store (never at the
//    warehouse), the pieces and their cost arrive, and a retry replays.
import { randomUUID } from 'crypto';
import { Logger } from '@nestjs/common';
import { PrismaService } from 'src/modules/prisma/prisma.service';
import { PdfService } from 'src/lib/common/services/pdf.service';
import {
  StockAvailabilityService,
  TransferService,
} from 'src/modules/inventory';
import { coverOutlets } from './helpers/franchise-coverage';
import { purgeBusinesses, rowsLeft } from './helpers/golden-cleanup';

const url = process.env.DATABASE_URL ?? '';
const enabled = /\/pos_test(\?|$)/.test(url);
const d = enabled ? describe : describe.skip;

const GSTIN = '27AAACR5055K1Z7';

d('CQ-24: a non-brand kurta to a store that lacks it (pos_test)', () => {
  jest.setTimeout(120_000);
  let prisma: PrismaService;
  let transfers: TransferService;
  const run = randomUUID().slice(0, 8);
  const ownerId = randomUUID();
  const franchiseId = randomUUID();
  const wh = randomUUID();
  const st = randomUUID();
  const all = [wh, st];
  const sku = `CK-M-${run}`;
  let whItem = '';
  const manager = (userId: string) => ({
    userId,
    name: 'Manager',
    role: 'restaurant_owner',
  });

  const business = (id: string, name: string, kind: string, prefix: string) =>
    prisma.business.create({
      data: {
        id,
        name: `${name} ${run}`,
        slug: `cq24-${name.toLowerCase()}-${run}`,
        type: 'retail',
        timezone: 'Asia/Kolkata',
        currency: 'INR',
        ownerId,
        address: {
          street: '1 Link Rd',
          city: 'Mumbai',
          state: 'Maharashtra',
          postalCode: '400053',
          country: 'IN',
        },
        contact: {},
        businessInfo: {},
        enabledFeatures: ['menu', 'inventory', 'stock-transfers'],
        franchiseId,
        franchiseRelation: 'company',
        franchiseJoinedAt: new Date(),
        businessKind: kind,
        settings: {
          tax: {
            enabled: true,
            regime: 'gst_india',
            registrationNumber: GSTIN,
            regionCode: '27',
            invoicePrefix: prefix,
            financialYearStart: 4,
          },
        },
      },
    });

  beforeAll(async () => {
    Logger.overrideLogger(['error']);
    prisma = new PrismaService();
    await prisma.$connect();
    transfers = new TransferService(
      prisma,
      new StockAvailabilityService(prisma),
      { emit: () => true } as never,
      new PdfService(),
    );
    await prisma.user.create({
      data: { id: ownerId, email: `cq24-${run}@example.test`, name: 'Owner' },
    });
    await prisma.franchise.create({
      data: {
        id: franchiseId,
        name: `Trendz ${run}`,
        slug: `cq24-trendz-${run}`,
        ownerId,
      },
    });
    await business(wh, 'DC', 'warehouse', 'CW');
    await business(st, 'Andheri', 'store', 'CA');
    await coverOutlets(prisma, all);
    // The warehouse's own (non-brand) cotton kurta; the store has nothing.
    whItem = (
      await prisma.inventoryItem.create({
        data: {
          businessId: wh,
          name: 'Cotton kurta · M / White',
          sku,
          category: 'retail',
          kind: 'retail',
          currentStock: 10,
          minimumStock: 0,
          unit: 'piece',
          costPerUnit: 300,
          totalValue: 3000,
          baseUnit: 'pc',
          displayUnit: 'piece',
          stockBase: 10,
          avgCostBase: 300,
        },
        select: { id: true },
      })
    ).id;
  });

  afterAll(async () => {
    if (!prisma) return;
    await purgeBusinesses(prisma, all);
    expect(await rowsLeft(prisma, all)).toEqual({});
    await prisma.franchise.deleteMany({ where: { id: franchiseId } });
    await prisma.user.deleteMany({ where: { id: ownerId } });
    await prisma.$disconnect();
  });

  let id = '';
  let lineId = '';

  it('1. create warns; dispatch refuses naming the line and nothing leaves', async () => {
    const created = await transfers.create(
      wh,
      {
        fromBusinessId: wh,
        toBusinessId: st,
        lines: [{ inventoryItemId: whItem, qty: 4 }],
        idempotencyKey: `c-${run}`,
      },
      manager(ownerId),
    );
    id = created.transfer.id;
    lineId = created.transfer.lines[0].id;
    expect(created.unplaceable).toEqual([
      { lineId, name: 'Cotton kurta · M / White', sku, reason: 'missing' },
    ]);

    await expect(
      transfers.dispatch(
        wh,
        id,
        { idempotencyKey: `d-${run}` },
        manager(ownerId),
      ),
    ).rejects.toMatchObject({
      response: {
        code: 'TRANSFER_DEST_UNPLACEABLE',
        details: { canCreate: true, lines: [{ lineId, reason: 'missing' }] },
      },
    });
    const untouched = await prisma.inventoryItem.findUniqueOrThrow({
      where: { id: whItem },
      select: { stockBase: true },
    });
    expect(untouched.stockBase.toFixed(3)).toBe('10.000');
  });

  it('2. the sender confirms; the receiver is offered to create the item here', async () => {
    const sent = await transfers.dispatch(
      wh,
      id,
      { idempotencyKey: `d2-${run}`, createAtDestination: true },
      manager(ownerId),
    );
    expect(sent.transfer.status).toBe('in_transit');

    await expect(
      transfers.receive(
        st,
        id,
        { idempotencyKey: `r0-${run}`, lines: [{ lineId, qtyReceived: 4 }] },
        manager(ownerId),
      ),
    ).rejects.toMatchObject({
      response: {
        code: 'TRANSFER_LINE_NO_STOCK_LINK',
        details: { canCreate: true },
      },
    });
  });

  it('3. receiving with createMissing makes one item at the store; a retry replays', async () => {
    const body = {
      idempotencyKey: `r-${run}`,
      lines: [{ lineId, qtyReceived: 3, qtyDamaged: 1 }],
      createMissing: true,
    };
    const got = await transfers.receive(st, id, body, manager(ownerId));
    expect(got.transfer.status).toBe('received');
    expect(got.transfer.valueDamaged).toBe('300.00');
    const atStore = await prisma.inventoryItem.findMany({
      where: { businessId: st },
      select: {
        id: true,
        sku: true,
        name: true,
        stockBase: true,
        avgCostBase: true,
        kind: true,
      },
    });
    expect(atStore).toHaveLength(1);
    expect(atStore[0]).toMatchObject({
      id: got.transfer.lines[0].toItemId,
      sku,
      name: 'Cotton kurta · M / White',
      kind: 'retail',
    });
    expect(atStore[0].stockBase.toFixed(3)).toBe('3.000');
    expect(atStore[0].avgCostBase.toFixed(2)).toBe('300.00');
    // Nothing new at the warehouse: only its own kurta.
    expect(
      await prisma.inventoryItem.count({ where: { businessId: wh } }),
    ).toBe(1);

    const replay = await transfers.receive(st, id, body, manager(ownerId));
    expect(replay.idempotentReplay).toBe(true);
    expect(
      await prisma.inventoryItem.count({ where: { businessId: st } }),
    ).toBe(1);
  });
});
