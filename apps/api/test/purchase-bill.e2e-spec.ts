/* eslint-disable @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-member-access -- service results are read loosely here */
// RX-05 purchase bills against a REAL database (pos_test), beyond the
// golden-erp happy path:
//
// 1. An out-of-state supplier's bill is IGST; partial billing of one GRN
//    across two bills; the register CSV lists both.
// 2. Two bills racing for the same GRN line: the row lock serialises them,
//    so the second sees the first's quantity and is held (qty_over).
// 3. The same invoice number racing twice: exactly one wins, one is 409.
// 4. Cancelling a held bill gives back its quantity and its invoice number.
// 5. After part of the goods are sold, only the on-hand share of the price
//    variance revalues stock; the rest goes to the variance account.
// 6. An unregistered supplier's bill charges no GST and claims no ITC (s.16(2)(a)).
//
// Opt-in, and it refuses any database but pos_test:
//
//   DATABASE_URL=<pos_test url> pnpm --filter api exec jest \
//     --config ./test/jest-e2e.json test/purchase-bill.e2e-spec.ts
import { randomBytes, randomUUID } from 'crypto';

process.env.FIELD_ENCRYPTION_KEY ??= randomBytes(32).toString('hex');
process.env.BLIND_INDEX_KEY ??= randomBytes(32).toString('hex');
process.env.MAIL_DELIVERY = 'off';

import { Logger } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { USER_ROLES } from '@ocopus/domain';
import { PrismaService } from 'src/modules/prisma/prisma.service';
import { StockAvailabilityService, postMovements } from 'src/modules/inventory';
import {
  GoodsReceiptService,
  PurchaseBillService,
  SupplierService,
} from 'src/modules/purchase-order';
import { purgeBusinesses } from './helpers/golden-cleanup';

const url = process.env.DATABASE_URL ?? '';
const enabled = /\/pos_test(\?|$)/.test(url);
const d = enabled ? describe : describe.skip;

d('purchase bills on pos_test (RX-05)', () => {
  let prisma: PrismaService;
  let grn: GoodsReceiptService;
  let bills: PurchaseBillService;
  const run = randomUUID().slice(0, 8);
  const ownerId = randomUUID();
  const businessId = randomUUID();
  const MGR = { userId: ownerId, name: 'Meera', role: USER_ROLES.MANAGER };
  const OWNER = {
    userId: ownerId,
    name: 'Omkar',
    role: USER_ROLES.RESTAURANT_OWNER,
  };
  const itemId = randomUUID();
  let gujarat = '';
  let local = '';
  let receiptLineId = '';

  const avg = async () =>
    await prisma.inventoryItem.findFirstOrThrow({
      where: { id: itemId, businessId },
      select: { avgCostBase: true, stockBase: true },
    });

  beforeAll(async () => {
    Logger.overrideLogger(['error']);
    prisma = new PrismaService();
    await prisma.$connect();
    await prisma.user.create({
      data: {
        id: ownerId,
        email: `pbill-${run}@example.test`,
        name: 'Bill Owner',
      },
    });
    await prisma.business.create({
      data: {
        id: businessId,
        name: `Bills ${run}`,
        slug: `bills-${run}`,
        type: 'retail',
        timezone: 'Asia/Kolkata',
        currency: 'INR',
        ownerId,
        address: { country: 'IN', state: 'Maharashtra', city: 'Pune' },
        contact: {},
        businessInfo: {},
        enabledFeatures: ['pos', 'menu', 'inventory'],
        settings: {
          tax: {
            enabled: true,
            regime: 'gst_india',
            regionCode: '27',
            defaultTaxRate: 5,
          },
        },
      } as never,
    });
    await prisma.inventoryItem.create({
      data: {
        id: itemId,
        businessId,
        name: 'Shirt',
        sku: `SH-${run}`,
        category: 'retail',
        kind: 'retail',
        currentStock: 0,
        minimumStock: 0,
        unit: 'piece',
        costPerUnit: 0,
        totalValue: 0,
        baseUnit: 'pc',
        displayUnit: 'piece',
      },
    });
    const suppliers = new SupplierService(prisma);
    // Gujarat (24): out of state → IGST.
    gujarat = (
      await suppliers.create(
        businessId,
        {
          name: `Surat Mills ${run}`,
          taxId: '24AAACC1206D1ZM',
          creditDays: 15,
        } as never,
        MGR,
      )
    ).id;
    local = (
      await suppliers.create(
        businessId,
        { name: `Local Tailor ${run}`, stateCode: '27' } as never,
        MGR,
      )
    ).id;
    const availability = new StockAvailabilityService(prisma as never);
    const events = { emit: () => true } as never;
    grn = new GoodsReceiptService(prisma, availability, events, suppliers);
    bills = new PurchaseBillService(prisma);
    const { receipt } = await grn.createDirect(
      businessId,
      {
        supplierId: gujarat,
        lines: [{ inventoryItemId: itemId, quantity: 100, unitCost: 500 }],
      },
      MGR,
    );
    receiptLineId = receipt.lines[0].id;
  });

  afterAll(async () => {
    if (!prisma) return;
    await purgeBusinesses(prisma, [businessId]);
    await prisma.user.deleteMany({ where: { id: ownerId } });
    await prisma.$disconnect();
  });

  const goods = (quantity: number, unitPrice: number) => [
    { kind: 'goods' as const, receiptLineId, quantity, unitPrice },
  ];

  it('1. IGST from another state; one GRN billed in parts; the register lists both', async () => {
    const a = await bills.create(
      businessId,
      {
        supplierId: gujarat,
        supplierInvoiceNo: `SM/${run}/1`,
        supplierInvoiceDate: '2026-10-10',
        lines: goods(30, 500),
      },
      MGR,
    );
    expect(a.bill).toMatchObject({
      status: 'posted',
      supplyType: 'inter',
      igstAmount: '750.00',
      cgstAmount: '0.00',
      itcIgst: '750.00',
      totalAmount: '15750.00',
      dueDate: '2026-10-25',
    });
    const b = await bills.create(
      businessId,
      {
        supplierId: gujarat,
        supplierInvoiceNo: `SM/${run}/2`,
        supplierInvoiceDate: '2026-10-11',
        lines: goods(30, 500),
      },
      MGR,
    );
    expect(b.bill.status).toBe('posted');
    const left = await bills.billable(businessId, gujarat);
    expect(left.receipts[0].lines[0]).toMatchObject({
      billedQty: '60.000',
      unbilledQty: '40.000',
    });
    const { csv, rows } = await bills.registerCsv(
      businessId,
      { from: '2026-10-01', to: '2026-10-31' },
      OWNER,
    );
    expect(rows).toBe(2);
    expect(csv).toContain(`SM/${run}/1`);
    expect(csv).toContain('24AAACC1206D1ZM');
  });

  it('2. two bills racing for the same GRN line are serialised by the row lock', async () => {
    // 40 left: both bill 30 at once; one is matched, the other is held.
    const [x, y] = await Promise.all([
      bills.create(
        businessId,
        {
          supplierId: gujarat,
          supplierInvoiceNo: `SM/${run}/3`,
          supplierInvoiceDate: '2026-10-12',
          lines: goods(30, 500),
        },
        MGR,
      ),
      bills.create(
        businessId,
        {
          supplierId: gujarat,
          supplierInvoiceNo: `SM/${run}/4`,
          supplierInvoiceDate: '2026-10-12',
          lines: goods(30, 500),
        },
        MGR,
      ),
    ]);
    expect([x.bill.status, y.bill.status].sort()).toEqual(['held', 'posted']);
    const held = x.bill.status === 'held' ? x.bill : y.bill;
    expect(held.lines[0]).toMatchObject({
      matchStatus: 'qty_over',
      matchedQty: '10.000',
    });
    const [{ billed }] = await prisma.$queryRaw<{ billed: string }[]>`
      SELECT "billed_qty"::text AS billed FROM "purchase_receipt_lines" WHERE "id" = ${receiptLineId}`;
    expect(billed).toBe('120.000');
  });

  it('3. the same invoice number racing twice: one bill, one 409', async () => {
    const body = {
      supplierId: gujarat,
      supplierInvoiceNo: `SM/${run}/5`,
      supplierInvoiceDate: '2026-10-13',
      lines: goods(1, 500),
    };
    const results = await Promise.allSettled([
      bills.create(businessId, body, MGR),
      bills.create(businessId, body, MGR),
    ]);
    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    const rejected = results.find(
      (r) => r.status === 'rejected',
    ) as PromiseRejectedResult;
    expect(rejected.reason.response.code).toBe(
      'PURCHASE_BILL_DUPLICATE_INVOICE',
    );
  });

  it('4. cancelling a held bill gives back its quantity and its invoice number', async () => {
    // The racer from step 2 (30 billed; step 3's single piece is held too).
    const held = (
      await bills.list(businessId, { status: 'held', limit: 10, offset: 0 })
    ).bills.find((x) => x.lines[0].qty === '30.000')!;
    await expect(
      bills.cancel(businessId, held.id, 'entered twice', OWNER),
    ).resolves.toMatchObject({
      bill: { status: 'cancelled' },
    });
    const [{ billed }] = await prisma.$queryRaw<{ billed: string }[]>`
      SELECT "billed_qty"::text AS billed FROM "purchase_receipt_lines" WHERE "id" = ${receiptLineId}`;
    expect(billed).toBe('91.000');
    // The number is free again (cancelled bills don't count).
    const again = await bills.create(
      businessId,
      {
        supplierId: gujarat,
        supplierInvoiceNo: held.supplierInvoiceNo,
        supplierInvoiceDate: '2026-10-12',
        lines: goods(9, 500),
      },
      MGR,
    );
    expect(again.bill.status).toBe('posted');
    const posted = (
      await bills.list(businessId, { status: 'posted', limit: 10, offset: 0 })
    ).bills[0];
    await expect(
      bills.cancel(businessId, posted.id, undefined, OWNER),
    ).rejects.toMatchObject({
      response: { code: 'PURCHASE_BILL_NOT_HELD' },
    });
  });

  it('5. part sold: only the on-hand share of the variance revalues stock', async () => {
    const { receipt } = await grn.createDirect(
      businessId,
      {
        supplierId: local,
        lines: [{ inventoryItemId: itemId, quantity: 10, unitCost: 500 }],
      },
      MGR,
    );
    // Sell down to 4 on hand (110 received in all).
    await prisma.$transaction((tx) =>
      postMovements(tx, businessId, [
        {
          inventoryItemId: itemId,
          kind: 'remove',
          qtyBase: new Prisma.Decimal(-106),
          sourceType: 'manual',
          performedBy: 'Meera',
        },
      ]),
    );
    expect((await avg()).stockBase.toFixed(3)).toBe('4.000');
    const { bill } = await bills.create(
      businessId,
      {
        supplierId: local,
        supplierInvoiceNo: `LT/${run}/1`,
        supplierInvoiceDate: '2026-10-14',
        lines: [
          {
            kind: 'goods',
            receiptLineId: receipt.lines[0].id,
            quantity: 10,
            unitPrice: 520,
          },
        ],
      },
      OWNER,
    );
    // 10 × 20 = 200 variance; held (4 % above), released by the owner.
    expect(bill.status).toBe('held');
    const { bill: posted } = await bills.release(
      businessId,
      bill.id,
      'price list',
      OWNER,
    );
    // 4 of 10 on hand → 80 to stock, 120 to the variance account.
    expect(posted).toMatchObject({
      varianceAmount: '200.00',
      revaluedAmount: '80.00',
      varianceAccountAmount: '120.00',
    });
    expect((await avg()).avgCostBase.toFixed(6)).toBe('520.000000');
  });

  it('6. an unregistered supplier’s bill claims no input tax', async () => {
    const { bill } = await bills
      .preview(
        businessId,
        {
          supplierId: local,
          supplierInvoiceNo: `LT/${run}/2`,
          supplierInvoiceDate: '2026-10-14',
          lines: [
            { kind: 'goods', receiptLineId, quantity: 1, unitPrice: 500 },
          ],
        },
        MGR,
      )
      .then(
        () => ({ bill: null }),
        (e: { response: { details: { reason: string } } }) => ({
          bill: e.response.details.reason,
        }),
      );
    // Another supplier's receipt line is not this supplier's to bill.
    expect(bill).toBe('unknown');
    const own = await bills.billable(businessId, local);
    expect(own.receipts).toHaveLength(0);
    const p = await bills.preview(
      businessId,
      {
        supplierId: local,
        supplierInvoiceNo: `LT/${run}/1`,
        supplierInvoiceDate: '2026-10-14',
        lines: [
          {
            kind: 'goods',
            receiptLineId: (
              await prisma.purchaseReceiptLine.findFirstOrThrow({
                where: { businessId, receipt: { supplierId: local } },
              })
            ).id,
            quantity: 1,
            unitPrice: 500,
          },
        ],
      },
      MGR,
    );
    expect(p.lines[0]).toMatchObject({
      itcEligible: false,
      itcBlockReason: 'no_supplier_gstin',
      matchStatus: 'qty_over',
    });
    // A bill of supply: no GST charged (CGST s.32), nothing to claim.
    expect(p).toMatchObject({
      itcBlocked: '0.00',
      totalAmount: '500.00',
      cgstAmount: '0.00',
    });
    expect(p.duplicateOf).not.toBeNull();
  });
});
