/* eslint-disable @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-member-access -- service results are read loosely here */
// RX-07 vendor payments and payables against a REAL database (pos_test),
// beyond the golden-erp happy path:
//
// 1. Two payments naming the last of one bill race: the bill row lock
//    serialises them; one wins, the other is refused (no over-allocation).
// 2. Two oldest-first payments race for the same bill: both commit, the bill
//    is paid exactly its outstanding, the rest is an advance.
// 3. A same-key double tap records one payment and replays it.
// 4. Cash from the till is a `payout` in the open drawer session (its
//    expected cash goes down); with the drawer closed it is refused and
//    nothing is written.
// 5. The opening payable is paid first (oldest), then bills; the opening
//    then locks.
// 6. A debit note after the bill was paid takes it below zero: a credit,
//    not an outstanding; buckets − credits = the payable.
// 7. Another business can't read, pay against or see the statement of this
//    business's supplier and bills.
// 8. RX-07b: two voids of one payment race: one wins, the other is a 409,
//    the bill gets its amount back exactly once; a drawer payment is voided
//    into the same open session (its expected cash back), one whose session
//    has closed is refused with nothing written; another business can't
//    void it.
//
// Opt-in, and it refuses any database but pos_test:
//
//   DATABASE_URL=<pos_test url> pnpm --filter api exec jest \
//     --config ./test/jest-e2e.json test/vendor-payment.e2e-spec.ts
import { randomBytes, randomUUID } from 'crypto';

process.env.FIELD_ENCRYPTION_KEY ??= randomBytes(32).toString('hex');
process.env.BLIND_INDEX_KEY ??= randomBytes(32).toString('hex');
process.env.MAIL_DELIVERY = 'off';

import { Logger } from '@nestjs/common';
import { USER_ROLES } from '@ocopus/domain';
import { PrismaService } from 'src/modules/prisma/prisma.service';
import { PdfService } from 'src/lib/common/services/pdf.service';
import { CashDrawerService } from 'src/modules/cash-drawer';
import {
  PayablesService,
  SupplierService,
  VendorPaymentService,
} from 'src/modules/purchase-order';
import { purgeBusinesses } from './helpers/golden-cleanup';

const url = process.env.DATABASE_URL ?? '';
const enabled = /\/pos_test(\?|$)/.test(url);
const d = enabled ? describe : describe.skip;

d('vendor payments on pos_test (RX-07)', () => {
  let prisma: PrismaService;
  let payments: VendorPaymentService;
  let payables: PayablesService;
  let suppliers: SupplierService;
  const run = randomUUID().slice(0, 8);
  const ownerId = randomUUID();
  const businessId = randomUUID();
  const otherBusinessId = randomUUID();
  const MGR = { userId: ownerId, name: 'Meera', role: USER_ROLES.MANAGER };
  let supplierId = '';
  let otherSupplierId = '';
  let billNo = 0;

  /** A posted bill (intra-state, no tax) of `total`, straight into the table. */
  async function postedBill(
    total: string,
    due: string,
    sup = supplierId,
  ): Promise<string> {
    const id = randomUUID();
    billNo += 1;
    await prisma.purchaseBill.create({
      data: {
        id,
        businessId,
        number: billNo,
        supplierId: sup,
        supplierInvoiceNo: `INV-${run}-${billNo}`,
        supplierInvoiceKey: `INV-${run}-${billNo}`,
        supplierInvoiceDate: new Date(`${due}T00:00:00Z`),
        financialYear: '2026-27',
        dueDate: new Date(`${due}T00:00:00Z`),
        status: 'posted',
        matchStatus: 'matched',
        taxableAmount: total,
        totalAmount: total,
        grnValue: total,
        postedAt: new Date(),
        createdBy: ownerId,
      },
    });
    return id;
  }

  const paidOf = async (billId: string) =>
    (
      await prisma.purchaseBill.findFirstOrThrow({
        where: { id: billId, businessId },
        select: { paidAmount: true },
      })
    ).paidAmount.toFixed(2);

  beforeAll(async () => {
    Logger.overrideLogger(['error']);
    prisma = new PrismaService();
    await prisma.$connect();
    await prisma.user.create({
      data: {
        id: ownerId,
        email: `vendor-pay-${run}@example.test`,
        name: 'Pay Owner',
      },
    });
    for (const [id, name] of [
      [businessId, 'Payables'],
      [otherBusinessId, 'Other'],
    ]) {
      await prisma.business.create({
        data: {
          id,
          name: `${name} ${run}`,
          slug: `${name.toLowerCase()}-${run}`,
          type: 'retail',
          timezone: 'Asia/Kolkata',
          currency: 'INR',
          ownerId,
          address: { country: 'IN', state: 'Maharashtra' },
          contact: {},
          businessInfo: {},
          enabledFeatures: ['inventory'],
          settings: {},
        } as never,
      });
    }
    suppliers = new SupplierService(prisma);
    supplierId = (
      await suppliers.create(
        businessId,
        {
          name: `Cotton Mills ${run}`,
          creditDays: 30,
          openingBalance: 5000,
          openingBalanceOn: '2026-04-01',
        } as never,
        MGR,
      )
    ).id;
    otherSupplierId = (
      await suppliers.create(
        otherBusinessId,
        { name: `Elsewhere ${run}` } as never,
        MGR,
      )
    ).id;
    payments = new VendorPaymentService(prisma, new CashDrawerService(prisma));
    payables = new PayablesService(prisma, new PdfService(), {
      send: async () => undefined,
    } as never);
  });

  afterAll(async () => {
    if (!prisma) return;
    await purgeBusinesses(prisma, [businessId, otherBusinessId]);
    await prisma.user.deleteMany({ where: { id: ownerId } });
    await prisma.$disconnect();
  });

  it('5. the opening payable is paid first (oldest), then bills; the opening then locks', async () => {
    const billId = await postedBill('3000.00', '2026-09-01');
    const { payment } = await payments.create(
      businessId,
      { supplierId, amount: 6000, method: 'bank_transfer' },
      MGR,
    );
    expect(
      payment.allocations.map((a) => [a.target, a.billId, a.amount]),
    ).toEqual([
      ['opening', null, '5000.00'],
      ['bill', billId, '1000.00'],
    ]);
    const sup = await prisma.supplier.findFirstOrThrow({
      where: { id: supplierId, businessId },
      select: { openingPaid: true },
    });
    expect(sup.openingPaid.toFixed(2)).toBe('5000.00');
    await expect(
      suppliers.update(businessId, supplierId, { openingBalance: 4000 }, MGR),
    ).rejects.toMatchObject({ response: { code: 'PAYABLE_OPENING_LOCKED' } });
    // Paying the opening twice is refused by name.
    await expect(
      payments.create(
        businessId,
        {
          supplierId,
          amount: 1,
          method: 'upi',
          allocations: [{ target: 'opening', amount: 1 }],
        },
        MGR,
      ),
    ).rejects.toMatchObject({
      response: {
        code: 'VENDOR_PAYMENT_ALLOCATION_INVALID',
        details: { reason: 'no_opening' },
      },
    });
    // Settle the rest so later tests start clean.
    await payments.create(
      businessId,
      {
        supplierId,
        amount: 2000,
        method: 'upi',
        allocations: [{ target: 'bill', billId, amount: 2000 }],
      },
      MGR,
    );
    expect(await paidOf(billId)).toBe('3000.00');
  });

  it('1. two payments naming the last of one bill: one wins, one is refused', async () => {
    const billId = await postedBill('150.00', '2026-10-01');
    const body = () => ({
      supplierId,
      amount: 100,
      method: 'upi' as const,
      allocations: [{ target: 'bill' as const, billId, amount: 100 }],
    });
    const results = await Promise.allSettled([
      payments.create(businessId, body(), MGR),
      payments.create(businessId, body(), MGR),
    ]);
    const ok = results.filter((r) => r.status === 'fulfilled');
    const bad = results.filter(
      (r): r is PromiseRejectedResult => r.status === 'rejected',
    );
    expect(ok).toHaveLength(1);
    expect(bad).toHaveLength(1);
    expect(bad[0].reason.response).toMatchObject({
      code: 'VENDOR_PAYMENT_OVER_ALLOCATED',
      details: { outstanding: '50.00' },
    });
    expect(await paidOf(billId)).toBe('100.00');
    // Clear it for the next race.
    await payments.create(
      businessId,
      {
        supplierId,
        amount: 50,
        method: 'upi',
        allocations: [{ target: 'bill', billId, amount: 50 }],
      },
      MGR,
    );
  });

  it('2. two oldest-first payments race: the bill gets exactly its outstanding, the rest is an advance', async () => {
    const billId = await postedBill('150.00', '2026-10-02');
    const results = await Promise.all([
      payments.create(
        businessId,
        { supplierId, amount: 100, method: 'upi' },
        MGR,
      ),
      payments.create(
        businessId,
        { supplierId, amount: 100, method: 'upi' },
        MGR,
      ),
    ]);
    expect(await paidOf(billId)).toBe('150.00');
    const advances = results.map((r) => r.payment.unallocatedAmount).sort();
    expect(advances).toEqual(['0.00', '50.00']);
    // Use up the advance on a new bill (applied later).
    const next = await postedBill('80.00', '2026-10-03');
    const withAdvance = results.find(
      (r) => r.payment.unallocatedAmount === '50.00',
    )!;
    const applied = await payments.apply(
      businessId,
      withAdvance.payment.id,
      {},
      MGR,
    );
    expect(applied.payment.unallocatedAmount).toBe('0.00');
    expect(await paidOf(next)).toBe('50.00');
    await payments.create(
      businessId,
      { supplierId, amount: 30, method: 'upi' },
      MGR,
    );
    expect(await paidOf(next)).toBe('80.00');
  });

  it('2b. applying an advance and an oldest-first payment race: the bill gets exactly its outstanding', async () => {
    const { payment: adv } = await payments.create(
      businessId,
      { supplierId, amount: 70, method: 'upi', allocations: [] },
      MGR,
    );
    const list = await payments.list(businessId, {
      supplierId,
      advance: true,
      limit: 50,
      offset: 0,
    });
    expect(list.payments.map((p) => p.id)).toEqual([adv.id]);
    const billId = await postedBill('100.00', '2026-10-04');
    const [applied, paid] = await Promise.all([
      payments.apply(businessId, adv.id, {}, MGR),
      payments.create(
        businessId,
        { supplierId, amount: 70, method: 'upi' },
        MGR,
      ),
    ]);
    expect(await paidOf(billId)).toBe('100.00');
    // 70 + 70 offered for 100 owed: 40 is left as an advance, on one of them.
    const left = [
      applied.payment.unallocatedAmount,
      paid.payment.unallocatedAmount,
    ].sort();
    expect(left).toEqual(['0.00', '40.00']);
    // Use up what is left so later tests start clean.
    const rest = await postedBill('40.00', '2026-10-04');
    const holder =
      applied.payment.unallocatedAmount === '40.00' ? applied : paid;
    await payments.apply(businessId, holder.payment.id, {}, MGR);
    expect(await paidOf(rest)).toBe('40.00');
  });

  it('2c. an opening edit and a payment race: the edit is refused or the payment sees it', async () => {
    const sup = (
      await suppliers.create(
        businessId,
        {
          name: `Race Mills ${run}`,
          openingBalance: 1000,
          openingBalanceOn: '2026-04-01',
        } as never,
        MGR,
      )
    ).id;
    const [edit, pay] = await Promise.allSettled([
      suppliers.update(businessId, sup, { openingBalance: 1500 }, MGR),
      payments.create(
        businessId,
        { supplierId: sup, amount: 1200, method: 'upi' },
        MGR,
      ),
    ]);
    expect(pay.status).toBe('fulfilled');
    const row = await prisma.supplier.findFirstOrThrow({
      where: { id: sup, businessId },
      select: { openingBalance: true, openingPaid: true },
    });
    if (edit.status === 'rejected') {
      expect(edit.reason.response.code).toBe('PAYABLE_OPENING_LOCKED');
      expect(row.openingBalance.toFixed(2)).toBe('1000.00');
      expect(row.openingPaid.toFixed(2)).toBe('1000.00');
    } else {
      expect(row.openingBalance.toFixed(2)).toBe('1500.00');
      expect(row.openingPaid.toFixed(2)).toBe('1200.00');
    }
  });

  it('3. a same-key double tap records one payment', async () => {
    const body = {
      supplierId,
      amount: 10,
      method: 'upi' as const,
      allocations: [],
      idempotencyKey: `vp-${run}-tap`,
    };
    const [a, b] = await Promise.all([
      payments.create(businessId, body, MGR),
      payments.create(businessId, body, MGR),
    ]);
    expect(a.payment.id).toBe(b.payment.id);
    expect(
      [a.idempotentReplay, b.idempotentReplay].filter(Boolean),
    ).toHaveLength(1);
    expect(
      await prisma.vendorPayment.count({
        where: { businessId, idempotencyKey: body.idempotencyKey },
      }),
    ).toBe(1);
  });

  it('4. cash from the till is a payout in the open drawer; with the drawer closed it is refused', async () => {
    const drawers = new CashDrawerService(prisma);
    const session = await prisma.cashDrawerSession.create({
      data: { businessId, openedById: ownerId, openingAmount: 2000 },
    });
    const { payment } = await payments.create(
      businessId,
      {
        supplierId,
        amount: 750.5,
        method: 'cash',
        paidFrom: 'cash_drawer',
        allocations: [],
      },
      MGR,
    );
    const row = await prisma.cashDrawerSession.findFirstOrThrow({
      where: { id: session.id, businessId },
    });
    expect(row.cashOut).toEqual([
      expect.objectContaining({
        type: 'payout',
        amount: 750.5,
        vendorPaymentId: payment.id,
      }),
    ]);
    // The drawer expects 2,000 − 750.50 at close; the payout is a movement.
    const current = (await drawers.getCurrentSession(businessId)) as any;
    expect(current.session.totals).toMatchObject({
      payoutsCount: 1,
      payoutsTotal: 750.5,
      expectedAmount: 1249.5,
    });
    const stored = await prisma.vendorPayment.findFirstOrThrow({
      where: { id: payment.id, businessId },
      select: { drawerSessionId: true },
    });
    expect(stored.drawerSessionId).toBe(session.id);
    await prisma.cashDrawerSession.update({
      where: { id: session.id },
      data: { status: 'closed', closedAt: new Date() },
    });
    const before = await prisma.vendorPayment.count({ where: { businessId } });
    await expect(
      payments.create(
        businessId,
        {
          supplierId,
          amount: 10,
          method: 'cash',
          paidFrom: 'cash_drawer',
          allocations: [],
        },
        MGR,
      ),
    ).rejects.toMatchObject({
      response: { code: 'VENDOR_PAYMENT_DRAWER_CLOSED' },
    });
    expect(await prisma.vendorPayment.count({ where: { businessId } })).toBe(
      before,
    );
    // The CHECK holds the drawer link to the money account.
    await expect(
      prisma.$executeRaw`UPDATE "vendor_payments" SET "drawer_session_id" = NULL WHERE "id" = ${payment.id}`,
    ).rejects.toThrow(/vendor_payments_method_check/);
  });

  it('6. a debit note after payment takes the bill below zero: a credit; buckets − credits = payable', async () => {
    const billId = await postedBill('500.00', '2026-10-05');
    await payments.create(
      businessId,
      {
        supplierId,
        amount: 500,
        method: 'upi',
        allocations: [{ target: 'bill', billId, amount: 500 }],
      },
      MGR,
    );
    await prisma.purchaseReturn.create({
      data: {
        businessId,
        supplierId,
        kind: 'bill',
        billId,
        debitNoteNumber: `INV2627/D${run}`,
        debitNoteFinancialYear: '2026-27',
        debitNoteDate: new Date('2026-10-06T00:00:00Z'),
        reasonCode: 'defective',
        againstInvoiceNo: 'x',
        taxableAmount: 200,
        totalAmount: 200,
        stockValue: 200,
        createdBy: ownerId,
      },
    });
    const detail = await payables.supplierDetail(businessId, supplierId);
    const item = detail.openItems.find((i) => i.billId === billId)!;
    expect(item.outstanding).toBe('-200.00');
    const p = detail.payable;
    const buckets = Object.values(p.ageing).reduce(
      (s, v) => s + Math.round(Number(v) * 100),
      0,
    );
    expect(buckets - Math.round(Number(p.credit) * 100)).toBe(
      Math.round(Number(p.balance) * 100),
    );
    // Advances so far: 10 (tap) + 750.50 (drawer) = 760.50; plus 200 credit.
    expect(p.credit).toBe('960.50');
    expect(p.balance).toBe('-960.50');
    const st = await payables.statement(businessId, supplierId, {});
    expect(st.closing).toBe(p.balance);
    expect(st.rows[0]).toMatchObject({ kind: 'opening', credit: '5000.00' });
    await expect(
      payments.create(
        businessId,
        {
          supplierId,
          amount: 1,
          method: 'upi',
          allocations: [{ target: 'bill', billId, amount: 1 }],
        },
        MGR,
      ),
    ).rejects.toMatchObject({
      response: {
        code: 'VENDOR_PAYMENT_OVER_ALLOCATED',
        details: { outstanding: '0.00' },
      },
    });
  });

  it('7. another business can’t read, pay against or see this supplier’s payables', async () => {
    const mine = await prisma.vendorPayment.findFirstOrThrow({
      where: { businessId },
      select: { id: true },
    });
    const billId = await postedBill('10.00', '2026-10-07');
    await expect(
      payments.findById(otherBusinessId, mine.id),
    ).rejects.toMatchObject({ response: { code: 'VENDOR_PAYMENT_NOT_FOUND' } });
    await expect(
      payments.apply(otherBusinessId, mine.id, {}, MGR),
    ).rejects.toMatchObject({ response: { code: 'VENDOR_PAYMENT_NOT_FOUND' } });
    // Our supplier from the other business; their supplier with our bill.
    await expect(
      payments.create(
        otherBusinessId,
        { supplierId, amount: 1, method: 'upi' },
        MGR,
      ),
    ).rejects.toMatchObject({ response: { code: 'SUPPLIER_INVALID' } });
    await expect(
      payments.create(
        otherBusinessId,
        {
          supplierId: otherSupplierId,
          amount: 10,
          method: 'upi',
          allocations: [{ target: 'bill', billId, amount: 10 }],
        },
        MGR,
      ),
    ).rejects.toMatchObject({
      response: {
        code: 'VENDOR_PAYMENT_ALLOCATION_INVALID',
        details: { reason: 'bill' },
      },
    });
    expect(await paidOf(billId)).toBe('0.00');
    const list = await payments.list(otherBusinessId, { limit: 50, offset: 0 });
    expect(list.total).toBe(0);
    await expect(
      payables.supplierDetail(otherBusinessId, supplierId),
    ).rejects.toMatchObject({ response: { code: 'SUPPLIER_INVALID' } });
    await expect(
      payables.statement(otherBusinessId, supplierId, {}),
    ).rejects.toMatchObject({ response: { code: 'SUPPLIER_INVALID' } });
    const theirs = await payables.list(otherBusinessId, {
      limit: 50,
      offset: 0,
    });
    expect(theirs.suppliers.map((s) => s.supplier.id)).not.toContain(
      supplierId,
    );
  });

  it('8. RX-07b voids: a race voids once; a drawer payment goes back into its open session; a closed one is refused', async () => {
    const billId = await postedBill('400.00', '2026-10-08');
    const { payment } = await payments.create(
      businessId,
      {
        supplierId,
        amount: 400,
        method: 'upi',
        allocations: [{ target: 'bill', billId, amount: 400 }],
      },
      MGR,
    );
    expect(await paidOf(billId)).toBe('400.00');
    await expect(
      payments.voidPayment(otherBusinessId, payment.id, 'x', MGR),
    ).rejects.toMatchObject({ response: { code: 'VENDOR_PAYMENT_NOT_FOUND' } });
    const results = await Promise.allSettled([
      payments.voidPayment(businessId, payment.id, 'Duplicate', MGR),
      payments.voidPayment(businessId, payment.id, 'Duplicate', MGR),
    ]);
    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    const lost = results.find((r) => r.status === 'rejected') as any;
    expect(lost.reason.response.code).toBe('VENDOR_PAYMENT_ALREADY_VOIDED');
    expect(await paidOf(billId)).toBe('0.00');
    expect(
      await prisma.accountingOutbox.count({
        where: { businessId, docType: 'vendor_payment', docId: payment.id },
      }),
    ).toBe(2);

    // The drawer payment from test 4 went into a session that has closed.
    const closedOne = await prisma.vendorPayment.findFirstOrThrow({
      where: { businessId, paidFrom: 'cash_drawer' },
      select: { id: true },
    });
    await expect(
      payments.voidPayment(businessId, closedOne.id, 'Mistake', MGR),
    ).rejects.toMatchObject({
      response: { code: 'VENDOR_PAYMENT_VOID_DRAWER_CLOSED' },
    });
    const still = await prisma.vendorPayment.findFirstOrThrow({
      where: { id: closedOne.id, businessId },
      select: { voidedAt: true },
    });
    expect(still.voidedAt).toBeNull();

    // A new session: pay from it, void into it; its expected cash is back.
    const drawers = new CashDrawerService(prisma);
    const session = await prisma.cashDrawerSession.create({
      data: { businessId, openedById: ownerId, openingAmount: 1000 },
    });
    const bill2 = await postedBill('300.00', '2026-10-09');
    const cash = await payments.create(
      businessId,
      {
        supplierId,
        amount: 300,
        method: 'cash',
        paidFrom: 'cash_drawer',
        allocations: [{ target: 'bill', billId: bill2, amount: 300 }],
      },
      MGR,
    );
    await payments.voidPayment(
      businessId,
      cash.payment.id,
      'Paid by bank instead',
      MGR,
    );
    expect(await paidOf(bill2)).toBe('0.00');
    const row = await prisma.cashDrawerSession.findFirstOrThrow({
      where: { id: session.id, businessId },
    });
    expect(row.cashIn).toEqual([
      expect.objectContaining({
        type: 'adjustment',
        amount: 300,
        vendorPaymentId: cash.payment.id,
      }),
    ]);
    const current = (await drawers.getCurrentSession(businessId)) as any;
    expect(current.session.totals.expectedAmount).toBe(1000);
    await prisma.cashDrawerSession.update({
      where: { id: session.id },
      data: { status: 'closed', closedAt: new Date() },
    });
  });
});
