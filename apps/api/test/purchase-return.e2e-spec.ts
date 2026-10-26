/* eslint-disable @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-member-access -- service results are read loosely here */
// RX-06 purchase returns / debit notes against a REAL database (pos_test),
// beyond the golden-erp happy path:
//
// 1. An out-of-state supplier's bill that charged for a damaged piece (held
//    qty_over, released by the owner): the damaged piece goes back with an
//    IGST debit note, moving no stock (its value reverses the variance
//    account); a second damaged return is refused.
// 2. Two returns racing for the last pieces of one bill line: the row locks
//    serialise them; exactly one wins, the other is refused, and the loser
//    took no debit note number (the series stays gap-free).
// 3. A line whose ITC was blocked: the note carries the tax but reverses no
//    ITC.
// 4. Another business can't see or return against this business's bill.
//
// Opt-in, and it refuses any database but pos_test:
//
//   DATABASE_URL=<pos_test url> pnpm --filter api exec jest \
//     --config ./test/jest-e2e.json test/purchase-return.e2e-spec.ts
import { randomBytes, randomUUID } from 'crypto';

process.env.FIELD_ENCRYPTION_KEY ??= randomBytes(32).toString('hex');
process.env.BLIND_INDEX_KEY ??= randomBytes(32).toString('hex');
process.env.MAIL_DELIVERY = 'off';

import { Logger } from '@nestjs/common';
import { USER_ROLES } from '@ocopus/domain';
import { PrismaService } from 'src/modules/prisma/prisma.service';
import { PdfService } from 'src/lib/common/services/pdf.service';
import { StockAvailabilityService } from 'src/modules/inventory';
import {
  GoodsReceiptService,
  PurchaseBillService,
  PurchaseReturnService,
  SupplierService,
} from 'src/modules/purchase-order';
import { purgeBusinesses } from './helpers/golden-cleanup';

const url = process.env.DATABASE_URL ?? '';
const enabled = /\/pos_test(\?|$)/.test(url);
const d = enabled ? describe : describe.skip;

d('purchase returns on pos_test (RX-06)', () => {
  let prisma: PrismaService;
  let grn: GoodsReceiptService;
  let bills: PurchaseBillService;
  let returns: PurchaseReturnService;
  const run = randomUUID().slice(0, 8);
  const ownerId = randomUUID();
  const businessId = randomUUID();
  const otherBusinessId = randomUUID();
  const MGR = { userId: ownerId, name: 'Meera', role: USER_ROLES.MANAGER };
  const OWNER = {
    userId: ownerId,
    name: 'Omkar',
    role: USER_ROLES.RESTAURANT_OWNER,
  };
  const itemId = randomUUID();
  let gujarat = '';
  let damagedBillId = '';
  let damagedBillLineId = '';
  let firstReturnId = '';

  const item = () =>
    prisma.inventoryItem.findFirstOrThrow({
      where: { id: itemId, businessId },
      select: { avgCostBase: true, stockBase: true },
    });

  const business = (id: string, name: string) =>
    prisma.business.create({
      data: {
        id,
        name: `${name} ${run}`,
        slug: `${name.toLowerCase()}-${run}`,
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

  beforeAll(async () => {
    Logger.overrideLogger(['error']);
    prisma = new PrismaService();
    await prisma.$connect();
    await prisma.user.create({
      data: {
        id: ownerId,
        email: `pret-${run}@example.test`,
        name: 'Return Owner',
      },
    });
    await business(businessId, 'Returns');
    await business(otherBusinessId, 'Elsewhere');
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
    gujarat = (
      await suppliers.create(
        businessId,
        { name: `Surat Mills ${run}`, taxId: '24AAACC1206D1ZM' } as never,
        MGR,
      )
    ).id;
    const availability = new StockAvailabilityService(prisma as never);
    const events = { emit: () => true } as never;
    grn = new GoodsReceiptService(prisma, availability, events, suppliers);
    bills = new PurchaseBillService(prisma);
    returns = new PurchaseReturnService(
      prisma,
      availability,
      events,
      new PdfService(),
    );
  });

  afterAll(async () => {
    if (!prisma) return;
    await purgeBusinesses(prisma, [businessId, otherBusinessId]);
    await prisma.user.deleteMany({ where: { id: ownerId } });
    await prisma.$disconnect();
  });

  it('1. a damaged piece the bill charged for goes back on an IGST note, moving no stock', async () => {
    // 10 good + 1 damaged at 500; the supplier bills all 11.
    const { receipt } = await grn.createDirect(
      businessId,
      {
        supplierId: gujarat,
        lines: [
          {
            inventoryItemId: itemId,
            quantity: 10,
            damagedQuantity: 1,
            unitCost: 500,
          },
        ],
      },
      MGR,
    );
    const { bill: held } = await bills.create(
      businessId,
      {
        supplierId: gujarat,
        supplierInvoiceNo: `SM/${run}/1`,
        supplierInvoiceDate: '2026-10-10',
        lines: [
          {
            kind: 'goods',
            receiptLineId: receipt.lines[0].id,
            quantity: 11,
            unitPrice: 500,
          },
        ],
      },
      MGR,
    );
    expect(held).toMatchObject({ status: 'held' });
    const { bill } = await bills.release(
      businessId,
      held.id,
      'The damaged piece goes back on a debit note',
      OWNER,
    );
    expect(bill).toMatchObject({
      status: 'posted',
      igstAmount: '275.00',
      varianceAccountAmount: '500.00',
    });
    damagedBillId = bill.id;
    const r = await returns.returnable(businessId, { billId: bill.id });
    const l = r.bills[0].lines[0];
    damagedBillLineId = l.billLineId;
    expect(l).toMatchObject({
      returnableStock: '10.000',
      returnableDamaged: '1.000',
    });
    const before = await item();
    const { purchaseReturn: dn } = await returns.create(
      businessId,
      {
        supplierId: gujarat,
        billId: bill.id,
        reasonCode: 'damaged',
        lines: [
          { billLineId: damagedBillLineId, source: 'damaged', quantity: 1 },
        ],
      },
      MGR,
    );
    firstReturnId = dn.id;
    expect(dn).toMatchObject({
      debitNoteNumber: 'INV2627/D000001',
      supplyType: 'inter',
      taxableAmount: '500.00',
      igstAmount: '25.00',
      cgstAmount: '0.00',
      totalAmount: '525.00',
      itcReversalIgst: '25.00',
      stockValue: '0.00',
      varianceAccountAmount: '500.00',
    });
    const after = await item();
    expect(after.stockBase.toFixed(3)).toBe(before.stockBase.toFixed(3));
    expect(
      await prisma.stockTransaction.count({
        where: { businessId, kind: 'purchase_return' },
      }),
    ).toBe(0);
    const rl = await prisma.purchaseReceiptLine.findFirstOrThrow({
      where: { businessId, id: receipt.lines[0].id },
      select: { returnedDamagedQty: true },
    });
    expect(rl.returnedDamagedQty.toFixed(3)).toBe('1.000');
    await expect(
      returns.create(
        businessId,
        {
          supplierId: gujarat,
          billId: bill.id,
          reasonCode: 'damaged',
          lines: [
            { billLineId: damagedBillLineId, source: 'damaged', quantity: 1 },
          ],
        },
        MGR,
      ),
    ).rejects.toMatchObject({
      response: { code: 'PURCHASE_RETURN_QTY_EXCEEDED' },
    });
  });

  it('2. two returns racing for the last pieces: one wins, the loser takes no number', async () => {
    // 8 of the 10 good pieces go back first, leaving 2.
    const first = await returns.create(
      businessId,
      {
        supplierId: gujarat,
        billId: damagedBillId,
        reasonCode: 'quality',
        lines: [{ billLineId: damagedBillLineId, quantity: 8 }],
      },
      MGR,
    );
    expect(first.purchaseReturn.debitNoteNumber).toBe('INV2627/D000002');
    const race = () =>
      returns.create(
        businessId,
        {
          supplierId: gujarat,
          billId: damagedBillId,
          reasonCode: 'quality',
          lines: [{ billLineId: damagedBillLineId, quantity: 2 }],
        },
        MGR,
      );
    const results = await Promise.allSettled([race(), race()]);
    const won = results.filter((x) => x.status === 'fulfilled');
    const lost = results.filter((x) => x.status === 'rejected');
    expect(won).toHaveLength(1);
    expect(lost).toHaveLength(1);
    expect((lost[0] as PromiseRejectedResult).reason).toMatchObject({
      response: { code: 'PURCHASE_RETURN_QTY_EXCEEDED' },
    });
    expect(
      (won[0] as PromiseFulfilledResult<any>).value.purchaseReturn
        .debitNoteNumber,
    ).toBe('INV2627/D000003');
    const line = await prisma.purchaseBillLine.findFirstOrThrow({
      where: { businessId, id: damagedBillLineId },
    });
    // All 11 billed pieces are back; the line's taxable and IGST sum exactly.
    expect([
      line.returnedStockQty.toFixed(3),
      line.returnedDamagedQty.toFixed(3),
      line.returnedTaxable.toFixed(2),
      line.returnedIgst.toFixed(2),
    ]).toEqual(['10.000', '1.000', '5500.00', '275.00']);
    expect((await item()).stockBase.toFixed(3)).toBe('0.000');
    const counter = await prisma.gstNoteCounter.findFirstOrThrow({
      where: { businessId, kind: 'debit_note' },
    });
    expect(counter.lastNumber).toBe(3);
  });

  it('3. a line whose ITC was blocked reverses none', async () => {
    const { receipt } = await grn.createDirect(
      businessId,
      {
        supplierId: gujarat,
        lines: [{ inventoryItemId: itemId, quantity: 4, unitCost: 500 }],
      },
      MGR,
    );
    const { bill } = await bills.create(
      businessId,
      {
        supplierId: gujarat,
        supplierInvoiceNo: `SM/${run}/2`,
        supplierInvoiceDate: '2026-10-12',
        lines: [
          {
            kind: 'goods',
            receiptLineId: receipt.lines[0].id,
            quantity: 4,
            unitPrice: 500,
            itcEligible: false,
            itcBlockReason: 's17_5_personal_use',
          },
        ],
      },
      MGR,
    );
    expect(bill.status).toBe('posted');
    const r = await returns.returnable(businessId, { receiptId: receipt.id });
    const { purchaseReturn: dn } = await returns.create(
      businessId,
      {
        supplierId: gujarat,
        billId: bill.id,
        reasonCode: 'wrong_item',
        lines: [{ billLineId: r.bills[0].lines[0].billLineId, quantity: 1 }],
      },
      MGR,
    );
    expect(dn).toMatchObject({
      igstAmount: '25.00',
      itcReversalIgst: '0.00',
      stockValue: '500.00',
    });
    expect(dn.lines[0].itcReversed).toBe(false);
    // A double tap with one key for the last 3: both answer, one is the replay.
    const tap = () =>
      returns.create(
        businessId,
        {
          supplierId: gujarat,
          billId: bill.id,
          reasonCode: 'wrong_item',
          lines: [{ billLineId: r.bills[0].lines[0].billLineId, quantity: 3 }],
          idempotencyKey: `pret-${run}-tap`,
        },
        MGR,
      );
    const taps = await Promise.allSettled([tap(), tap()]);
    expect(taps.map((t) => t.status)).toEqual(['fulfilled', 'fulfilled']);
    const values = taps.map((t) => (t as PromiseFulfilledResult<any>).value);
    expect(values.filter((v) => v.idempotentReplay)).toHaveLength(1);
    expect(values[0].purchaseReturn.id).toBe(values[1].purchaseReturn.id);
  });

  it('4. another business sees nothing of it and can’t return against it', async () => {
    // A real return of this business, read from the other one.
    await expect(
      returns.findById(otherBusinessId, firstReturnId),
    ).rejects.toMatchObject({
      response: { code: 'PURCHASE_RETURN_NOT_FOUND' },
    });
    expect(
      (await returns.returnable(otherBusinessId, { billId: damagedBillId }))
        .bills,
    ).toEqual([]);
    expect(
      (await returns.list(otherBusinessId, { limit: 50, offset: 0 })).total,
    ).toBe(0);
    await expect(
      returns.create(
        otherBusinessId,
        {
          supplierId: gujarat,
          billId: damagedBillId,
          reasonCode: 'quality',
          lines: [{ billLineId: damagedBillLineId, quantity: 1 }],
        },
        MGR,
      ),
    ).rejects.toMatchObject({ response: { code: 'SUPPLIER_INVALID' } });
    // With its own supplier, this business's bill is still not its to return.
    const theirs = (
      await new SupplierService(prisma).create(
        otherBusinessId,
        { name: `Other Mills ${run}`, taxId: '24AAACC1206D1ZM' } as never,
        MGR,
      )
    ).id;
    await expect(
      returns.create(
        otherBusinessId,
        {
          supplierId: theirs,
          billId: damagedBillId,
          reasonCode: 'quality',
          lines: [{ billLineId: damagedBillLineId, quantity: 1 }],
        },
        MGR,
      ),
    ).rejects.toMatchObject({
      response: { code: 'PURCHASE_RETURN_BILL_INVALID' },
    });
    expect(
      (await returns.list(businessId, { limit: 50, offset: 0 })).total,
    ).toBe(5);
  });
});
