// RX-70 estimates / quotations on pos_test, over the real Menu, Order,
// Payment and Tax services (helpers/golden-services.ts) and the estimate
// services:
//
// 1. A GST shop in Maharashtra (prices before tax) makes an estimate: two
//    shirts from the catalog (₹1,000 at 5 %) and a typed "Fitting" line
//    (₹500 at 18 %), a 10 % bill discount. The server prices it with the
//    till's engine: the estimate total equals a till quote of the same cart
//    plus the typed line; the number is EST2627/000001 (its own series).
// 2. Sharing makes a public link (only the token's hash is stored); the
//    public view shows the lines and totals, no contact details; a wrong
//    token is the one 404.
// 3. Nothing posted: making, sharing and accepting the estimate leave
//    orders, invoice numbers, stock, the sales rollup, the books, loyalty,
//    the outbox and the GST return exactly as they were.
// 4. The shirt's price goes up. The conversion preview shows the line "up"
//    and the typed line "manual"; converting with the old total is refused
//    (ESTIMATE_REPRICED), without leaving the typed line off is refused
//    (ESTIMATE_MANUAL_LINES); then it converts at today's price: a normal
//    open counter order (no invoice yet), linked both ways; a second
//    conversion is refused.
// 5. The order is paid through the normal flow: it is invoiced in the
//    invoice series (INV…, never EST…), stock moves, and the estimate stays
//    converted.
// 6. Another business can't read, share or convert these estimates.
// 7. Expiry: an estimate whose last valid day was yesterday reads as
//    expired, lists under the expired filter, and still converts.
//
// Opt-in, and it refuses any database but pos_test:
//
//   DATABASE_URL=<pos_test url> pnpm --filter api exec jest \
//     --config ./test/jest-e2e.json test/estimates.e2e-spec.ts
import { randomBytes, randomUUID } from 'crypto';

process.env.FIELD_ENCRYPTION_KEY ??= randomBytes(32).toString('hex');
process.env.BLIND_INDEX_KEY ??= randomBytes(32).toString('hex');
process.env.MAIL_DELIVERY = 'off';

import { Logger } from '@nestjs/common';
import { USER_ROLES, gstinCheckCharacter } from '@ocopus/domain';
import { PrismaService } from 'src/modules/prisma/prisma.service';
import { AuditLogService } from 'src/lib/common';
import { PdfService } from 'src/lib/common/services/pdf.service';
import { hashStatementToken } from 'src/lib/receivables';
import { recordMenuRevision } from 'src/lib/sync/price-book';
import { businessDayWindow, salesFigures } from 'src/lib/reporting';
import { Gstr1Service } from 'src/modules/tax/gstr1/gstr1.service';
import { EstimateService } from 'src/modules/estimate/estimate.service';
import { EstimateConvertService } from 'src/modules/estimate/estimate-convert.service';
import { EstimateShareService } from 'src/modules/estimate/estimate-share.service';
import { seedCatalogFromBlob } from './helpers/seed-catalog';
import { goldenServices, type GoldenServices } from './helpers/golden-services';
import { purgeBusinesses, rowsLeft } from './helpers/golden-cleanup';

const url = process.env.DATABASE_URL ?? '';
const enabled = /\/pos_test(\?|$)/.test(url);
const d = enabled ? describe : describe.skip;

const TZ = 'Asia/Kolkata';
const GSTIN = '27AAPFU0939F1Z' + gstinCheckCharacter('27AAPFU0939F1Z');
const OPEN_ALL_WEEK = Object.fromEntries(
  [
    'Monday',
    'Tuesday',
    'Wednesday',
    'Thursday',
    'Friday',
    'Saturday',
    'Sunday',
  ].map((day) => [day, { open: '00:00', close: '23:59', isClosed: false }]),
);
const SHOP_MENU = {
  categories: [
    { id: 'c-shirts', name: 'Shirts', requiresKitchen: false, isActive: true },
  ],
  items: [
    {
      id: 'm-shirt',
      categoryId: 'c-shirts',
      name: 'Linen shirt',
      price: 1000,
      taxCode: '6205',
      customTaxRate: 5,
      isAvailable: true,
    },
  ],
  modifierGroups: [],
  groups: [],
};
const today = () =>
  new Intl.DateTimeFormat('en-CA', { timeZone: TZ }).format(new Date());
const addDays = (key: string, n: number) =>
  new Date(Date.parse(`${key}T00:00:00Z`) + n * 86_400_000)
    .toISOString()
    .slice(0, 10);

d(
  'RX-70 estimates on pos_test (create → share → convert → invoice; expiry)',
  () => {
    jest.setTimeout(180_000);
    let prisma: PrismaService;
    let s: GoldenServices;
    let estimates: EstimateService;
    let converter: EstimateConvertService;
    let sharing: EstimateShareService;
    const run = randomUUID().slice(0, 8);
    const ownerId = randomUUID();
    const businessId = randomUUID();
    const stockId = randomUUID();
    const MANAGER = {
      userId: ownerId,
      name: 'Owner',
      role: USER_ROLES.RESTAURANT_OWNER,
    };
    let estimateId = '';
    let orderId = '';
    let token = '';

    const LINES = [
      { kind: 'catalog' as const, menuItemId: 'm-shirt', quantity: 2 },
      {
        kind: 'manual' as const,
        name: 'Fitting',
        quantity: 1,
        unitPrice: 500,
        taxRate: 18,
        taxCode: '9988',
      },
    ];

    /** Everything an estimate must never move. */
    async function postings() {
      const count = async (table: string, extra = '') => {
        const [{ n }] = await prisma.$queryRawUnsafe<{ n: number }[]>(
          `SELECT count(*)::int AS n FROM "${table}" WHERE business_id = $1 ${extra}`,
          businessId,
        );
        return n;
      };
      const stock = await prisma.inventoryItem.findUniqueOrThrow({
        where: { id: stockId },
        select: { currentStock: true },
      });
      const sales = await salesFigures(prisma, {
        scope: businessId,
        currency: 'INR',
        window: businessDayWindow(today(), TZ),
      });
      const gst = await new Gstr1Service(prisma, s.tax).file(
        businessId,
        ownerId,
        today().slice(0, 7),
      );
      const [{ n: outbox }] = await prisma.$queryRawUnsafe<{ n: number }[]>(
        `SELECT count(*)::int AS n FROM "outbox_events" WHERE payload->>'businessId' = $1`,
        businessId,
      );
      return {
        outbox,
        orders: await count('orders'),
        payments: await count('payments'),
        invoiceCounters: await count('invoice_counters'),
        journal: await count('journal_entries'),
        loyalty: await count('loyalty_transactions'),
        salesDaily: await count('sales_daily'),
        stockMovements: await count('stock_transactions'),
        stock: Number(stock.currentStock),
        sales: JSON.stringify(sales),
        gst: JSON.stringify(gst.summary),
      };
    }

    beforeAll(async () => {
      Logger.overrideLogger(['error']);
      prisma = new PrismaService();
      await prisma.$connect();
      s = goldenServices(prisma);
      const audit = new AuditLogService(prisma);
      estimates = new EstimateService(prisma, s.orders, audit);
      converter = new EstimateConvertService(estimates, s.orders, audit);
      sharing = new EstimateShareService(
        prisma,
        estimates,
        new PdfService(),
        audit,
      );
      await prisma.user.create({
        data: {
          id: ownerId,
          email: `est-owner-${run}@example.test`,
          name: 'Owner',
        },
      });
      await prisma.business.create({
        data: {
          id: businessId,
          name: `Estimate Shop ${run}`,
          slug: `est-shop-${run}`,
          type: 'retail',
          timezone: TZ,
          currency: 'INR',
          ownerId,
          address: { country: 'IN', state: 'Maharashtra', city: 'Pune' },
          contact: {},
          businessInfo: {},
          enabledFeatures: ['pos', 'orders', 'menu', 'inventory', 'estimates'],
          settings: {
            businessHours: OPEN_ALL_WEEK,
            tax: {
              enabled: true,
              regime: 'gst_india',
              regionCode: '27',
              defaultTaxRate: 5,
              invoicePrefix: 'INV',
              financialYearStart: 4,
              registrationNumber: GSTIN,
            },
            inventory: { deductFromSales: true },
          },
        } as never,
      });
      await prisma.businessUser.create({
        data: { businessId, userId: ownerId, role: 'restaurant_owner' },
      });
      const menu = await seedCatalogFromBlob(prisma, businessId, SHOP_MENU);
      await recordMenuRevision(prisma, businessId, menu.revision, SHOP_MENU);
      await prisma.inventoryItem.create({
        data: {
          id: stockId,
          businessId,
          name: 'Linen shirt',
          sku: `LS-${run}`,
          category: 'retail',
          currentStock: 10,
          minimumStock: 0,
          unit: 'pc',
          costPerUnit: 400,
          totalValue: 4000,
          baseUnit: 'pc',
          displayUnit: 'piece',
          stockBase: 10,
          avgCostBase: 400,
        },
      });
      const recipe = await prisma.recipe.create({
        data: {
          businessId,
          ownerType: 'catalog_item',
          menuItemId: 'm-shirt',
          mode: 'replace',
        },
      });
      await prisma.recipeLine.create({
        data: {
          businessId,
          recipeId: recipe.id,
          inventoryItemId: stockId,
          qty: 1,
          unit: 'pc',
          qtyBase: 1,
        },
      });
    });

    afterAll(async () => {
      if (!prisma) return;
      await purgeBusinesses(prisma, [businessId]);
      await prisma.user.deleteMany({ where: { id: ownerId } });
      expect(await rowsLeft(prisma, [businessId])).toEqual({});
      await prisma.$disconnect();
    });

    let before: Awaited<ReturnType<typeof postings>>;

    it('1. prices the estimate with the till engine, in its own number series', async () => {
      before = await postings();
      const e = await estimates.create(businessId, MANAGER, {
        walkInName: 'Ravi',
        lines: LINES,
        discount: { type: 'percentage', value: 10 },
        notes: 'Delivery in 3 days',
      });
      estimateId = e.id;
      expect(e.number).toMatch(/^EST\d{4}\/000001$/);
      expect(e.status).toBe('draft');
      expect(e.party).toMatchObject({ name: 'Ravi', walkIn: true });
      // 2 × 1,000 at 5 % + 500 at 18 %, less 10 %: taxable 1,800 + 450 = 2,250;
      // GST 90 + 81 = 171 → 2,421.
      expect(e.totals).toMatchObject({
        gross: '2500.00',
        billDiscount: '250.00',
        net: '2250.00',
        tax: '171.00',
        total: '2421.00',
      });
      expect(e.lines.map((l) => [l.kind, l.unitPrice, l.taxRate])).toEqual([
        ['catalog', '1000.00', 5],
        ['manual', '500.00', 18],
      ]);
      // The till's own quote of the catalog part agrees on the shirts.
      const quote = await s.orders.quoteOrder(businessId, {
        orderType: 'counter',
        items: [{ menuItemId: 'm-shirt', name: '', quantity: 2 } as never],
      });
      expect(quote.lines[0].totalPrice).toBe(2000);
      // Walk-in name and notes are sealed at rest.
      const raw = await prisma.estimate.findFirstOrThrow({
        where: { id: e.id, businessId },
        select: { walkInName: true, notes: true, total: true },
      });
      expect(raw.walkInName).not.toBe('Ravi');
      expect(raw.notes).not.toContain('Delivery');
      expect(Number(raw.total)).toBe(2421);
    });

    it('2. shares a public link: hash only stored, no contact details, one 404', async () => {
      const shared = await sharing.share(businessId, MANAGER, estimateId);
      token = decodeURIComponent(shared.url.split('/').pop() ?? '');
      expect(shared.estimate.status).toBe('sent');
      expect(shared.text).toContain(shared.estimate.number);
      const row = await prisma.estimate.findFirstOrThrow({
        where: { id: estimateId, businessId },
        select: { shareTokenHash: true },
      });
      expect(row.shareTokenHash).toBe(hashStatementToken(token));
      const pub = await sharing.publicView(token);
      expect(pub).toMatchObject({
        number: shared.estimate.number,
        customerName: 'Ravi',
        totals: { total: '2421.00' },
      });
      expect(JSON.stringify(pub)).not.toMatch(/phone|email/i);
      await expect(sharing.publicView('x'.repeat(43))).rejects.toMatchObject({
        response: { code: 'ESTIMATE_LINK_NOT_FOUND' },
      });
    });

    it('3. posts nothing: orders, invoices, stock, rollup, books, loyalty, GST unchanged', async () => {
      await estimates.setStatus(businessId, MANAGER, estimateId, 'accepted');
      await sharing.pdfOf(businessId, MANAGER, estimateId);
      expect(await postings()).toEqual(before);
    });

    it('4. converts at today’s price after showing the difference; once only', async () => {
      await s.menu.updateItem(businessId, 'm-shirt', { price: 1100 }, ownerId);
      const preview = await converter.preview(businessId, MANAGER, estimateId);
      expect(preview.lines.map((l) => l.change)).toEqual(['up', 'manual']);
      expect(preview.lines[0]).toMatchObject({
        beforeUnit: '1000.00',
        nowUnit: '1100.00',
      });
      // 2 × 1,100 = 2,200, less 10 % = 1,980, + 5 % = 2,079.
      expect(preview.orderTotal).toBe('2079.00');
      await expect(
        converter.convert(businessId, MANAGER, estimateId, {
          expectedTotal: 2421,
          dropManualLines: true,
        }),
      ).rejects.toMatchObject({
        response: { code: 'ESTIMATE_REPRICED', details: { total: '2079.00' } },
      });
      await expect(
        converter.convert(businessId, MANAGER, estimateId, {
          expectedTotal: 2079,
        }),
      ).rejects.toMatchObject({ response: { code: 'ESTIMATE_MANUAL_LINES' } });
      const done = await converter.convert(businessId, MANAGER, estimateId, {
        expectedTotal: 2079,
        dropManualLines: true,
      });
      orderId = done.orderId;
      expect(done.estimate).toMatchObject({
        status: 'converted',
        convertedOrderId: orderId,
        order: { id: orderId },
      });
      const order = await prisma.order.findFirstOrThrow({
        where: { id: orderId, businessId },
        select: {
          orderType: true,
          orderChannel: true,
          invoiceNumber: true,
          status: true,
          pricing: true,
        },
      });
      expect(order).toMatchObject({
        orderType: 'counter',
        orderChannel: 'estimate',
        invoiceNumber: null,
      });
      expect((order.pricing as { total: number }).total).toBe(2079);
      const linked = await estimates.list(businessId, MANAGER, { orderId });
      expect(linked.estimates.map((x) => x.id)).toEqual([estimateId]);
      await expect(
        converter.convert(businessId, MANAGER, estimateId, {
          expectedTotal: 2079,
          dropManualLines: true,
        }),
      ).rejects.toMatchObject({
        response: { code: 'ESTIMATE_STATUS_INVALID' },
      });
    });

    it('5. the order is invoiced by its payment in the invoice series, never the estimate’s', async () => {
      const paid = await s.payments.createPayment(businessId, ownerId, {
        orderId,
        amount: 2079,
        method: 'upi',
        idempotencyKey: `est-${run}-pay`,
      } as never);
      expect(paid.orderPaymentStatus).toBe('paid');
      const order = await prisma.order.findFirstOrThrow({
        where: { id: orderId, businessId },
        select: { invoiceNumber: true },
      });
      expect(order.invoiceNumber).toMatch(/^INV\d{4}\/000001$/);
      const stock = await prisma.inventoryItem.findUniqueOrThrow({
        where: { id: stockId },
        select: { currentStock: true },
      });
      expect(Number(stock.currentStock)).toBe(8);
      const e = await estimates.get(businessId, MANAGER, estimateId);
      expect(e.status).toBe('converted');
    });

    it('6. another business never reaches these estimates', async () => {
      const otherId = randomUUID();
      const OTHER = {
        userId: randomUUID(),
        name: 'Other',
        role: USER_ROLES.MANAGER,
      };
      const miss = { response: { code: 'ESTIMATE_NOT_FOUND' } };
      await expect(
        estimates.get(otherId, OTHER, estimateId),
      ).rejects.toMatchObject(miss);
      await expect(
        sharing.share(otherId, OTHER, estimateId),
      ).rejects.toMatchObject(miss);
      await expect(
        converter.preview(otherId, OTHER, estimateId),
      ).rejects.toMatchObject(miss);
      const list = await estimates
        .list(otherId, OTHER, {})
        .catch((e: { response?: { code?: string } }) => e);
      expect(JSON.stringify(list)).not.toContain(estimateId);
    });

    it('7. an estimate past its last day reads as expired, filters as expired, still converts', async () => {
      const t = today();
      const e = await estimates.create(businessId, MANAGER, {
        lines: [{ kind: 'catalog', menuItemId: 'm-shirt', quantity: 1 }],
        issuedOn: addDays(t, -10),
        validUntil: addDays(t, -1),
      });
      expect(e.number).toMatch(/\/000002$/);
      expect(e.status).toBe('expired');
      expect(e.daysLeft).toBe(-1);
      const list = await estimates.list(businessId, MANAGER, {
        status: 'expired',
      });
      expect(list.estimates.map((x) => x.id)).toEqual([e.id]);
      expect(list.funnel).toMatchObject({ made: 2, converted: 1, expired: 1 });
      const preview = await converter.preview(businessId, MANAGER, e.id);
      expect(preview.expired).toBe(true);
      const done = await converter.convert(businessId, MANAGER, e.id, {
        expectedTotal: Number(preview.orderTotal),
      });
      expect(done.estimate.status).toBe('converted');
    });
  },
);
