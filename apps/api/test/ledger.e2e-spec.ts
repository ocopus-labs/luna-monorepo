/* eslint-disable @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-member-access -- service results are read loosely here */
// RX-28 books on pos_test: real order, payment, return, exchange, UPI
// dispute and expense services write documents; the ledger projector turns
// their outbox rows into journal entries.
//
// 1. A split-tender sale (5 % kurta + 12 % bag; HSN 4202 so the TAX-1
//    apparel slab doesn't re-rate it), a cash line return, an
//    exchange for credit spent on a new sale, a UPI that never arrived
//    (disputed: the invoice stands, Debtors holds it), an owner's expense.
// 2. Every lane E outbox row is projected; the trial balance balances per
//    currency; net sales / output tax equal the invoices less the credit
//    notes the GST return reads; Return Credit nets to zero; the disputed
//    sale leaves exactly its total in Debtors on its customer.
// 3. Re-projection is a no-op (deterministic); a second business sees none
//    of it.
// 4. An edited expense in a closed period: the old entry is reversed and
//    the new one posted on the first open day (document date kept); once
//    paid, the payable entry is reversed and the bank pays it.
// 5. The database refuses an UPDATE of a posted line and an unbalanced
//    entry.
//
//   DATABASE_URL=<pos_test url> pnpm --filter api exec jest \
//     --config ./test/jest-e2e.json test/ledger.e2e-spec.ts
import { randomBytes, randomUUID } from 'crypto';

process.env.FIELD_ENCRYPTION_KEY ??= randomBytes(32).toString('hex');
process.env.BLIND_INDEX_KEY ??= randomBytes(32).toString('hex');
process.env.MAIL_DELIVERY = 'off';

import { Logger } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from 'src/modules/prisma/prisma.service';
import { recordMenuRevision } from 'src/lib/sync/price-book';
import { orderQuotaHintOf, resolveEntitlement } from 'src/lib/billing';
import { formatDateOnlyInTz } from 'src/lib/common/utils/date.util';
import { buildEncryptedCustomerPii } from 'src/lib/crypto';
import { touchAccounting } from 'src/lib/accounting';
import { postMovements } from 'src/modules/inventory';
import { ReturnsService } from 'src/modules/returns/returns.service';
import { ExpenseService } from 'src/modules/expense';
import { orderTaxableValue, orderTax } from 'src/modules/tax';
import {
  LedgerProjector,
  LedgerService,
  shiftDateKey,
} from 'src/modules/ledger';
import { seedCatalogFromBlob } from './helpers/seed-catalog';
import { goldenServices, type GoldenServices } from './helpers/golden-services';
import { purgeBusinesses, rowsLeft } from './helpers/golden-cleanup';

const url = process.env.DATABASE_URL ?? '';
const enabled = /\/pos_test(\?|$)/.test(url);
const d = enabled ? describe : describe.skip;

const TZ = 'Asia/Kolkata';
const MENU = {
  categories: [
    { id: 'c-wear', name: 'Wear', requiresKitchen: false, isActive: true },
  ],
  items: [
    {
      id: 'm-kurta',
      categoryId: 'c-wear',
      name: 'Kurta',
      price: 1000,
      taxCode: '6205',
      customTaxRate: 5,
      isAvailable: true,
    },
    {
      id: 'm-jacket',
      categoryId: 'c-wear',
      name: 'Jacket',
      price: 2000,
      taxCode: '4202',
      customTaxRate: 12,
      isAvailable: true,
    },
  ],
  modifierGroups: [],
  groups: [],
};

const n2 = (v: unknown) => Number(Number(v).toFixed(2)) + 0; // no -0

d('ledger (RX-28) on pos_test', () => {
  let prisma: PrismaService;
  let s: GoldenServices;
  let returns: ReturnsService;
  let expenses: ExpenseService;
  let projector: LedgerProjector;
  let ledger: LedgerService;
  const run = randomUUID().slice(0, 8);
  const ownerId = randomUUID();
  const businessId = randomUUID();
  const otherId = randomUUID();
  const customerId = randomUUID();
  let quota: Awaited<ReturnType<typeof orderQuotaHintOf>> = null;
  const today = formatDateOnlyInTz(new Date(), TZ);
  let expenseId = '';
  let disputedOrderId = '';

  const business = (id: string, slug: string) =>
    prisma.business.create({
      data: {
        id,
        name: `Ledger ${slug}`,
        slug,
        type: 'retail',
        timezone: TZ,
        currency: 'INR',
        ownerId,
        address: { country: 'IN', state: 'Maharashtra', city: 'Pune' },
        contact: {},
        businessInfo: {},
        enabledFeatures: ['pos', 'orders', 'menu'],
        settings: {
          // CQ-3: this books spec takes cash without running a drawer.
          cashDrawerRequired: false,
          tax: {
            enabled: true,
            regime: 'gst_india',
            regionCode: '27',
            defaultTaxRate: 5,
            invoicePrefix: 'INV',
            financialYearStart: 4,
          },
        },
      },
    });

  const sell = async (
    items: Array<{ id: string; name: string; price: number }>,
    payments: Array<Record<string, unknown>>,
    extra: Record<string, unknown> = {},
  ) => {
    const res = (await s.orders.createOrder(
      businessId,
      ownerId,
      'Owner',
      {
        orderType: 'counter',
        idempotencyKey: `ledger-${run}-${randomUUID().slice(0, 8)}`,
        items: items.map((i) => ({
          menuItemId: i.id,
          name: i.name,
          quantity: 1,
          basePrice: i.price,
        })),
        ...(payments.length && { settle: { payments } }),
        ...extra,
      } as never,
      { actorRole: 'restaurant_owner', quota },
    )) as any;
    return prisma.order.findFirstOrThrow({
      where: { id: res.order.id, businessId },
    });
  };
  const KURTA = { id: 'm-kurta', name: 'Kurta', price: 1000 };
  const JACKET = { id: 'm-jacket', name: 'Jacket', price: 2000 };
  const lineOf = (order: { items: unknown }, menuItemId: string) =>
    (order.items as Array<{ id: string; menuItemId: string }>).find(
      (l) => l.menuItemId === menuItemId,
    ).id;

  const drain = async () => {
    let total = { units: 0, posted: 0, reversed: 0, failed: 0 };
    for (let i = 0; i < 20; i++) {
      const t = await projector.drain(500, {
        businessId,
        onError: (k, e) => {
          throw new Error(
            `${k}: ${e instanceof Error ? e.message : 'unknown'}`,
          );
        },
      });
      total = {
        units: total.units + t.units,
        posted: total.posted + t.posted,
        reversed: total.reversed + t.reversed,
        failed: total.failed + t.failed,
      };
      if (t.units === 0) break;
    }
    return total;
  };
  const tb = () =>
    ledger.trialBalance(businessId, { asOf: shiftDateKey(today, 5) });
  const net = (
    rows: Awaited<ReturnType<typeof tb>>['rows'],
    pred: (code: string) => boolean,
  ) =>
    n2(
      rows
        .filter((r) => pred(r.account.code))
        .reduce((sum, r) => sum + r.debit - r.credit, 0),
    );

  beforeAll(async () => {
    Logger.overrideLogger(['error']);
    prisma = new PrismaService();
    await prisma.$connect();
    s = goldenServices(prisma);
    returns = new ReturnsService(prisma, s.payments);
    expenses = new ExpenseService(prisma);
    projector = new LedgerProjector(prisma);
    ledger = new LedgerService(prisma);
    await prisma.user.create({
      data: { id: ownerId, email: `ledger-${run}@example.test`, name: 'Owner' },
    });
    await business(businessId, `ledger-${run}`);
    await business(otherId, `ledger-o-${run}`);
    await prisma.businessUser.create({
      data: { businessId, userId: ownerId, role: 'restaurant_owner' },
    });
    await prisma.customer.create({
      data: {
        id: customerId,
        businessId,
        name: `Ledger buyer ${run}`,
        createdBy: ownerId,
        ...buildEncryptedCustomerPii({ phone: '+919811100001' }),
      } as never,
    });
    const menu = await seedCatalogFromBlob(prisma, businessId, MENU);
    await recordMenuRevision(prisma, businessId, menu.revision, MENU);
    const now = new Date();
    quota = orderQuotaHintOf(
      await resolveEntitlement(prisma, businessId, now),
      now,
    );
  });

  afterAll(async () => {
    if (!prisma) return;
    await purgeBusinesses(prisma, [businessId, otherId]);
    await prisma.user.deleteMany({ where: { id: ownerId } });
    expect(await rowsLeft(prisma, [businessId, otherId])).toEqual({});
    await prisma.$disconnect();
  });

  it('1. documents: split sale, cash line return, exchange + credit spend, disputed UPI, expense', async () => {
    const sale = await sell(
      [KURTA, JACKET],
      [
        { method: 'cash', amount: 2000 },
        { method: 'upi', amount: 1290 },
      ],
    );
    expect((sale.pricing as any).total).toBe(3290);
    expect(sale.invoiceNumber).toBeTruthy();

    await returns.createReturn(
      businessId,
      ownerId,
      {
        orderId: sale.id,
        lines: [
          { orderLineId: lineOf(sale, 'm-kurta'), qty: 1, restock: false },
        ],
        refundMethod: 'cash',
        idempotencyKey: `ledger-ret-${randomUUID()}`,
      } as never,
      undefined,
      { role: 'restaurant_owner' },
    );
    const ex = (await returns.createReturn(
      businessId,
      ownerId,
      {
        orderId: sale.id,
        lines: [
          { orderLineId: lineOf(sale, 'm-jacket'), qty: 1, restock: false },
        ],
        refundMethod: 'exchange_credit',
        idempotencyKey: `ledger-ex-${randomUUID()}`,
      } as never,
      undefined,
      { role: 'restaurant_owner' },
    )) as any;
    const spend = await sell(
      [JACKET],
      [
        {
          method: 'return_credit',
          amount: 2240,
          returnCreditId: ex.salesReturn.id,
        },
      ],
    );
    expect(spend.paymentStatus).toBe('paid');

    const disputed = await sell([KURTA], [{ method: 'upi', amount: 1050 }], {
      customerId,
    });
    disputedOrderId = disputed.id;
    const upi = await prisma.payment.findFirstOrThrow({
      where: { businessId, orderId: disputed.id },
    });
    await prisma.payment.updateMany({
      where: { id: upi.id, businessId },
      data: { verification: 'unverified' },
    });
    await s.payments.disputeUpiPayment(businessId, upi.id, ownerId);

    const category = await prisma.expenseCategory.create({
      data: { businessId, name: 'Electricity', color: '#000000' },
    });
    const exp = await expenses.create(
      businessId,
      {
        categoryId: category.id,
        title: 'Power bill',
        amount: 1180,
        taxAmount: 180,
        expenseDate: today,
        paymentMethod: 'bank_transfer',
      } as never,
      ownerId,
      undefined,
      'restaurant_owner',
    );
    expenseId = exp.id;
    expect(exp.status).toBe('approved');

    const pending = await prisma.accountingOutbox.findMany({
      where: { businessId, projectedAt: null },
    });
    expect(pending.map((p) => p.docType).sort()).toEqual(
      expect.arrayContaining(['expense', 'sales_invoice']),
    );
  });

  it('2. the projector posts them all; the trial balance balances and matches the GST figures', async () => {
    const t = await drain();
    expect(t.failed).toBe(0);
    expect(t.posted).toBeGreaterThan(0);
    expect(
      await prisma.accountingOutbox.count({
        where: { businessId, projectedAt: null },
      }),
    ).toBe(0);

    const trial = await tb();
    expect(trial.balanced).toBe(true);
    expect(trial.totalDebit).toBe(trial.totalCredit);

    // Net sales and output tax = invoices − credit notes (GST return figures).
    const orders = await prisma.order.findMany({
      where: { businessId, invoicedAt: { not: null } },
      select: { pricing: true },
    });
    const refunds = await prisma.refund.findMany({
      where: { businessId, status: 'completed' },
      select: { creditNoteTaxable: true, creditNoteTax: true },
    });
    const taxable =
      orders.reduce((sum, o) => sum + Number(orderTaxableValue(o.pricing)), 0) -
      refunds.reduce((sum, r) => sum + Number(r.creditNoteTaxable ?? 0), 0);
    const tax =
      orders.reduce((sum, o) => sum + Number(orderTax(o.pricing).total), 0) -
      refunds.reduce((sum, r) => sum + Number(r.creditNoteTax ?? 0), 0);
    expect(net(trial.rows, (c) => c.startsWith('sales'))).toBe(n2(-taxable));
    expect(net(trial.rows, (c) => c.startsWith('tax.output.'))).toBe(n2(-tax));
    expect(net(trial.rows, (c) => c === 'return_credit_liability')).toBe(0);
    expect(net(trial.rows, (c) => c === 'cash')).toBe(2000 - 1050);
    // Approved, not yet paid: a payable, no money out yet.
    expect(net(trial.rows, (c) => c === 'expenses_payable')).toBe(-1180);
    expect(net(trial.rows, (c) => c === 'bank')).toBe(0);
    expect(net(trial.rows, (c) => c === 'tax.input')).toBe(180);

    // The disputed sale: its whole total is a receivable on its customer.
    const debtors = trial.rows.find((r) => r.account.code === 'debtors');
    const statement = await ledger.statement(businessId, debtors.account.id, {
      from: shiftDateKey(today, -1),
      to: shiftDateKey(today, 5),
      partyType: 'customer',
      partyId: customerId,
    });
    expect(statement.closing).toBe(1050);
    expect(net(trial.rows, (c) => c === 'debtors')).toBe(1050);

    const pl = await ledger.profitAndLoss(businessId, {
      from: today,
      to: shiftDateKey(today, 5),
    });
    expect(pl.totalExpenses).toBe(1000);
    expect(pl.totalIncome).toBe(n2(taxable));
    expect(pl.netProfit).toBe(n2(taxable - 1000));

    const book = await ledger.dayBook(businessId, {
      from: today,
      to: shiftDateKey(today, 5),
      limit: 3,
    });
    expect(book.entries).toHaveLength(3);
    expect(book.nextCursor).toBeTruthy();
    const page2 = await ledger.dayBook(businessId, {
      from: today,
      to: shiftDateKey(today, 5),
      limit: 200,
      cursor: book.nextCursor,
    });
    expect(
      page2.entries.some((e) => book.entries.some((x) => x.id === e.id)),
    ).toBe(false);
    for (const e of [...book.entries, ...page2.entries]) {
      expect(n2(e.lines.reduce((sum, l) => sum + l.debit - l.credit, 0))).toBe(
        0,
      );
      expect(e.narration).not.toMatch(/@|\d{10}/); // no contact details
    }
    const order = await prisma.journalEntry.findMany({
      where: { businessId, unitKey: `order:${disputedOrderId}` },
    });
    // The disputed payment was never posted, or was reversed.
    const payments = order.filter((e) => e.sourceType === 'sales_payment');
    expect(payments.filter((e) => e.kind === 'posting').length).toBe(
      payments.filter((e) => e.kind === 'reversal').length,
    );
  });

  it('3. re-projection is a no-op; another business sees nothing', async () => {
    const again = await projector.rebuildBusiness(businessId, { apply: true });
    expect(again).toMatchObject({ posted: 0, reversed: 0 });
    expect(again.units).toBeGreaterThan(0);
    const other = await ledger.trialBalance(otherId, {
      asOf: shiftDateKey(today, 5),
    });
    expect(other.rows).toEqual([]);
    expect(
      await prisma.journalEntry.count({ where: { businessId: otherId } }),
    ).toBe(0);
  });

  it('4. an edit in a closed period is reversed and re-posted on the first open day', async () => {
    await prisma.ledgerPeriodLock.create({
      data: {
        businessId,
        lockedThrough: new Date(`${today}T00:00:00.000Z`),
        lockedBy: ownerId,
      },
    });
    // RX-45 hard lock: the back-office edit itself is refused …
    await expect(
      expenses.update(
        businessId,
        expenseId,
        { amount: 1416, taxAmount: 216 },
        ownerId,
        undefined,
        'restaurant_owner',
      ),
    ).rejects.toMatchObject({ response: { code: 'PERIOD_CLOSED' } });
    // … but a change that still reaches the books (the till's documents,
    // a support correction) is reversed and re-posted on the first open day.
    await prisma.$transaction([
      prisma.expense.updateMany({
        where: { id: expenseId, businessId },
        data: { amount: 1416, taxAmount: 216 },
      }),
      prisma.$executeRaw`UPDATE accounting_outbox SET projected_at = NULL
        WHERE business_id = ${businessId} AND doc_type = 'expense' AND doc_id = ${expenseId}`,
    ]);
    const t = await drain();
    expect(t).toMatchObject({ posted: 1, reversed: 1, failed: 0 });
    const entries = await prisma.journalEntry.findMany({
      where: { businessId, unitKey: `expense:${expenseId}` },
      orderBy: { createdAt: 'asc' },
      select: { kind: true, entryDate: true, documentDate: true },
    });
    expect(entries.map((e) => e.kind)).toEqual([
      'posting',
      'reversal',
      'posting',
    ]);
    const tomorrow = shiftDateKey(today, 1);
    expect(
      entries.slice(1).map((e) => e.entryDate.toISOString().slice(0, 10)),
    ).toEqual([tomorrow, tomorrow]);
    expect(
      entries.map((e) => e.documentDate.toISOString().slice(0, 10)),
    ).toEqual([today, today, today]);
    const trial = await tb();
    expect(trial.balanced).toBe(true);
    expect(net(trial.rows, (c) => c === 'expenses_payable')).toBe(-1416);
    // RX-45: moving the lock back needs the reopen path's flag.
    await prisma.$transaction([
      prisma.$queryRaw`SELECT set_config('luna.ledger_reopen', 'on', true) AS on`,
      prisma.ledgerPeriodLock.delete({ where: { businessId } }),
    ]);

    // Paid: the payable entry is reversed and the bank pays it.
    await expenses.markAsPaid(businessId, expenseId, ownerId);
    expect(await drain()).toMatchObject({ posted: 1, reversed: 1, failed: 0 });
    const paid = await tb();
    expect(paid.balanced).toBe(true);
    expect(net(paid.rows, (c) => c === 'expenses_payable')).toBe(0);
    expect(net(paid.rows, (c) => c === 'bank')).toBe(-1416);
  });

  it('5. the database keeps the journal append-only and balanced', async () => {
    const line = await prisma.journalLine.findFirstOrThrow({
      where: { businessId },
    });
    await expect(
      prisma.$executeRaw`UPDATE journal_lines SET debit = debit + 1 WHERE id = ${line.id}`,
    ).rejects.toThrow(/JOURNAL_APPEND_ONLY/);
    const account = await prisma.ledgerAccount.findFirstOrThrow({
      where: { businessId, code: 'cash' },
    });
    await expect(
      prisma.$transaction(async (tx) => {
        const id = randomUUID();
        await tx.journalEntry.create({
          data: {
            id,
            businessId,
            currency: 'INR',
            entryDate: new Date(`${today}T00:00:00.000Z`),
            documentDate: new Date(`${today}T00:00:00.000Z`),
            kind: 'posting',
            sourceType: 'expense',
            sourceId: 'x',
            unitKey: 'expense:x',
            narration: 'bad',
            lines: {
              createMany: {
                data: [
                  { businessId, accountId: account.id, lineNo: 1, debit: 10 },
                ],
              },
            },
          },
        });
      }),
    ).rejects.toThrow(/JOURNAL_UNBALANCED/);
  });

  it('6. a unit that fails backs off on its outbox row and never blocks the queue', async () => {
    // Corrupt one order's stored total (₹100 off its breakdown): its
    // projection refuses to hide the gap in round off.
    await prisma.$executeRaw`
      UPDATE orders SET pricing = jsonb_set(pricing, '{total}', to_jsonb((pricing->>'total')::numeric + 100))
      WHERE id = ${disputedOrderId} AND business_id = ${businessId}`;
    await touchAccounting(prisma, {
      businessId,
      docType: 'sales_invoice',
      docIds: [disputedOrderId],
    });
    await touchAccounting(prisma, {
      businessId,
      docType: 'expense',
      docIds: [expenseId],
    });
    const errors: string[] = [];
    const t = await projector.drain(500, {
      businessId,
      onError: (_k, e) => errors.push(e instanceof Error ? e.message : ''),
    });
    expect(t.failed).toBe(1);
    expect(t.units).toBe(1); // the healthy expense unit still projected
    expect(errors[0]).toMatch(/LEDGER_ROUND_OFF_TOO_LARGE/);
    const row = await prisma.accountingOutbox.findFirstOrThrow({
      where: { businessId, docType: 'sales_invoice', docId: disputedOrderId },
    });
    expect(row.projectedAt).toBeNull();
    expect(row.attempts).toBe(1);
    expect(row.nextAttemptAt.getTime()).toBeGreaterThan(Date.now());
    expect(row.lastError).toMatch(/LEDGER_ROUND_OFF_TOO_LARGE/);
    // Backing off: the next tick doesn't pick it.
    expect(await projector.pending(500, businessId)).toEqual([]);
    expect((await tb()).balanced).toBe(true);
  });
  it('7. RX-30 reads: overview, day book by document type with links, CSV lines, period-lock history', async () => {
    const overview = await ledger.overview(businessId);
    expect(overview.currency).toBe('INR');
    expect(overview.today).toBe(today);
    expect(overview.currencies.map((c) => c.currency)).toEqual(['INR']);
    expect(overview.currencies[0].entries).toBe(
      await prisma.journalEntry.count({ where: { businessId } }),
    );
    expect((await ledger.overview(otherId)).currencies).toEqual([]);

    const range = { from: today, to: shiftDateKey(today, 5) };
    const expensesOnly = await ledger.dayBook(businessId, {
      ...range,
      sourceType: 'expense',
      limit: 200,
    });
    expect(expensesOnly.entries.length).toBeGreaterThan(0);
    for (const e of expensesOnly.entries) {
      expect(e.sourceType).toBe('expense');
      expect(e.document).toEqual({ kind: 'expense', id: expenseId });
    }
    const all = await ledger.dayBook(businessId, { ...range, limit: 200 });
    const sale = all.entries.find((e) => e.sourceType === 'sales_invoice');
    expect(sale.document).toEqual({ kind: 'order', id: sale.sourceId });

    const exp = await ledger.dayBookExport(businessId, range);
    expect(exp.currency).toBe('INR');
    expect(exp.lines.length).toBe(
      all.entries.reduce((n, e) => n + e.lines.length, 0),
    );
    expect(n2(exp.lines.reduce((sum, l) => sum + l.debit - l.credit, 0))).toBe(
      0,
    );
    // Another business's export is empty, not this one's.
    expect((await ledger.dayBookExport(otherId, range)).lines).toEqual([]);

    const yesterday = shiftDateKey(today, -1);
    await ledger.setPeriodLock(businessId, yesterday, { userId: ownerId });
    const history = await ledger.periodLockHistory(businessId);
    expect(history.changes[0]).toMatchObject({
      lockedThrough: yesterday,
      previous: null,
      byName: 'Owner',
    });
    expect((await ledger.periodLockHistory(otherId)).changes).toEqual([]);
    expect((await ledger.overview(businessId)).lockedThrough).toBe(yesterday);
  });

  it('8. RX-29: a manual stock movement and an unpaid order’s consumption reach the books; stock in hand = the stock ledger', async () => {
    const itemId = randomUUID();
    await prisma.inventoryItem.create({
      data: {
        id: itemId,
        businessId,
        name: 'Hanger',
        sku: `LE-HANGER-${itemId.slice(0, 8)}`,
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
    const [added] = await prisma.$transaction((tx) =>
      postMovements(tx, businessId, [
        {
          inventoryItemId: itemId,
          kind: 'add',
          qtyBase: new Prisma.Decimal(10),
          unitCostBase: new Prisma.Decimal(12),
          sourceType: 'manual',
          performedBy: 'Meera',
        },
      ]),
    );
    // postMovements enqueued the manual row as a `stock_movement`.
    expect(
      await prisma.accountingOutbox.count({
        where: { businessId, docType: 'stock_movement', docId: added.id },
      }),
    ).toBe(1);
    // A sale row on an order no payment or invoice touches again: only the
    // drain's recent-stock sweep arms it.
    const order = await prisma.order.findFirstOrThrow({
      where: { businessId, id: { not: disputedOrderId } },
      select: { id: true },
    });
    await prisma.$transaction((tx) =>
      postMovements(tx, businessId, [
        {
          inventoryItemId: itemId,
          kind: 'sale',
          qtyBase: new Prisma.Decimal(-3),
          sourceType: 'order_line',
          orderId: order.id,
          performedBy: 'Meera',
        },
      ]),
    );
    for (let i = 0; i < 3; i++) {
      await projector.drain(500, { businessId, onError: () => undefined });
    }
    const cogs = await prisma.journalEntry.findMany({
      where: {
        businessId,
        unitKey: `order:${order.id}`,
        narration: { startsWith: 'Cost of goods sold' },
      },
      select: {
        lines: { select: { debit: true, account: { select: { code: true } } } },
      },
    });
    expect(cogs).toHaveLength(1);
    expect(
      cogs[0].lines.find((l) => l.account.code === 'cogs')!.debit.toFixed(2),
    ).toBe('36.00');
    const rows = (await tb()).rows;
    expect((await tb()).balanced).toBe(true);
    const [{ v }] = await prisma.$queryRaw<{ v: string }[]>`
      SELECT coalesce(sum(value), 0)::text AS v FROM stock_transactions WHERE business_id = ${businessId}`;
    expect(net(rows, (c) => c === 'inventory')).toBe(n2(Number(v)));
    expect(net(rows, (c) => c === 'stock_adj.unsourced')).toBe(-120);
    // The sweep leaves an order projected after its last stock row alone
    // (no insert, no re-arm, no lock on it).
    expect(await projector.armRecentOrderStock(businessId)).toBe(0);
    const row = await prisma.accountingOutbox.findFirstOrThrow({
      where: { businessId, docType: 'sales_invoice', docId: order.id },
      select: { projectedAt: true },
    });
    expect(row.projectedAt).not.toBeNull();
  });

  let paidBody: never;
  let paidCategoryId = '';
  it('9. CQ-30: only an owner may add an expense already paid; nothing is written otherwise', async () => {
    await drain();
    const category = await prisma.expenseCategory.create({
      data: { businessId, name: `Dairy ${run}`, color: '#000000' },
    });
    const body = {
      categoryId: category.id,
      title: 'Milk',
      amount: 1200,
      expenseDate: today,
      paymentMethod: 'cash',
      paid: true,
    } as never;
    // STAFF (and a manager) can't mark paid, so can't add it paid either.
    for (const role of ['staff', 'manager']) {
      await expect(
        expenses.create(businessId, body, ownerId, undefined, role),
      ).rejects.toMatchObject({
        response: expect.objectContaining({ code: 'EXPENSE_PAID_NOT_ALLOWED' }),
      });
    }
    expect(
      await prisma.expense.count({
        where: { businessId, categoryId: category.id },
      }),
    ).toBe(0);
    paidCategoryId = category.id;
    paidBody = body;
  });

  it('10. CQ-30: an owner’s paid expense posts once, straight to cash, with the MARK_PAID audit', async () => {
    const before = await tb();
    const exp = await expenses.create(
      businessId,
      paidBody,
      ownerId,
      undefined,
      'restaurant_owner',
    );
    expect(exp.status).toBe('paid');
    const row = await prisma.expense.findFirstOrThrow({
      where: { id: exp.id, businessId },
    });
    expect(row.categoryId).toBe(paidCategoryId);
    expect(row.paidBy).toBe(ownerId);
    expect(row.approvedBy).toBe(ownerId);
    expect(row.paidAt).not.toBeNull();
    const audits = await prisma.auditLog.findMany({
      where: { businessId, resourceId: exp.id },
      orderBy: { createdAt: 'asc' },
      select: { action: true, details: true },
    });
    expect(audits.map((a) => a.action).sort()).toEqual(['CREATE', 'MARK_PAID']);
    expect(audits.find((a) => a.action === 'MARK_PAID')?.details).toEqual({
      title: 'Milk',
      amount: '1200.00',
    });

    // One entry, never through Expenses payable: nothing to reverse.
    expect(await drain()).toMatchObject({ posted: 1, reversed: 0, failed: 0 });
    const entries = await prisma.journalEntry.findMany({
      where: { businessId, unitKey: `expense:${exp.id}` },
      select: {
        lines: {
          select: {
            debit: true,
            credit: true,
            account: { select: { code: true } },
          },
        },
      },
    });
    expect(entries).toHaveLength(1);
    const codes = entries[0].lines.map((l) => l.account.code);
    expect(codes).not.toContain('expenses_payable');
    const after = await tb();
    expect(after.balanced).toBe(true);
    expect(
      n2(
        net(after.rows, (c) => c === 'cash') -
          net(before.rows, (c) => c === 'cash'),
      ),
    ).toBe(-1200);
    expect(
      n2(
        net(after.rows, (c) => c === 'expenses_payable') -
          net(before.rows, (c) => c === 'expenses_payable'),
      ),
    ).toBe(0);
  });
});
