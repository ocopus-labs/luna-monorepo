/* eslint-disable @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-call, @typescript-eslint/no-unsafe-return -- service results are read loosely in this golden net */
// E2E-1 retail golden flow (foundations-plan §6: "Retail (variant sale +
// return/exchange + e-invoice) is added after CAT-9 and ORD-4"), against a
// REAL database (pos_test), through the real Menu (CAT-9 variants), Order
// (ORD-3 instant sale, TAX-1 slab, TAX-2 inclusive), Payment, Returns (ORD-4
// / ORD-5), CashDrawer, inventory, Tax (GST return) and TAX-3 e-invoice
// deadline services (helpers/golden-services.ts).
//
// The shop: a GST clothing store in Maharashtra, "prices include GST", one
// denim jacket (HSN 6201) sold by size × colour, every variant with its own
// SKU, barcode, MRP and stock item.
//
// 1. Catalog: the variant matrix as rows; the scan lookup finds a variant
//    by barcode and by SKU.
// 2. Counter instant sale of two scanned variants at their MRP: ₹2,625
//    (taxable 2,500 → 5 %, the slab's edge) + ₹3,540 (taxable 3,000 → 18 %),
//    tax back-calculated, customer pays exactly 6,165 (cash + UPI), one
//    invoice in the FY series, each variant's stock down by 1.
// 3. Partial return of the 5 % line, cash refund: credit note in the FY
//    credit-note series with the line's own taxable value and tax, the cash
//    out of the drawer, the variant back in stock.
// 4. Exchange-credit return of the 18 % line (restocked), then a new sale of
//    a different variant (₹3,894) paid 3,540 return credit + 354 cash.
// 5. Drawer = opening + cash only (UPI and return credit never in it).
// 6. sales_daily parity (dirty marker written, recompute = live) and net
//    sales = what really changed hands.
// 7. GST report: taxable + tax = invoice value, per rate; credit notes =
//    the two returns.
// 8. TAX-3: e-invoicing on, AATO ₹10 cr+: the B2C retail sales are never
//    flagged; a B2B sale (GSTIN buyer) is stamped pending and appears on the
//    deadline list in the warning window.
// 9. Query budgets of the instant sale with variants and of POST returns.
// 10. RX-19 retail till: the receipt carries the invoice number for its
//     Code 128 barcode (the return sheet scans it back); a STAFF member's
//     return is refused while the business has no staff limit and over it,
//     and goes through within it, priced by the server; per-line restock
//     off keeps a damaged piece out of stock.
// 11. RX-24: the B2B sale goes in the IRP bulk file (once the seller's and
//    buyer's addresses are complete), a portal response imported back makes
//    it `generated` (TAX-3 clears), and the invoice prints the signed QR.
// 12. RX-25: with e-invoicing off (a shop under ₹5 crore), a B2B sale of
//    30 premium jackets (₹1,16,820, over Maharashtra's ₹1 lakh) needs an
//    e-way bill: transport added, the portal's bulk JSON (vendored schema)
//    equals the invoice to the paisa, the portal's result imported back sets
//    the number, and the invoice prints it.
// 13. RX-20: a 15% line discount on a tag-priced variant (before the tax:
//     the GST back-calculated on the net), the salesperson's commission on
//     the line's net taxable value, the return valued after the line
//     discount and reversing the commission in its transaction.
// 16. RX-21: Promotions on, a buy-1-get-1 on the jacket and a stackable 5%
//     bill tier from ₹5,000: three jackets at the till; the free unit's
//     saving shared by its set, the tier on what is left, GST back-calculated
//     per line on the value after the schemes; the "free" jacket returned
//     refunds its own share (not 0, not the tag); the plain sale's statement
//     count is unchanged. RX-22: one jacket's quote hints "1 more"; a second
//     pair with a line discount; the Offers report (real SQL) equals what the
//     invoices hold, line discount included.
// 17. RX-12 scan stock audit: a cycle count of the jacket style; the cashier
//     (STAFF, blind) and the owner scan variant barcodes and SKUs in two
//     zones and the counts add up on each line (a retried scan counts once);
//     review values each variance at the weighted average cost; above the
//     owner-approval threshold only the owner posts; posting moves stock by
//     the variance with a reason per line and enqueues one
//     `stock_adjustment` accounting row in the same transaction.
// 19. RX-48 stored value: a ₹3,000 gift voucher sold by UPI (no invoice, no
//     GST) pays ₹2,000 of a jacket, cash the rest; the jacket comes back to
//     the customer's store credit wallet (credit note issued, nothing out of
//     the drawer), and the wallet pays the next jacket in full. The books
//     balance; the voucher liability is the ₹1,000 left; no tax line on any
//     stored-value entry.
// 21. RX-49 alterations: a jacket sold with a hem charge on the same bill
//     (a catalog tailoring service, SAC 998822 at 5 %, quoted before GST in
//     this tag-priced shop): the server prices both; a STAFF member opens the
//     ticket on the jacket's line with that charge line, measurements sealed
//     at rest; the board shows it; ready texts the customer (DLT template
//     queued with ids only) as they asked; collected. A second ticket with a
//     separate charge opens its own unpaid bill; collection is refused until
//     the normal payment flow settles it.
//
// Opt-in, and it refuses any database but pos_test:
//
//   DATABASE_URL=<pos_test url> pnpm --filter api exec jest \
//     --config ./test/jest-e2e.json test/golden-retail.e2e-spec.ts
import { randomBytes, randomUUID } from 'crypto';

process.env.FIELD_ENCRYPTION_KEY ??= randomBytes(32).toString('hex');
process.env.BLIND_INDEX_KEY ??= randomBytes(32).toString('hex');

import { Logger } from '@nestjs/common';
import { PrismaService } from 'src/modules/prisma/prisma.service';
import { recordMenuRevision } from 'src/lib/sync/price-book';
import { orderQuotaHintOf, resolveEntitlement } from 'src/lib/billing';
import { buildEncryptedCustomerPii } from 'src/lib/crypto';
import { AuditLogService } from 'src/lib/common';
import {
  businessDayWindow,
  itemSales,
  rebuildSalesDay,
  recomputeSalesDay,
  rollupParity,
  salesFigures,
} from 'src/lib/reporting';
import {
  AnalyticsService,
  RetailReportsService,
  SalespeopleService,
} from 'src/modules/analytics';
import { CatalogReader, CatalogRepository } from 'src/modules/catalog';
import { MenuVariantService } from 'src/modules/menu/menu-variant.service';
import { CountService } from 'src/modules/inventory/count.service';
import { StockAvailabilityService } from 'src/modules/inventory/stock-availability.service';
import { ReturnsService } from 'src/modules/returns/returns.service';
import { drawerTotals } from 'src/modules/cash-drawer/cash-drawer.totals';
import { EinvoiceDeadlineService } from 'src/modules/tax/einvoice/einvoice-deadline.service';
import { EinvoiceDocumentsService } from 'src/modules/tax/einvoice/einvoice-documents.service';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { Gstr1Service } from 'src/modules/tax/gstr1/gstr1.service';
import { EwayBillService } from 'src/modules/tax/eway-bill/eway-bill.service';
import { nicEwbBulkSchema } from 'src/modules/tax/eway-bill/ewb/schema/ewb-schema';
import Ajv from 'ajv';
import { PrintService } from 'src/lib/common/services/print.service';
import { validateRegistrationNumber } from 'src/modules/tax/utils/tax-validators';
import { LedgerProjector, LedgerService } from 'src/modules/ledger';
import { seedCatalogFromBlob } from './helpers/seed-catalog';
import { goldenServices, type GoldenServices } from './helpers/golden-services';
import { countQueries, describeStatements } from './helpers/query-count';
import { purgeBusinesses, rowsLeft } from './helpers/golden-cleanup';
import { PromotionService } from 'src/modules/promotion';
import { StoredValueService } from 'src/modules/stored-value';
import {
  AlterationNotifierService,
  AlterationService,
} from 'src/modules/alteration';

const url = process.env.DATABASE_URL ?? '';
const enabled = /\/pos_test(\?|$)/.test(url);
const d = enabled ? describe : describe.skip;

const TZ = 'Asia/Kolkata';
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
    { id: 'c-men', name: 'Menswear', requiresKitchen: false, isActive: true },
  ],
  items: [
    {
      id: 'm-jacket',
      categoryId: 'c-men',
      name: 'Denim jacket',
      price: 2625,
      mrp: 2625,
      taxCode: '6201',
      customTaxRate: 5,
      isAvailable: true,
    },
    // RX-49: the alteration service (tailoring, SAC 998822, 5 %, ex-tax).
    {
      id: 'm-hem',
      categoryId: 'c-men',
      name: 'Alteration - hem',
      price: 150,
      taxCode: '998822',
      customTaxRate: 5,
      isAvailable: true,
    },
  ],
  modifierGroups: [],
  groups: [],
};

/** The matrix: indigo at ₹2,625, black (premium) at ₹3,540 / ₹3,894. */
const VARIANTS = [
  { size: 'M', colour: 'Indigo', price: 2625, code: 'IND-M' },
  { size: 'L', colour: 'Indigo', price: 2625, code: 'IND-L' },
  { size: 'M', colour: 'Black', price: 3540, code: 'BLK-M' },
  { size: 'XL', colour: 'Black', price: 3894, code: 'BLK-XL' },
] as const;
type VariantCode = (typeof VARIANTS)[number]['code'];
const barcodeOf = (i: number) => `29000000${String(i + 1).padStart(5, '0')}`;

/** A Maharashtra GSTIN with a valid check character (same state as the shop). */
const B2B_GSTIN = '27AAACR5055K1Z7';

const today = () =>
  new Intl.DateTimeFormat('en-CA', { timeZone: TZ }).format(new Date());

d(
  'E2E-1 golden retail (variants, inclusive GST, return, exchange, e-invoice) on pos_test',
  () => {
    let prisma: PrismaService;
    let s: GoldenServices;
    let variants: MenuVariantService;
    let returns: ReturnsService;
    let einvoice: EinvoiceDeadlineService;
    /** Test 8's B2B sale and its buyer, for the e-invoice round trip (10). */
    let b2bBuyerId = '';
    const run = randomUUID().slice(0, 8);
    const ownerId = randomUUID();
    /** RX-19: a cashier (STAFF) who makes returns up to the staff limit. */
    const staffId = randomUUID();
    const businessId = randomUUID();
    const drawerId = randomUUID();
    const OPENING = 2000;
    const counted: Record<string, number> = {};
    let quota: Awaited<ReturnType<typeof orderQuotaHintOf>> = null;
    /** variant code → { id, stock item id } */
    const v = {} as Record<VariantCode, { id: string; stockId: string }>;
    /** Real cash in (+) and out (−) of the drawer, as the test moved it. */
    let cash = 0;
    /** What really changed hands (cash + UPI − money refunds). */
    let money = 0;

    beforeAll(async () => {
      Logger.overrideLogger(['error']);
      prisma = new PrismaService();
      await prisma.$connect();
      s = goldenServices(prisma);
      variants = new MenuVariantService(
        new CatalogRepository(prisma),
        new CatalogReader(prisma),
        new AuditLogService(prisma),
        { emit: () => true } as never,
      );
      returns = new ReturnsService(prisma, s.payments);
      einvoice = new EinvoiceDeadlineService(prisma, s.tax);
      await prisma.user.create({
        data: {
          id: ownerId,
          email: `golden-r-${run}@example.test`,
          name: 'Owner',
        },
      });
      await prisma.user.create({
        data: {
          id: staffId,
          email: `golden-r-staff-${run}@example.test`,
          name: 'Cashier',
        },
      });
      await prisma.business.create({
        data: {
          id: businessId,
          name: `Golden Retail ${run}`,
          slug: `golden-r-${run}`,
          type: 'retail',
          timezone: TZ,
          currency: 'INR',
          ownerId,
          address: { country: 'IN', state: 'Maharashtra', city: 'Pune' },
          contact: {},
          businessInfo: {},
          enabledFeatures: ['pos', 'orders', 'menu', 'inventory'],
          settings: {
            businessHours: OPEN_ALL_WEEK,
            tax: {
              enabled: true,
              regime: 'gst_india',
              regionCode: '27',
              defaultTaxRate: 5,
              invoicePrefix: 'INV',
              financialYearStart: 4,
              // TAX-2: the tag price is what the customer pays.
              pricesIncludeTax: true,
              // RX-49: alterations are quoted before GST.
              itemPriceInclusion: { 'm-hem': false },
              // TAX-3: e-invoicing on, AATO ₹10 crore or more (30-day limit).
              gstConfig: {
                eInvoiceEnabled: true,
                einvoice: { aatoBand: '10cr_plus' },
              },
            },
            inventory: { deductFromSales: true },
          },
        },
      });
      await prisma.businessUser.create({
        data: { businessId, userId: ownerId, role: 'restaurant_owner' },
      });
      const menu = await seedCatalogFromBlob(prisma, businessId, SHOP_MENU);
      await recordMenuRevision(prisma, businessId, menu.revision, SHOP_MENU);
      await prisma.cashDrawerSession.create({
        data: {
          id: drawerId,
          businessId,
          openedById: ownerId,
          status: 'open',
          openingAmount: OPENING,
          openedAt: new Date(Date.now() - 3600_000),
        },
      });
      const now = new Date();
      quota = orderQuotaHintOf(
        await resolveEntitlement(prisma, businessId, now),
        now,
      );
    });

    afterAll(async () => {
      if (!prisma) return;
      process.stdout.write(
        `E2E-1 retail query counts: ${JSON.stringify(counted)}\n`,
      );
      await purgeBusinesses(prisma, [businessId]);
      await prisma.user.deleteMany({
        where: { id: { in: [ownerId, staffId] } },
      });
      expect(await rowsLeft(prisma, [businessId])).toEqual({});
      await prisma.$disconnect();
    });

    /** The statements the last `sell` issued (the service call only). */
    let last: { count: number; statements: string[] } = {
      count: 0,
      statements: [],
    };
    const lineOf = (code: VariantCode) => {
      const spec = VARIANTS.find((x) => x.code === code);
      return {
        menuItemId: 'm-jacket',
        variantId: v[code].id,
        name: 'Denim jacket',
        quantity: 1,
        basePrice: spec.price,
      };
    };
    const sell = async (
      codes: VariantCode[],
      payments: Array<Record<string, unknown>>,
      extra: Record<string, unknown> = {},
    ) => {
      // Counted: the service call alone, not the re-read below.
      const counted = await countQueries(() =>
        s.orders.createOrder(
          businessId,
          ownerId,
          'Owner',
          {
            orderType: 'counter',
            idempotencyKey: `golden-r-${run}-${randomUUID().slice(0, 8)}`,
            items: codes.map(lineOf),
            settle: { payments },
            ...extra,
          } as never,
          { actorRole: 'restaurant_owner', quota },
        ),
      );
      last = { count: counted.count, statements: counted.statements };
      const res = counted.result as any;
      return prisma.order.findFirstOrThrow({
        where: { id: res.order.id, businessId },
      });
    };
    const stock = async (code: VariantCode) =>
      Number(
        (
          await prisma.inventoryItem.findUniqueOrThrow({
            where: { id: v[code].stockId },
            select: { stockBase: true },
          })
        ).stockBase,
      );
    const lineFor = (order: { items: unknown }, code: VariantCode) =>
      (order.items as Array<{ id: string; variantId?: string }>).find(
        (l) => l.variantId === v[code].id,
      ).id;
    const withinBudget = (
      name: string,
      budget: number,
      m: { count: number; statements: string[] },
    ) => {
      counted[name] = m.count;
      if (m.count > budget) {
        throw new Error(
          `${name}: ${m.count} queries > ${budget}
${describeStatements(m.statements)}`,
        );
      }
    };
    const drawer = async () =>
      drawerTotals(
        await prisma.cashDrawerSession.findUniqueOrThrow({
          where: { id: drawerId },
        }),
      );

    it('1. the size × colour matrix is stored as rows; a scan finds the variant by barcode and by SKU', async () => {
      const item = await variants.setItemVariants(
        businessId,
        'm-jacket',
        {
          axes: [
            { key: 'size', label: 'Size' },
            { key: 'colour', label: 'Colour' },
          ],
          variants: VARIANTS.map((x, i) => ({
            values: { size: x.size, colour: x.colour },
            price: x.price,
            mrp: x.price,
            sku: `DJ-${x.code}-${run}`,
            barcode: barcodeOf(i),
          })),
        },
        ownerId,
      );
      expect(item.variants).toHaveLength(4);
      for (const [i, x] of VARIANTS.entries()) {
        const found = item.variants.find(
          (y) => y.values.size === x.size && y.values.colour === x.colour,
        );
        // Each variant's own stock item, linked by an option recipe (CAT-9).
        const stockId = randomUUID();
        await prisma.inventoryItem.create({
          data: {
            id: stockId,
            businessId,
            name: `Denim jacket ${x.colour} ${x.size}`,
            sku: `DJ-${x.code}-${run}`,
            category: 'retail',
            currentStock: 10,
            minimumStock: 0,
            unit: 'pc',
            costPerUnit: 1000,
            totalValue: 10_000,
            baseUnit: 'pc',
            displayUnit: 'piece',
            stockBase: 10,
            avgCostBase: 1000,
          },
        });
        const recipe = await prisma.recipe.create({
          data: {
            businessId,
            ownerType: 'catalog_option',
            menuItemId: 'm-jacket',
            optionId: found.id,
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
        v[x.code] = { id: found.id, stockId };
        expect(found).toMatchObject({ price: x.price, mrp: x.price });
        void i;
      }
      const codes = await prisma.catalogCode.findMany({
        where: { catalog: { businessId }, targetKind: 'variant' },
        select: { kind: true },
      });
      expect(codes).toHaveLength(8); // a barcode and a SKU each

      const scanned = await variants.lookupCode(businessId, barcodeOf(2));
      expect(scanned.item.id).toBe('m-jacket');
      expect(scanned.variantId).toBe(v['BLK-M'].id);
      const bySku = await variants.lookupCode(businessId, `DJ-IND-M-${run}`);
      expect(bySku.variantId).toBe(v['IND-M'].id);
    });

    let bill: Awaited<ReturnType<typeof sell>>;

    it('2. instant sale of two scanned variants: the customer pays the tags, GST back-calculated per slab, one invoice, stock per variant', async () => {
      const before = { ind: await stock('IND-M'), blk: await stock('BLK-M') };
      bill = await sell(
        ['IND-M', 'BLK-M'],
        [
          { method: 'cash', amount: 4000, cashReceived: 4000 },
          { method: 'upi', amount: 2165 },
        ],
      );
      cash += 4000;
      money += 6165;
      // The business's first order of the billing period: ~11 of these are the
      // period's usage row and plan lookup, paid once. Two tenders, two
      // variant stock links, the two sold variants' states written (67 before
      // the variant-stock perf fix: recipes loaded twice in the transaction,
      // and all four variants' states refreshed).
      withinBudget(
        'POST orders (instant sale, 2 variant lines, cash + UPI, stock, first of period)',
        61,
        last,
      );
      expect(bill).toMatchObject({
        orderType: 'counter',
        status: 'completed',
        paymentStatus: 'paid',
      });
      expect(Number(bill.balanceDue)).toBe(0);
      const pricing = bill.pricing as any;
      // 2,625 + 3,540: exactly the tags, GST inside.
      expect(pricing).toMatchObject({
        subtotal: 6165,
        total: 6165,
        taxInclusive: true,
      });
      expect(pricing.taxContext.pricesIncludeTax).toBe(true);
      const lines = pricing.taxBreakdown.items.map((t: any) => [
        t.taxableValue,
        t.taxRate,
        t.taxRule,
      ]);
      expect(lines).toEqual([
        [2500, 5, 'in-apparel-62-lte'],
        [3000, 18, expect.stringMatching(/^in-apparel-62/)],
      ]);
      // Intra-state: CGST + SGST, 62.50 + 270 each.
      expect(pricing.taxBreakdown.componentTotals).toEqual({
        CGST: 332.5,
        SGST: 332.5,
      });
      const items = bill.items as Array<Record<string, any>>;
      expect(items.map((i) => [i.name, i.basePrice, i.variantId])).toEqual([
        ['Denim jacket · M / Indigo', 2625, v['IND-M'].id],
        ['Denim jacket · M / Black', 3540, v['BLK-M'].id],
      ]);
      expect(bill.invoiceNumber).toMatch(/^INV\d{4}\/000001$/);
      expect(bill.invoicedAt).toBeInstanceOf(Date);
      expect(await stock('IND-M')).toBe(before.ind - 1);
      expect(await stock('BLK-M')).toBe(before.blk - 1);
      expect(await stock('IND-L')).toBe(10);
    });

    it('3. partial return of the 5 % line for cash: credit note in the FY series, cash out of the drawer, the variant back in stock', async () => {
      const drawerBefore = await drawer();
      const stockBefore = await stock('IND-M');
      const m = await countQueries(() =>
        returns.createReturn(
          businessId,
          ownerId,
          {
            orderId: bill.id,
            lines: [
              { orderLineId: lineFor(bill, 'IND-M'), qty: 1, restock: true },
            ],
            refundMethod: 'cash',
            reason: 'Size did not fit',
            idempotencyKey: `golden-r-ret-${randomUUID()}`,
          } as never,
          undefined,
          { role: 'restaurant_owner' },
        ),
      );
      const res = m.result as any;
      // 42 before the variant-stock perf fix (one statement fewer to find
      // the recipes a restock touches, one fewer to load them).
      withinBudget('POST returns (1 variant line, cash, restock)', 40, m);
      cash -= 2625;
      money -= 2625;
      expect(res.salesReturn).toMatchObject({
        taxableValue: '2500.00',
        taxValue: '125.00',
        totalValue: '2625.00',
      });
      const [refund] = res.salesReturn.refunds;
      expect(refund).toMatchObject({ amount: 2625, method: 'cash' });
      expect(refund.creditNoteNumber).toMatch(/^INV\d{4}\/C000001$/);
      // The FY of the credit note is the invoice's FY (same day).
      expect(refund.creditNoteNumber.slice(0, 7)).toBe(
        bill.invoiceNumber.slice(0, 7),
      );
      expect(res.drawerRecorded).toBe(true);
      expect(res.orderPaymentStatus).toBe('partially_refunded');
      const row = await prisma.refund.findFirstOrThrow({
        where: { id: refund.refundId, businessId },
      });
      expect(Number(row.creditNoteTaxable)).toBe(2500);
      expect(Number(row.creditNoteTax)).toBe(125);
      const [line] = await prisma.salesReturnLine.findMany({
        where: { businessId, orderId: bill.id },
        select: { variantId: true, restock: true },
      });
      expect(line).toEqual({ variantId: v['IND-M'].id, restock: true });
      expect(await stock('IND-M')).toBe(stockBefore + 1);
      const after = await drawer();
      expect(after.expectedAmount).toBeCloseTo(
        drawerBefore.expectedAmount - 2625,
        2,
      );
    });

    let exchangeSale: Awaited<ReturnType<typeof sell>>;
    let b2bSale: Awaited<ReturnType<typeof sell>>;

    it('4. exchange: the 18 % line comes back as credit (restocked), a different variant is sold for credit + cash top-up', async () => {
      const drawerBefore = await drawer();
      const blkBefore = await stock('BLK-M');
      const xlBefore = await stock('BLK-XL');
      const res = await returns.createReturn(
        businessId,
        ownerId,
        {
          orderId: bill.id,
          lines: [
            { orderLineId: lineFor(bill, 'BLK-M'), qty: 1, restock: true },
          ],
          refundMethod: 'exchange_credit',
          idempotencyKey: `golden-r-ex-${randomUUID()}`,
        } as never,
        undefined,
        { role: 'restaurant_owner' },
      );
      expect(res.salesReturn).toMatchObject({
        settlement: 'exchange_credit',
        taxableValue: '3000.00',
        taxValue: '540.00',
        totalValue: '3540.00',
        creditBalance: '3540.00',
      });
      // What each payment still held after the cash return (UPI 2,165, cash
      // 4,000 − 2,625 = 1,375): one refund per payment, all as credit, none
      // as money, and ONE credit note for the return (QA-F1 RCP-5) on the
      // first refund.
      const refunds = res.salesReturn.refunds as Array<{
        amount: number;
        method: string;
        creditNoteNumber: string | null;
      }>;
      expect(refunds.map((r) => [r.amount, r.method])).toEqual([
        [2165, 'exchange_credit'],
        [1375, 'exchange_credit'],
      ]);
      expect(refunds.map((r) => r.creditNoteNumber)).toEqual([
        expect.stringMatching(/^INV\d{4}\/C000002$/),
        null,
      ]);
      expect(res.orderPaymentStatus).toBe('refunded');
      expect(await stock('BLK-M')).toBe(blkBefore + 1);
      expect((await drawer()).expectedAmount).toBe(drawerBefore.expectedAmount);
      const creditId = res.salesReturn.id;

      // XL / Black at ₹3,894 (taxable 3,300 at 18 %): 3,540 credit + 354 cash.
      exchangeSale = await sell(
        ['BLK-XL'],
        [
          { method: 'return_credit', amount: 3540, returnCreditId: creditId },
          { method: 'cash', amount: 354 },
        ],
      );
      // 55 before the variant-stock perf fix: the restate now reuses the
      // recipes the consumption pinned and reads only their stock.
      withinBudget(
        'POST orders (exchange sale, 1 variant line, return_credit + cash, stock)',
        51,
        last,
      );
      cash += 354;
      money += 354;
      expect(exchangeSale).toMatchObject({
        status: 'completed',
        paymentStatus: 'paid',
      });
      expect((exchangeSale.pricing as any).total).toBe(3894);
      expect(
        (exchangeSale.pricing as any).taxBreakdown.items.map((t: any) => [
          t.taxableValue,
          t.taxRate,
        ]),
      ).toEqual([[3300, 18]]);
      expect(exchangeSale.invoiceNumber).toMatch(/^INV\d{4}\/000002$/);
      expect(await stock('BLK-XL')).toBe(xlBefore - 1);
      const credit = await returns.getCredit(businessId, creditId);
      expect(credit).toMatchObject({ creditBalance: 0, usable: false });
      const after = await drawer();
      expect(after.expectedAmount).toBeCloseTo(
        drawerBefore.expectedAmount + 354,
        2,
      );
    });

    it('5. the drawer holds the opening float plus real cash only (no UPI, no return credit)', async () => {
      const t = await drawer();
      expect(t.expectedAmount).toBeCloseTo(OPENING + cash, 2);
      expect(OPENING + cash).toBe(OPENING + 4000 - 2625 + 354);
      expect(t.refundsCount).toBe(1);
      const pays = await prisma.payment.findMany({
        where: { businessId },
        select: { method: true, amount: true },
      });
      const byMethod = (m: string) =>
        pays
          .filter((p) => p.method === m)
          .reduce((sum, p) => sum + Number(p.amount), 0);
      expect(byMethod('cash')).toBe(4354);
      expect(byMethod('upi')).toBe(2165);
      expect(byMethod('return_credit')).toBe(3540);
    });

    it('6. sales_daily parity: the day is marked dirty, the recompute = live; net = what changed hands', async () => {
      const day = today();
      const live = await salesFigures(prisma, {
        scope: businessId,
        currency: 'INR',
        window: businessDayWindow(day, TZ),
      });
      const rollup = async () => {
        const rows = await prisma.salesDaily.findMany({
          where: { businessId, businessDay: new Date(`${day}T00:00:00Z`) },
        });
        const sum = (k: 'invoiceValue' | 'creditNoteValue' | 'creditNoteTax') =>
          Math.round(rows.reduce((t, r) => t + Number(r[k]), 0) * 100) / 100;
        return {
          invoiceValue: sum('invoiceValue'),
          creditNoteValue: sum('creditNoteValue'),
          creditNoteTax: sum('creditNoteTax'),
        };
      };
      // The rollup is rebuilt from the day's dirty marker (sales_daily_events,
      // written inside every sale and refund transaction) by the worker; here
      // we run the same recompute it runs.
      const marks = await prisma.$queryRaw<{ n: number }[]>`
      SELECT count(*)::int AS n FROM sales_daily_events
       WHERE business_id = ${businessId}
         AND business_day = ${new Date(`${day}T00:00:00Z`)}::date`;
      expect(marks[0].n).toBeGreaterThan(0);
      await prisma.$transaction((tx) =>
        recomputeSalesDay(tx as never, businessId, day, TZ),
      );
      const recomputed = await rollup();
      expect(recomputed.invoiceValue).toBeCloseTo(live.grossSales, 2);
      expect(recomputed.creditNoteValue).toBeCloseTo(live.refunds, 2);
      expect(recomputed.creditNoteTax).toBeCloseTo(live.creditNoteTax, 2);
      // Invoices 6,165 + 3,894; credit notes 2,625 + 3,540.
      expect(live.grossSales).toBeCloseTo(10_059, 2);
      expect(live.refunds).toBeCloseTo(6165, 2);
      expect(recomputed.creditNoteTax).toBeCloseTo(665, 2);
      // Revenue counted once: 4,000 + 2,165 − 2,625 + 354.
      expect(live.grossSales - live.refunds).toBeCloseTo(money, 2);
    });

    it('7. GST report: taxable + tax = invoice value, per rate; the credit notes are the two returns', async () => {
      const day = today();
      const gst = await s.tax.getGstSummary(businessId, day, day);
      expect(gst.orderCount).toBe(2);
      expect(gst.invoiceValue).toBeCloseTo(10_059, 2);
      expect(gst.totalTaxableValue).toBeCloseTo(8800, 2);
      expect(gst.totalTaxCollected).toBeCloseTo(1259, 2);
      expect(gst.totalTaxableValue + gst.totalTaxCollected).toBeCloseTo(
        gst.invoiceValue,
        2,
      );
      expect(gst.cgstCollected).toBeCloseTo(629.5, 2);
      expect(gst.sgstCollected).toBeCloseTo(629.5, 2);
      expect(gst.igstCollected).toBe(0);
      const rate = (r: number) => gst.rateSummary.find((x) => x.rate === r);
      expect(rate(5)?.taxableValue).toBeCloseTo(2500, 2);
      expect(rate(18)?.taxableValue).toBeCloseTo(6300, 2);
      // One note per return (QA-F1 RCP-5): the cash return and the
      // split-tender exchange.
      expect(gst.creditNotes).toMatchObject({ count: 2 });
      expect(gst.creditNotes.value).toBeCloseTo(6165, 2);
      expect(gst.creditNotes.taxableValue).toBeCloseTo(5500, 2);
      expect(gst.creditNotes.totalTax).toBeCloseTo(665, 2);
      expect(gst.netTaxLiability).toBeCloseTo(1259 - 665, 2);
    });

    it('8. TAX-3: B2C retail sales are never flagged; a B2B sale is stamped pending and listed in the warning window', async () => {
      expect(validateRegistrationNumber('gst_india', B2B_GSTIN).valid).toBe(
        true,
      );
      const since = new Date(Date.now() - 3600_000);
      // Only walk-in (B2C) sales so far: nothing to report.
      await einvoice.classify(businessId, { since });
      const b2c = await einvoice.summary(businessId);
      expect(b2c).toMatchObject({
        applies: true,
        aatoBand: '10cr_plus',
        pending: 0,
        warn: 0,
        expired: 0,
      });

      const buyer = await prisma.customer.create({
        data: {
          businessId,
          name: `Acme Uniforms ${run}`,
          createdBy: ownerId,
          ...buildEncryptedCustomerPii({
            phone: '+919811100000',
            taxId: B2B_GSTIN,
          }),
        } as never,
      });
      const b2b = await sell(['IND-L'], [{ method: 'upi', amount: 2625 }], {
        customerId: buyer.id,
      });
      b2bSale = b2b;
      b2bBuyerId = buyer.id;
      money += 2625;
      expect(b2b.invoiceNumber).toMatch(/^INV\d{4}\/000003$/);
      expect(await einvoice.classify(businessId, { since })).toEqual({
        stamped: 1,
        cleared: 0,
      });
      const stamped = await prisma.order.findMany({
        where: { businessId, einvoiceStatus: { not: null } },
        select: { id: true, einvoiceStatus: true },
      });
      expect(stamped).toEqual([{ id: b2b.id, einvoiceStatus: 'pending' }]);
      // Today it is inside the 30 days and not yet due.
      const now = await einvoice.summary(businessId);
      expect(now).toMatchObject({ pending: 1, warn: 0, expired: 0 });
      // 21 days on (the document date is day 1): in the warning window.
      const later = await einvoice.summary(
        businessId,
        new Date(Date.now() + 21 * 86_400_000),
      );
      expect(later).toMatchObject({ pending: 1, warn: 1, expired: 0 });
      expect(later.invoices).toEqual([
        expect.objectContaining({
          orderId: b2b.id,
          invoiceNumber: b2b.invoiceNumber,
          status: 'pending',
          stage: 'warn',
          taxDate: today(),
        }),
      ]);
    });

    it('10. RX-19: the receipt carries the invoice barcode; STAFF returns only within the staff limit, per-line restock', async () => {
      const bill2 = b2bSale;
      const { receipt } = await s.orders.getOrderReceipt(businessId, bill2.id);
      expect(receipt.order.invoiceBarcode).toBe(bill2.invoiceNumber);

      const lineId = lineFor(bill2, 'IND-L');
      const stockBefore = await stock('IND-L');
      const attempt = (key: string) =>
        returns.createReturn(
          businessId,
          staffId,
          {
            orderId: bill2.id,
            // Damaged: not back on the shelf.
            lines: [{ orderLineId: lineId, qty: 1, restock: false }],
            refundMethod: 'original',
            reason: 'Torn seam',
            idempotencyKey: `golden-r-staff-${key}-${randomUUID()}`,
          } as never,
          undefined,
          { role: 'staff' },
        );
      const setLimit = (limit: number | null) =>
        prisma.$executeRaw`UPDATE businesses SET settings = jsonb_set(COALESCE(settings, '{}'::jsonb), '{staffReturnLimit}', ${limit === null ? 'null' : String(limit)}::jsonb) WHERE id = ${businessId}`;

      // No staff limit set: STAFF make no returns.
      await expect(attempt('none')).rejects.toMatchObject({
        status: 403,
        response: { code: 'RETAIL_TILL_STAFF_RETURN_LIMIT' },
      });
      // Under the server-priced value (2,625): refused, nothing written.
      await setLimit(2624.99);
      await expect(attempt('under')).rejects.toMatchObject({
        status: 403,
        response: {
          code: 'RETAIL_TILL_STAFF_RETURN_LIMIT',
          details: { value: 2625, limit: 2624.99 },
        },
      });
      expect(
        await prisma.salesReturn.count({
          where: { businessId, orderId: bill2.id },
        }),
      ).toBe(0);
      // At the limit: through, refunded to the UPI it was paid with.
      await setLimit(2625);
      const res = (await attempt('ok')) as any;
      money -= 2625;
      expect(res.salesReturn).toMatchObject({
        totalValue: '2625.00',
        createdBy: staffId,
      });
      expect(res.salesReturn.refunds.map((r: any) => r.method)).toEqual([
        'upi',
      ]);
      const [line] = await prisma.salesReturnLine.findMany({
        where: { businessId, orderId: bill2.id },
        select: { restock: true },
      });
      expect(line).toEqual({ restock: false });
      expect(await stock('IND-L')).toBe(stockBefore);
      await setLimit(null);
    });

    it('11. RX-24: the B2B sale goes in the IRP bulk file, the portal response makes it generated, the invoice prints the signed QR', async () => {
      const docs = new EinvoiceDocumentsService(prisma, s.tax);
      const range = { from: today(), to: today() };
      // The shop's own GSTIN (Settings › Tax): needed for e-invoice files.
      const biz = await prisma.business.findUniqueOrThrow({
        where: { id: businessId },
      });
      const st = biz.settings as { tax: Record<string, unknown> };
      await prisma.business.update({
        where: { id: businessId },
        data: {
          settings: {
            ...st,
            tax: { ...st.tax, registrationNumber: '27AAPFU0939F1ZV' },
          } as object,
        },
      });
      // The shop has no street or PIN yet, the buyer no address: blocked.
      const before = await docs.documents(businessId, ownerId, range);
      const mine = before.documents.find(
        (x) => x.orderId === b2bSale.id && x.docType === 'INV',
      );
      expect(mine).toMatchObject({
        docType: 'INV',
        status: 'pending',
        value: 2625,
      });
      expect(mine.problems).toEqual(
        expect.arrayContaining([
          'seller_address',
          'seller_pin',
          'buyer_address',
          'buyer_pin',
        ]),
      );
      // Only the B2B sale and its credit note (test 10's return) are
      // documents: the walk-in sales are B2C.
      expect(before.documents.map((x) => x.docType).sort()).toEqual([
        'CRN',
        'INV',
      ]);
      await expect(
        docs.exportBulk(businessId, ownerId, range),
      ).rejects.toMatchObject({
        response: { code: 'EINVOICE_NOTHING_TO_EXPORT' },
      });
      await prisma.business.update({
        where: { id: businessId },
        data: {
          address: {
            country: 'IN',
            state: 'Maharashtra',
            city: 'Pune',
            street: '7 FC Road',
            postalCode: '411004',
          },
        },
      });
      await prisma.customer.update({
        where: { id: b2bBuyerId },
        data: buildEncryptedCustomerPii({
          address: {
            street: '9 Camp Road',
            city: 'Pune',
            postalCode: '411001',
          },
        }) as never,
      });

      const out = await docs.exportBulk(businessId, ownerId, range);
      expect(out.documentCount).toBe(2);
      const doc = out.file.find((x: any) => x.DocDtls.Typ === 'INV') as any;
      const crn = out.file.find((x: any) => x.DocDtls.Typ === 'CRN') as any;
      // The line return credits the returned line alone, at its value.
      expect(crn.ValDtls).toMatchObject({
        AssVal: 2500,
        CgstVal: 62.5,
        SgstVal: 62.5,
        TotInvVal: 2625,
      });
      expect(crn.RefDtls.PrecDocDtls[0].InvNo).toBe(b2bSale.invoiceNumber);
      expect(doc.DocDtls).toMatchObject({
        Typ: 'INV',
        No: b2bSale.invoiceNumber,
      });
      expect(doc.BuyerDtls.Gstin).toBe(B2B_GSTIN);
      // TAX-2: the tag price included the 5 % GST; the file is the invoice to the paisa.
      expect(doc.ValDtls).toMatchObject({
        AssVal: 2500,
        CgstVal: 62.5,
        SgstVal: 62.5,
        TotInvVal: 2625,
        RndOffAmt: 0,
      });
      expect(doc.ItemList[0]).toMatchObject({
        HsnCd: '6201',
        GstRt: 5,
        Qty: 1,
      });

      // The portal's response, as it would come back.
      const irn = 'd'.repeat(64);
      const b64 = (o: object) =>
        Buffer.from(JSON.stringify(o)).toString('base64url');
      const qr = `${b64({ alg: 'RS256' })}.${b64({
        data: JSON.stringify({
          SellerGstin: doc.SellerDtls.Gstin,
          BuyerGstin: B2B_GSTIN,
          DocNo: doc.DocDtls.No,
          DocTyp: 'INV',
          DocDt: doc.DocDtls.Dt,
          TotInvVal: 2625,
          ItemCnt: 1,
          MainHsnCode: '6201',
          Irn: irn,
        }),
        iss: 'NIC',
      })}.c2ln`;
      const response = [
        {
          AckNo: 112610000000777,
          AckDt: '2026-10-25 15:18:00',
          Irn: irn,
          SignedQRCode: qr,
          Status: 'ACT',
        },
      ];
      const res = await docs.importResponse(businessId, ownerId, {
        buffer: Buffer.from(JSON.stringify(response)),
        originalname: 'response.json',
      });
      expect(res.counts).toMatchObject({ generated: 1, error: 0 });

      const order = await prisma.order.findUniqueOrThrow({
        where: { id: b2bSale.id },
      });
      expect(order).toMatchObject({ irn, einvoiceStatus: 'generated' });
      // TAX-3: nothing left to report, even 21 days on.
      const later = await einvoice.summary(
        businessId,
        new Date(Date.now() + 21 * 86_400_000),
      );
      expect(later).toMatchObject({ pending: 0, warn: 0 });

      // The invoice prints the signed QR with the IRN and acknowledgement.
      const receipt = (await s.orders.getOrderReceipt(businessId, b2bSale.id))
        .receipt;
      expect(receipt.einvoice).toEqual({
        irn,
        ackNo: '112610000000777',
        ackDate: '25-10-2026 15:18',
        signedQrCode: qr,
      });
      (s.orders as unknown as { printService: PrintService }).printService =
        new PrintService();
      const thermal = await s.orders.getThermalReceiptData(
        businessId,
        b2bSale.id,
      );
      expect(thermal.includes(Buffer.from([0x1d, 0x28, 0x6b]))).toBe(true);
      expect(thermal.includes(Buffer.from(qr, 'latin1'))).toBe(true);
      expect(thermal.toString('latin1')).toContain(irn.slice(0, 32));
      expect(thermal.toString('latin1')).toContain('Ack No: 112610000000777');
    });

    it('12. RX-25: a B2B sale over the state limit gets its e-way bill from the bulk file, and the invoice prints it', async () => {
      // A shop under ₹5 crore AATO: no e-invoicing, so the e-way bill goes
      // through the e-way bill portal's bulk file.
      const biz = await prisma.business.findUniqueOrThrow({
        where: { id: businessId },
      });
      const st = biz.settings as { tax: Record<string, unknown> };
      await prisma.business.update({
        where: { id: businessId },
        data: {
          settings: {
            ...st,
            tax: { ...st.tax, gstConfig: { eInvoiceEnabled: false } },
          } as object,
        },
      });
      await prisma.inventoryItem.update({
        where: { id: v['BLK-XL'].stockId },
        data: { stockBase: { increment: 40 } },
      });
      const res = (await s.orders.createOrder(
        businessId,
        ownerId,
        'Owner',
        {
          orderType: 'counter',
          idempotencyKey: `golden-r-${run}-ewb`,
          items: [{ ...lineOf('BLK-XL'), quantity: 30 }],
          customerId: b2bBuyerId,
          settle: { payments: [{ method: 'upi', amount: 116820 }] },
        } as never,
        { actorRole: 'restaurant_owner', quota },
      )) as any;
      const sale = await prisma.order.findFirstOrThrow({
        where: { id: res.order.id, businessId },
      });
      money += 116820;
      expect((sale.pricing as any).total).toBe(116820);

      const ewb = new EwayBillService(prisma, s.tax);
      const range = { from: today(), to: today() };
      const view = await ewb.documents(businessId, ownerId, range);
      // Only this sale: the ₹2,625 B2B sale is under the ₹1 lakh limit.
      expect(view.documents).toHaveLength(1);
      expect(view.documents[0]).toMatchObject({
        orderId: sale.id,
        required: true,
        interState: false,
        threshold: 100_000,
        consignmentValue: 116820,
        channel: 'ewb_portal',
        status: 'pending',
      });
      await ewb.saveTransport(businessId, ownerId, 'order', sale.id, {
        distanceKm: 12,
        mode: '1',
        vehicleNo: 'MH12GR2026',
        vehicleType: 'R',
      });
      const out = await ewb.exportBulk(businessId, ownerId, range);
      const validate = new Ajv({
        strict: false,
        allErrors: true,
        unicodeRegExp: false,
        multipleOfPrecision: 8,
      }).compile(nicEwbBulkSchema());
      if (!validate(out.file)) {
        throw new Error(JSON.stringify(validate.errors, null, 2));
      }
      const bill = out.file.billLists[0] as any;
      // TAX-1/TAX-2: ₹3,894 is ₹3,300 + 18 % (over the ₹2,500 slab edge),
      // inside the tag price; the bill is the invoice to the paisa.
      expect(bill).toMatchObject({
        docNo: sale.invoiceNumber,
        fromGstin: '27AAPFU0939F1ZV',
        toGstin: B2B_GSTIN,
        fromStateCode: 27,
        toStateCode: 27,
        totalValue: 99000,
        cgstValue: 8910,
        sgstValue: 8910,
        totInvValue: 116820,
        vehicleNo: 'MH12GR2026',
        transDistance: 12,
        mainHsnCode: '6201',
      });
      expect(
        Math.round(
          (bill.totalValue + bill.cgstValue + bill.sgstValue + bill.OthValue) *
            100,
        ),
      ).toBe(11682000);
      expect(bill.itemList).toEqual([
        expect.objectContaining({
          hsnCode: '6201',
          quantity: 30,
          qtyUnit: 'NOS',
          taxableAmount: 99000,
          cgstRate: 9,
          sgstRate: 9,
        }),
      ]);

      // The portal's result, as it comes back.
      const imported = await ewb.importResponse(businessId, ownerId, {
        buffer: Buffer.from(
          JSON.stringify([
            {
              docNo: sale.invoiceNumber,
              ewayBillNo: 271008682026,
              ewayBillDate: '25/10/2026  10:30:00 AM',
              validUpto: '26/10/2026  11:59:00 PM',
              totInvValue: 116820,
            },
          ]),
        ),
        originalname: 'ewb-result.json',
      });
      expect(imported.counts).toMatchObject({ generated: 1, error: 0 });
      const after = await prisma.order.findFirstOrThrow({
        where: { id: sale.id, businessId },
      });
      expect(after.ewayBillNumber).toBe('271008682026');

      // The invoice prints the e-way bill number and its validity.
      const receipt = (await s.orders.getOrderReceipt(businessId, sale.id))
        .receipt;
      expect(receipt.ewayBill).toEqual({
        number: '271008682026',
        date: '25-10-2026 10:30',
        validUntil: '26-10-2026 23:59',
      });
      const thermal = await s.orders.getThermalReceiptData(businessId, sale.id);
      expect(thermal.toString('latin1')).toContain('E-way bill: 271008682026');
      expect(thermal.toString('latin1')).toContain(
        'Valid until: 26-10-2026 23:59',
      );
    });

    it('13. RX-20: a line discount before the tax, the salesperson earns on the net taxable value, a return reverses it', async () => {
      // The cashier is on the team, on 2% commission.
      await prisma.businessUser.create({
        data: {
          businessId,
          userId: staffId,
          role: 'staff',
          commissionType: 'percentage',
          commissionValue: 2,
        },
      });
      const line = {
        ...lineOf('IND-M'),
        discount: { type: 'percentage', value: 15 },
      };
      // ₹2,625 less 15% = ₹2,231.25 at the tag (GST inside), 5%: CGST and
      // SGST are rounded one by one (₹53.13 each, statutory), so the taxable
      // value takes the paisa residual: ₹2,124.99.
      const quote = await s.orders.quoteOrder(
        businessId,
        { orderType: 'counter', items: [line], salesStaffId: staffId } as never,
        { role: 'restaurant_owner', userId: ownerId },
      );
      expect(quote.pricing).toMatchObject({
        subtotal: 2231.25,
        lineDiscountAmount: 393.75,
        total: 2231.25,
      });
      expect(quote.lines[0]).toMatchObject({
        totalPrice: 2625,
        lineDiscountAmount: 393.75,
      });

      const stockBefore = await stock('IND-M');
      const counted = await countQueries(() =>
        s.orders.createOrder(
          businessId,
          ownerId,
          'Owner',
          {
            orderType: 'counter',
            idempotencyKey: `golden-r-${run}-rx20-${randomUUID().slice(0, 8)}`,
            items: [line],
            salesStaffId: staffId,
            settle: {
              payments: [
                { method: 'cash', amount: 2231.25, cashReceived: 2231.25 },
              ],
            },
          } as never,
          { actorRole: 'restaurant_owner', quota },
        ),
      );
      // An instant sale naming a salesperson: the team read and the
      // commission category read are its only additions (measured 45; the
      // first sale of the period above is 61).
      withinBudget(
        'instant sale with line discount + salesperson',
        47,
        counted,
      );
      cash += 2231.25;
      money += 2231.25;
      const sale = await prisma.order.findFirstOrThrow({
        where: { id: (counted.result as any).order.id, businessId },
      });
      const pricing = sale.pricing as any;
      expect(sale.salesStaffId).toBe(staffId);
      expect(pricing).toMatchObject({
        subtotal: 2231.25,
        lineDiscountAmount: 393.75,
        total: 2231.25,
      });
      const item = (sale.items as any[])[0];
      expect(item).toMatchObject({
        totalPrice: 2625,
        lineDiscount: { type: 'percentage', value: 15, amount: 393.75 },
      });
      const taxed = pricing.taxBreakdown.items[0];
      expect(taxed).toMatchObject({
        taxRate: 5,
        taxableValue: 2124.99,
        totalTax: 106.26,
      });
      expect(await stock('IND-M')).toBe(stockBefore - 1);

      // The salesperson earned 2% of the net taxable value of the line.
      const member = await prisma.businessUser.findFirstOrThrow({
        where: { businessId, userId: staffId },
        select: { id: true },
      });
      const earned = await prisma.staffCommission.findMany({
        where: { businessId, orderId: sale.id },
      });
      expect(earned).toHaveLength(1);
      expect(earned[0]).toMatchObject({
        businessUserId: member.id,
        orderLineId: item.id,
        source: 'staff',
        salesReturnId: null,
      });
      expect(Number(earned[0].basisAmount)).toBe(2124.99);
      expect(Number(earned[0].amount)).toBe(42.5);

      // The salesperson filter finds the sale.
      const listed = await s.orders.getOrders(businessId, {
        salesStaffId: staffId,
      } as never);
      expect(
        ((listed as any).orders ?? listed).map((o: any) => o.id),
      ).toContain(sale.id);
      // The receipt names the salesperson and the line discount.
      const { receipt } = await s.orders.getOrderReceipt(businessId, sale.id);
      expect(receipt.order.salespeople).toEqual(['Cashier']);
      expect(receipt.lines[0]).toMatchObject({
        totalPrice: 2625,
        lineDiscount: 393.75,
      });

      // The return is valued from the stored line pricing (after the line
      // discount) and takes the commission back in its transaction.
      const back = (await returns.createReturn(
        businessId,
        ownerId,
        {
          orderId: sale.id,
          lines: [{ orderLineId: item.id, qty: 1, restock: true }],
          refundMethod: 'cash',
          idempotencyKey: `golden-r-rx20-ret-${randomUUID()}`,
        } as never,
        undefined,
        { role: 'restaurant_owner' },
      )) as any;
      cash -= 2231.25;
      money -= 2231.25;
      expect(back.salesReturn).toMatchObject({
        taxableValue: '2124.99',
        totalValue: '2231.25',
      });
      const rows = await prisma.staffCommission.findMany({
        where: { businessId, orderId: sale.id },
        orderBy: { createdAt: 'asc' },
      });
      expect(rows).toHaveLength(2);
      expect(rows[1]).toMatchObject({
        businessUserId: member.id,
        orderLineId: item.id,
        salesReturnId: back.salesReturn.id,
      });
      expect(Number(rows[1].amount)).toBe(-42.5);
      expect(Number(rows[1].basisAmount)).toBe(-2124.99);
      // Net for the period: nothing.
      const net = rows.reduce((sum, r) => sum + Number(r.amount), 0);
      expect(net).toBe(0);
    });

    it('14. RX-26: the month’s GSTR-1 has the B2B invoices (the e-invoiced one with its IRN), the B2C summary net of the returns, the credit notes in Table 13, and equals the GST summary', async () => {
      const month = today().slice(0, 7);
      const gstr1 = new Gstr1Service(prisma, s.tax);
      const out = await gstr1.file(businessId, ownerId, month);
      const sum = out.summary;
      // The file is the GSTN offline-tool shape (schema v4.1).
      const validate = new Ajv({
        strict: false,
        allErrors: true,
        unicodeRegExp: false,
        multipleOfPrecision: 9,
      }).compile(
        JSON.parse(
          readFileSync(
            join(
              __dirname,
              '../src/modules/tax/gstr1/schema/gstn-gstr1-save-v4.1-schema.json',
            ),
            'utf8',
          ),
        ),
      );
      if (!validate(out.file)) {
        throw new Error(JSON.stringify(validate.errors?.slice(0, 5)));
      }
      // B2B: both sales to the registered buyer under one GSTIN; the one
      // the IRP acknowledged (11) carries its IRN, the e-way bill sale (12)
      // was not e-invoiced.
      expect(out.file.b2b).toHaveLength(1);
      expect(out.file.b2b![0].ctin).toBe(B2B_GSTIN);
      const b2bInv = out.file.b2b![0].inv;
      expect(b2bInv).toEqual([
        expect.objectContaining({
          inum: b2bSale.invoiceNumber,
          val: 2625,
          srctyp: 'e-Invoice',
        }),
        expect.objectContaining({ inum: 'INV2627/000004', val: 116820 }),
      ]);
      expect(b2bInv[1]).not.toHaveProperty('irn');
      // B2C small: the walk-in sales less the returns, per rate.
      expect(out.file.b2cs?.length).toBeGreaterThan(0);
      // CDNR: the RX-19 return of the B2B sale (10), in its issue month.
      expect(out.file.cdnr).toEqual([
        {
          ctin: B2B_GSTIN,
          nt: [expect.objectContaining({ ntty: 'C', pos: '27', val: 2625 })],
        },
      ]);
      // Table 13: the invoice series and the credit-note series.
      expect(sum.documents).toEqual([
        expect.objectContaining({
          docNum: 1,
          from: 'INV2627/000001',
          to: 'INV2627/000005',
          total: 5,
          cancelled: 0,
          netIssued: 5,
        }),
        expect.objectContaining({
          docNum: 5,
          // QA-F1 RCP-5: one note per return, so the series ends one earlier.
          from: 'INV2627/C000001',
          to: 'INV2627/C000004',
          total: 4,
          cancelled: 0,
          netIssued: 4,
        }),
      ]);
      // Equal to the GST summary for the same month, to the paisa.
      const gst = await s.tax.getGstSummary(businessId, `${month}-01`, today());
      expect(sum.net.taxableValue).toBe(gst.net.taxableValue);
      expect(sum.net.totalTax).toBe(gst.net.totalTax);
      expect(sum.net.cgst).toBe(gst.net.cgst);
      expect(sum.creditNotes.count).toBe(gst.creditNotes.count);
      expect(sum.reconciliation.matches).toBe(true);
      // The shop's jacket HSN is 4 digits; at ₹10 cr+ AATO 6 are required.
      expect(sum.hsnMinDigits).toBe(6);
      expect(sum.problems).toEqual([
        expect.objectContaining({ code: 'hsn_too_short', examples: ['6201'] }),
      ]);
    });

    it('15. RX-28/29: every document is in the books; the trial balance balances, the journal’s net sales and output tax equal the GST summary, COGS = the sales’ stock rows', async () => {
      const projector = new LedgerProjector(prisma);
      for (let i = 0; i < 10; i++) {
        const t = await projector.drain(500, {
          businessId,
          onError: (k, e) => {
            throw new Error(
              `${k}: ${e instanceof Error ? e.message : 'unknown'}`,
            );
          },
        });
        if (t.units === 0) break;
      }
      const tb = await new LedgerService(prisma).trialBalance(businessId, {
        asOf: today(),
      });
      expect(tb.balanced).toBe(true);
      const net = (pred: (code: string) => boolean) =>
        Number(
          tb.rows
            .filter((r) => pred(r.account.code))
            .reduce((sum, r) => sum + r.credit - r.debit, 0)
            .toFixed(2),
        ) + 0;
      const month = today().slice(0, 7);
      const gst = await s.tax.getGstSummary(businessId, `${month}-01`, today());
      expect(net((c) => c.startsWith('sales'))).toBe(gst.net.taxableValue);
      expect(net((c) => c.startsWith('tax.output.'))).toBe(gst.net.totalTax);
      expect(net((c) => c.startsWith('tax.output.cgst'))).toBe(gst.net.cgst);
      // ORD-5: the exchange credit was issued and spent in full.
      expect(net((c) => c === 'return_credit_liability')).toBe(0);
      // RX-29: perpetual COGS at WAC = the sales' stock ledger rows (sales,
      // reversals and refund restocks), and Stock in hand = Σ stock ledger.
      const [{ cogs, ledger }] = await prisma.$queryRaw<
        { cogs: string; ledger: string }[]
      >`
        SELECT
          (SELECT coalesce(-sum("value"), 0) FROM "stock_transactions"
            WHERE "business_id" = ${businessId} AND "order_id" IS NOT NULL
              AND "kind" IN ('sale', 'sale_reversal', 'return_restock'))::text AS cogs,
          (SELECT coalesce(sum("value"), 0) FROM "stock_transactions"
            WHERE "business_id" = ${businessId})::text AS ledger`;
      expect(Number(cogs)).toBeGreaterThan(0);
      expect(-net((c) => c === 'cogs')).toBe(Number(Number(cogs).toFixed(2)));
      expect(-net((c) => c === 'inventory')).toBe(
        Number(Number(ledger).toFixed(2)),
      );
      const again = await projector.rebuildBusiness(businessId, {
        apply: true,
      });
      expect(again).toMatchObject({ posted: 0, reversed: 0 });
    });

    it('16. RX-21: buy 1 get 1 + a bill tier at the till, GST on the value after them, the free jacket returned for its share', async () => {
      await prisma.business.update({
        where: { id: businessId },
        data: { enabledFeatures: { push: 'promotions' } },
      });
      const schemes = new PromotionService(
        prisma,
        new AuditLogService(prisma),
        {} as never,
      );
      const b1g1 = await schemes.createForBusiness(
        businessId,
        {
          name: 'Jacket buy 1 get 1',
          kind: 'buy_x_get_y',
          buyQty: 1,
          getQty: 1,
          target: { menuItemIds: ['m-jacket'] },
        },
        ownerId,
      );
      const tier = await schemes.createForBusiness(
        businessId,
        {
          name: 'Spend ₹5,000, 5% off',
          kind: 'bill_tier',
          tiers: [{ minSubtotal: 5000, type: 'percentage', value: 5 }],
          stackable: true,
        },
        ownerId,
      );
      // Not running yet: never applied.
      await schemes.createForBusiness(
        businessId,
        {
          name: 'Next year',
          kind: 'percent_off',
          value: 50,
          startsOn: '2099-01-01',
        },
        ownerId,
      );
      expect((await schemes.listForBusiness(businessId)).length).toBe(3);

      const codes: VariantCode[] = ['BLK-M', 'IND-M', 'IND-L'];
      const quote = await s.orders.quoteOrder(
        businessId,
        { orderType: 'counter', items: codes.map(lineOf) } as never,
        { role: 'restaurant_owner', userId: ownerId },
      );
      // Dearest first: 3,540 + 2,625 is the set, the 2,625 free (shared
      // 1,507.30 / 1,117.70); the tier: 5% of what is left (6,165) = 308.25.
      expect(quote.pricing).toMatchObject({
        promotionAmount: 2933.25,
        subtotal: 5856.75,
        total: 5856.75,
      });
      expect(quote.lines.map((l) => l.promotionId)).toEqual([
        b1g1.id,
        b1g1.id,
        tier.id,
      ]);

      const total = 5856.75;
      const sale = await sell(codes, [
        { method: 'cash', amount: total, cashReceived: total },
      ]);
      withinBudget('instant sale with schemes', 50, last);
      cash += total;
      money += total;
      const pricing = sale.pricing as any;
      expect(pricing).toMatchObject({ promotionAmount: 2933.25, total });
      expect(pricing.promotions.map((p: any) => [p.id, p.amount])).toEqual([
        [b1g1.id, 2625],
        [tier.id, 308.25],
      ]);
      const items = sale.items as any[];
      const shares = items.map(
        (i) =>
          Math.round(
            i.promotions.reduce((s: number, p: any) => s + p.amount, 0) * 100,
          ) / 100,
      );
      expect(Math.round(shares.reduce((a, b) => a + b, 0) * 100) / 100).toBe(
        2933.25,
      );
      // GST per line on its value after the schemes (tag prices include it):
      // each line's taxable + tax is exactly what it sold for.
      const breakdown = pricing.taxBreakdown.items as any[];
      items.forEach((item, i) => {
        const b = breakdown.find((x) => x.itemId === item.id);
        expect(Math.round((b.taxableValue + b.totalTax) * 100) / 100).toBe(
          Math.round((item.totalPrice - shares[i]) * 100) / 100,
        );
        // Every piece now sells under ₹2,500 taxable: 5%.
        expect(b.taxRate).toBe(5);
      });

      // The "free" indigo jacket comes back: it refunds its own share of
      // what was paid, not nothing and not the tag.
      const freeLine = items.find((i) => i.variantId === v['IND-M'].id);
      const freeIndex = items.indexOf(freeLine);
      const expected =
        Math.round((freeLine.totalPrice - shares[freeIndex]) * 100) / 100;
      expect(expected).toBeGreaterThan(0);
      expect(expected).toBeLessThan(2625);
      const back = (await returns.createReturn(
        businessId,
        ownerId,
        {
          orderId: sale.id,
          lines: [{ orderLineId: freeLine.id, qty: 1, restock: true }],
          refundMethod: 'cash',
          idempotencyKey: `golden-r-rx21-ret-${randomUUID()}`,
        } as never,
        undefined,
        { role: 'restaurant_owner' },
      )) as any;
      cash -= expected;
      money -= expected;
      expect(Number(back.salesReturn.totalValue)).toBe(expected);

      // RX-22: a second pair under the buy 1 get 1, one line with its own
      // 10% discount on what the scheme left (₹1,312.50 → ₹131.25 off);
      // below the tier. Then the Offers report, read by the real SQL, must
      // say exactly what the invoices hold: bills, units, each scheme's
      // amount, and sales = gross − every scheme share − the line discount.
      const pair = [
        lineOf('IND-M'),
        { ...lineOf('IND-L'), discount: { type: 'percentage', value: 10 } },
      ];
      const pairQuote = await s.orders.quoteOrder(
        businessId,
        { orderType: 'counter', items: pair } as never,
        { role: 'restaurant_owner', userId: ownerId },
      );
      expect(pairQuote.pricing).toMatchObject({
        promotionAmount: 2625,
        lineDiscountAmount: 131.25,
        total: 2493.75,
      });
      // The set is complete; ₹2,625 is left after it, so the stackable 5%
      // tier (on what the set left) is ₹2,375 away.
      expect(
        pairQuote.promotionHints?.map((h) => [
          h.promotionId,
          h.addQty ?? h.addAmount,
        ]),
      ).toEqual([[tier.id, 2375]]);
      // One jacket alone is one short of the set (the till's hint).
      const single = await s.orders.quoteOrder(
        businessId,
        { orderType: 'counter', items: [lineOf('IND-M')] } as never,
        { role: 'restaurant_owner', userId: ownerId },
      );
      expect(
        single.promotionHints?.map((h) => [
          h.promotionId,
          h.addQty ?? h.addAmount,
        ]),
      ).toEqual([
        [b1g1.id, 1],
        [tier.id, 2375],
      ]);
      const pairSale = (await s.orders.createOrder(
        businessId,
        ownerId,
        'Owner',
        {
          orderType: 'counter',
          idempotencyKey: `golden-r-${run}-rx22-${randomUUID().slice(0, 8)}`,
          items: pair,
          settle: {
            payments: [
              { method: 'cash', amount: 2493.75, cashReceived: 2493.75 },
            ],
          },
        } as never,
        { actorRole: 'restaurant_owner', quota },
      )) as any;
      cash += 2493.75;
      money += 2493.75;
      const saved = await Promise.all(
        [sale.id, pairSale.order.id].map((id) =>
          prisma.order.findFirstOrThrow({ where: { id, businessId } }),
        ),
      );
      // The expected figures, worked out here from the invoices' own JSON.
      const want = new Map<
        string,
        { bills: number; units: number; discount: number; sales: number }
      >();
      for (const o of saved) {
        for (const p of (o.pricing as any).promotions ?? []) {
          const w = want.get(p.id) ?? {
            bills: 0,
            units: 0,
            discount: 0,
            sales: 0,
          };
          w.bills += 1;
          w.discount += Math.round(p.amount * 100);
          want.set(p.id, w);
        }
        for (const li of o.items as any[]) {
          if (li.status === 'cancelled' || !li.promotions?.length) continue;
          const off = li.promotions.reduce(
            (t: number, x: any) => t + x.amount,
            0,
          );
          const net = Math.round(
            (li.totalPrice - off - (li.lineDiscount?.amount ?? 0)) * 100,
          );
          for (const sh of li.promotions) {
            const w = want.get(sh.id)!;
            w.units += li.quantity;
            w.sales += net;
          }
        }
      }
      const report = await schemes.reportForBusiness(businessId, {
        period: 'today',
      });
      expect(report.currencies.map((c) => c.currency)).toEqual(['INR']);
      const rows = report.currencies[0].rows;
      expect(rows.map((r) => r.promotionId).sort()).toEqual(
        [b1g1.id, tier.id].sort(),
      );
      for (const r of rows) {
        const w = want.get(r.promotionId)!;
        expect([r.bills, r.units, r.discount, r.sales]).toEqual([
          w.bills,
          w.units,
          w.discount / 100,
          w.sales / 100,
        ]);
      }
      const b1 = rows.find((r) => r.promotionId === b1g1.id)!;
      // Two sets (₹2,625 off each), four jackets; the second pair's sales
      // carry its ₹131.25 line discount: 2,625 − 131.25 = 2,493.75.
      expect([b1.bills, b1.units, b1.discount, b1.scope]).toEqual([
        2,
        4,
        5250,
        'outlet',
      ]);
      expect(report.currencies[0].discount).toBe(5250 + 308.25);
    });

    it('17. RX-12: scan stock audit: zones merge, variance at WAC, owner approval above the threshold, one stock_adjustment', async () => {
      const counts = new CountService(
        prisma,
        new StockAvailabilityService(prisma),
        { emit: () => true } as never,
      );
      const owner = {
        userId: ownerId,
        name: 'Owner',
        role: 'restaurant_owner',
      };
      // The cashier joined the team in 13.
      const cashier = { userId: staffId, name: 'Cashier', role: 'staff' };
      const manager = { ...owner, role: 'manager' };
      // Owner approval above Rs 1,500 of gross variance (set as the owner would).
      const biz = await prisma.business.findUniqueOrThrow({
        where: { id: businessId },
        select: { settings: true },
      });
      const settings = biz.settings as Record<string, any>;
      await prisma.business.update({
        where: { id: businessId },
        data: {
          settings: {
            ...settings,
            inventory: { ...settings.inventory, countApprovalThreshold: 1500 },
          },
        },
      });

      // A cycle count of the jacket style: each variant's stock item.
      const { count } = await counts.start(
        businessId,
        {
          type: 'cycle',
          scope: { styleIds: ['m-jacket'] },
          idempotencyKey: `golden-r-count-${run}`,
        },
        owner,
      );
      expect(count.lineCount).toBe(4);
      expect(count.scope).toEqual({ styleIds: ['m-jacket'] });

      const bookL = await stock('IND-L');
      const bookXl = await stock('BLK-XL');
      // Indigo L: one short. The cashier scans one on Rack A; the owner, on
      // another device, scans the rest in the store room.
      const k1 = `golden-r-scan-${run}-1`;
      const first = await counts.scan(
        businessId,
        count.id,
        { code: barcodeOf(1), zone: 'Rack A', idempotencyKey: k1 },
        cashier,
      );
      // Blind for STAFF: no expected, variance or value.
      expect(first.line).not.toHaveProperty('expectedBase');
      expect(first.line).not.toHaveProperty('varianceValue');
      // A retried scan (lost answer) counts once.
      const again = await counts.scan(
        businessId,
        count.id,
        { code: barcodeOf(1), zone: 'Rack A', idempotencyKey: k1 },
        cashier,
      );
      expect(again.idempotentReplay).toBe(true);
      await counts.scan(
        businessId,
        count.id,
        {
          code: barcodeOf(1),
          zone: 'Store room',
          qty: bookL - 2,
          idempotencyKey: `golden-r-scan-${run}-2`,
        },
        owner,
      );
      // Black XL: one more than the books, scanned by SKU.
      await counts.scan(
        businessId,
        count.id,
        {
          code: `DJ-BLK-XL-${run}`,
          zone: 'Rack A',
          qty: bookXl + 1,
          idempotencyKey: `golden-r-scan-${run}-3`,
        },
        cashier,
      );

      const review = await counts.get(businessId, count.id, manager);
      const lineL = review.lines.find(
        (l) => l.inventoryItemId === v['IND-L'].stockId,
      )!;
      const lineXl = review.lines.find(
        (l) => l.inventoryItemId === v['BLK-XL'].stockId,
      )!;
      expect(lineL).toMatchObject({
        countedBase: (bookL - 1).toFixed(3),
        scannedBase: (bookL - 1).toFixed(3),
        varianceBase: '-1.000',
        withinTolerance: false,
        zones: [
          { zone: 'Rack A', qtyBase: '1.000', scans: 1 },
          { zone: 'Store room', qtyBase: (bookL - 2).toFixed(3), scans: 1 },
        ],
      });
      expect(lineXl).toMatchObject({ varianceBase: '1.000' });
      const avg = async (code: VariantCode) =>
        Number(
          (
            await prisma.inventoryItem.findUniqueOrThrow({
              where: { id: v[code].stockId },
              select: { avgCostBase: true },
            })
          ).avgCostBase,
        );
      const valueL = -(await avg('IND-L'));
      const valueXl = await avg('BLK-XL');
      expect(Number(lineL.varianceValue)).toBeCloseTo(valueL, 2);
      expect(Number(lineXl.varianceValue)).toBeCloseTo(valueXl, 2);
      // Gross about Rs 2,000 > Rs 1,500: a manager can't post it, the owner can.
      expect(review).toMatchObject({
        canPost: false,
        postBlockedCode: 'STOCK_AUDIT_APPROVAL_REQUIRED',
        needsOwnerApproval: true,
      });
      const reasons = [
        { inventoryItemId: v['IND-L'].stockId, reasonCode: 'damaged' as const },
        { inventoryItemId: v['BLK-XL'].stockId, reasonCode: 'found' as const },
      ];
      await expect(
        counts.post(
          businessId,
          count.id,
          { reasons, idempotencyKey: `golden-r-post-${run}-m` },
          manager,
        ),
      ).rejects.toMatchObject({
        response: { code: 'STOCK_AUDIT_APPROVAL_REQUIRED' },
      });
      expect(await stock('IND-L')).toBe(bookL);

      const { count: posted } = await counts.post(
        businessId,
        count.id,
        { reasons, idempotencyKey: `golden-r-post-${run}` },
        owner,
      );
      expect(posted.status).toBe('posted');
      expect(Number(posted.varianceValue)).toBeCloseTo(valueL + valueXl, 2);
      expect(await stock('IND-L')).toBe(bookL - 1);
      expect(await stock('BLK-XL')).toBe(bookXl + 1);
      const rows = await prisma.stockTransaction.findMany({
        where: { businessId, kind: 'count_variance' },
        select: { inventoryItemId: true, reasonCode: true, qtyBase: true },
      });
      expect(
        rows
          .map((r) => [r.inventoryItemId, r.reasonCode, Number(r.qtyBase)])
          .sort(),
      ).toEqual(
        [
          [v['IND-L'].stockId, 'damaged', -1],
          [v['BLK-XL'].stockId, 'found', 1],
        ].sort(),
      );
      // One accounting row for the adjustment, written with it.
      const outbox = await prisma.accountingOutbox.findMany({
        where: { businessId, docType: 'stock_adjustment' },
      });
      expect(outbox).toEqual([
        expect.objectContaining({ docId: count.id, version: 1 }),
      ]);
      // The uncounted variants were left out (never zeroed).
      const uncounted = review.lines.filter((l) => l.countedBase == null);
      expect(uncounted).toHaveLength(2);
    });

    it('18. RX-33: the day’s rollup carries variant + salesperson and equals the orders; the salesperson report shows the sale and its commission netted by the return', async () => {
      const day = today();
      // As the processor does: recompute the day, then clear the markers it saw.
      await prisma.$transaction(async (tx) => {
        await recomputeSalesDay(tx as never, businessId, day, TZ);
        await tx.salesDailyEvent.deleteMany({
          where: { businessId, businessDay: new Date(`${day}T00:00:00Z`) },
        });
      });
      // Rollup parity vs orders, per (day, currency, salesperson, variant).
      const parity = await rollupParity(prisma, businessId, TZ, day, day);
      expect(parity).toEqual({ days: 1, mismatches: [] });
      const mine = await prisma.salesDailyItem.findMany({
        where: {
          businessId,
          businessDay: new Date(`${day}T00:00:00Z`),
          salesStaffId: staffId,
        },
      });
      expect(mine).toEqual([
        expect.objectContaining({
          variantId: v['IND-M'].id,
          currency: 'INR',
        }),
      ]);
      expect(Number(mine[0].itemValue)).toBe(2625);
      expect(Number(mine[0].lineDiscount)).toBe(393.75);
      // A second recompute writes the same rows (idempotent).
      const again = await rebuildSalesDay(
        (fn) => prisma.$transaction((tx) => fn(tx as never)),
        businessId,
        day,
        TZ,
        { apply: true },
      );
      expect(again).toMatchObject({ changed: false, stale: false });

      // The report (accountant = a payroll role): the salesperson's sale at
      // its net line value, the commission earned and taken back by the
      // return (net 0), every other line under "No salesperson".
      const report = new SalespeopleService(
        prisma,
        new AnalyticsService(prisma, {} as never, {} as never, {} as never),
      );
      const r = await report.getSalespeople(
        businessId,
        { from: day, to: day },
        'accountant',
      );
      expect(r.currencies.map((c) => c.currency)).toEqual(['INR']);
      const inr = r.currencies[0];
      const seller = inr.rows.find((x) => x.staffId === staffId);
      expect(seller).toMatchObject({
        name: 'Cashier',
        quantity: 1,
        grossValue: 2625,
        lineDiscounts: 393.75,
        netValue: 2231.25,
        commission: { earned: 42.5, reversed: 42.5, net: 0, lines: 1 },
      });
      expect(inr.rows.find((x) => x.staffId === null)?.name).toBe(
        'No salesperson',
      );
      // Σ over salespeople = item sales over the day.
      const items = await itemSales(prisma, {
        businessId,
        currency: 'INR',
        window: businessDayWindow(day, TZ),
        limit: 1,
      });
      expect(inr.totalGrossValue).toBeCloseTo(items.totalValue, 2);
      // By variant, for the salesperson.
      const byVariant = await report.getVariants(
        businessId,
        { from: day, to: day, staffId },
        'manager',
      );
      expect(byVariant.currencies[0].rows).toEqual([
        expect.objectContaining({
          variantId: v['IND-M'].id,
          quantity: 1,
          netValue: 2231.25,
        }),
      ]);
      // STAFF never read it.
      await expect(
        report.getSalespeople(businessId, { from: day, to: day }, 'staff'),
      ).rejects.toThrow();
    });

    it('19. RX-48: a gift voucher sold by UPI pays a jacket in part; the jacket comes back to the customer’s store credit, which pays the next one; books balance with no GST on the voucher', async () => {
      const sv = new StoredValueService(prisma, s.drawers);
      const STAFF = { userId: staffId, role: 'staff' };
      const shopper = await prisma.customer.create({
        data: {
          businessId,
          name: `Meera ${run}`,
          createdBy: ownerId,
          ...buildEncryptedCustomerPii({
            phone: '+919800012345',
            email: null,
            address: null,
            taxId: null,
          }),
        } as never,
      });
      // A ₹3,000 voucher sold by UPI: no invoice, no GST, money in UPI.
      const issued = await sv.issueVoucher(
        businessId,
        {
          amount: 3000,
          method: 'upi',
          reference: '445566778899',
          idempotencyKey: `golden-r-${run}-gv`,
        },
        STAFF,
      );
      money += 3000;
      expect(issued.voucher.number).toBe('GV-0001');
      const invoicesBefore = await prisma.order.count({
        where: { businessId, invoiceNumber: { not: null } },
      });
      // IND-L (₹2,625): ₹2,000 from the voucher + ₹625 cash, at the till.
      const sale = await sell(
        ['IND-L'],
        [
          { method: 'gift_voucher', amount: 2000, voucherCode: issued.code },
          { method: 'cash', amount: 625 },
        ],
        { customerId: shopper.id },
      );
      cash += 625;
      money += 625;
      withinBudget('POST orders instant sale (gift_voucher + cash)', 60, last);
      expect(sale.invoiceNumber).toBeTruthy();
      expect(
        await prisma.order.count({
          where: { businessId, invoiceNumber: { not: null } },
        }),
      ).toBe(invoicesBefore + 1);
      expect(
        (await sv.checkVoucher(businessId, { code: issued.code! })).balance,
      ).toBe('1000.00');
      // The jacket back to the customer's store credit (a credit note; the
      // voucher part and the cash part both go to the wallet).
      const ret = await returns.createReturn(
        businessId,
        ownerId,
        {
          orderId: sale.id,
          lines: [
            { orderLineId: lineFor(sale, 'IND-L'), qty: 1, restock: true },
          ],
          refundMethod: 'store_credit',
          idempotencyKey: `golden-r-${run}-ret-wallet`,
        } as never,
        undefined,
        { role: 'restaurant_owner' },
      );
      expect(ret.salesReturn.settlement).toBe('store_credit');
      expect(ret.walletAmount).toBe(2625);
      expect(ret.walletBalanceAfter).toBe(2625);
      expect(
        (await sv.checkVoucher(businessId, { code: issued.code! })).balance,
      ).toBe('1000.00');
      // The wallet pays IND-L again in full.
      const again = await sell(
        ['IND-L'],
        [{ method: 'store_credit', amount: 2625 }],
        { customerId: shopper.id },
      );
      expect(again.paymentStatus).toBe('paid');
      expect((await sv.walletBalance(businessId, shopper.id)).balance).toBe(
        '0.00',
      );
      // The drawer holds only real cash.
      expect((await drawer()).expectedAmount).toBeCloseTo(OPENING + cash, 2);
      // Books: balanced; the voucher liability = its balance; no tax line on
      // the voucher's own entries.
      const projector = new LedgerProjector(prisma);
      for (let i = 0; i < 10; i++) {
        const t = await projector.drain(500, { businessId });
        if (t.units === 0) break;
      }
      const tb = await new LedgerService(prisma).trialBalance(businessId, {
        asOf: new Intl.DateTimeFormat('en-CA', { timeZone: TZ }).format(
          new Date(Date.now() + 86_400_000),
        ),
      });
      expect(tb.balanced).toBe(true);
      const liability = (code: string) => {
        const r = tb.rows.find((x) => x.account.code === code);
        return r ? Math.round((r.credit - r.debit) * 100) / 100 : 0;
      };
      // ₹1,000 still on the voucher; the wallet took the whole return
      // (its voucher and cash parts alike) and the next sale spent it.
      expect(liability('gift_voucher_liability')).toBe(1000);
      expect(liability('wallet_liability')).toBe(0);
      const taxed = await prisma.journalLine.count({
        where: {
          businessId,
          account: { code: { startsWith: 'tax.' } },
          entry: { sourceType: { in: ['gift_voucher', 'wallet_entry'] } },
        },
      });
      expect(taxed).toBe(0);
    });

    it('20. RX-46: retail reports: valuation = the stock ledger = the books, ageing adds up to it, ABC = item sales, size curve = units sold, STAFF refused', async () => {
      const day = today();
      const reports = new RetailReportsService(
        prisma,
        new AnalyticsService(prisma, {} as never, {} as never, {} as never),
      );
      // Make sure every stock document is in the books (test 15 drained;
      // later tests moved stock again).
      const projector = new LedgerProjector(prisma);
      for (let i = 0; i < 10; i++) {
        const t = await projector.drain(500, { businessId });
        if (t.units === 0) break;
      }
      const val = await reports.valuation(businessId, {}, 'accountant');
      const [{ valuation, ledger }] = await prisma.$queryRaw<
        { valuation: string; ledger: string }[]
      >`
        SELECT
          (SELECT coalesce(sum(round(greatest("stock_base", 0) * "avg_cost_base", 2)), 0)
             FROM "inventory_items" WHERE "business_id" = ${businessId})::text AS valuation,
          (SELECT coalesce(sum("value"), 0) FROM "stock_transactions"
            WHERE "business_id" = ${businessId})::text AS ledger`;
      expect(val.totalValue).toBe(Number(Number(valuation).toFixed(2)));
      expect(val.parity.stockLedger).toBe(Number(Number(ledger).toFixed(2)));
      expect(val.parity.books).toBe(val.parity.stockLedger);
      expect(val.parity.booksDifference).toBe(0);
      expect(val.parity.pendingDocuments).toBe(0);
      // The setup typed opening stock in without a movement: those items
      // explain the valuation/ledger gap, the rest is rounding.
      expect(val.parity.offLedgerItems).toBeGreaterThan(0);
      expect(Math.abs(val.parity.roundingDifference)).toBeLessThan(0.05);
      expect(val.parity.ledgerDifference).toBeCloseTo(
        val.parity.offLedgerDifference + val.parity.roundingDifference,
        2,
      );
      // By style the same total, split differently.
      const byStyle = await reports.valuation(
        businessId,
        { by: 'style' },
        'manager',
      );
      expect(
        Number(byStyle.rows.reduce((t, r) => t + r.value, 0).toFixed(2)),
      ).toBe(val.totalValue);

      // Ageing: everything on hand was received today (or has no receipt),
      // and the buckets add up to the valuation.
      const age = await reports.ageing(businessId, {}, 'manager');
      const t = age.total;
      expect(
        Number(
          (t.bucketValue.reduce((a, b) => a + b, 0) + t.unknownValue).toFixed(
            2,
          ),
        ),
      ).toBe(val.totalValue);

      // ABC by revenue: the day's net item sales (line value − line discounts).
      const abc = await reports.abc(
        businessId,
        { from: day, to: day, by: 'variant' },
        'manager',
      );
      const inr = abc.currencies.find((c) => c.currency === 'INR');
      expect(inr).toBeDefined();
      const items = await itemSales(prisma, {
        businessId,
        currency: 'INR',
        window: businessDayWindow(day, TZ),
        limit: 1,
      });
      const [{ discount }] = await prisma.$queryRaw<{ discount: string }[]>`
        SELECT coalesce(sum(d."line_discount"), 0)::text AS discount
          FROM "sales_daily_items" d
         WHERE d."business_id" = ${businessId}
           AND d."business_day" = ${new Date(`${day}T00:00:00Z`)} AND d."currency" = 'INR'`;
      expect(inr!.total).toBeCloseTo(items.totalValue - Number(discount), 2);
      expect(inr!.rows[0].abc).toBe('A');

      // Size curve over every sized style: units sold = sized units on bills.
      const curve = await reports.sizeCurve(
        businessId,
        { from: day, to: day },
        'manager',
      );
      expect(curve.totalSold + curve.unsizedSold).toBeGreaterThan(0);
      expect(curve.rows.every((r) => r.size.length > 0)).toBe(true);

      // Sell-through: sold ≤ opening + received for every style.
      const st = await reports.sellThrough(
        businessId,
        { from: day, to: day },
        'manager',
      );
      for (const r of st.rows) {
        expect(r.sold).toBeLessThanOrEqual(r.opening + r.received);
      }

      // STAFF never read them.
      await expect(
        reports.valuation(businessId, {}, 'staff'),
      ).rejects.toThrow();
      await expect(
        reports.gmroi(businessId, { from: day, to: day }, 'staff'),
      ).rejects.toThrow();
    });

    it('21. RX-49: a jacket sold with a hem charge on its bill → ticket (STAFF) → board → ready texts the customer → collected; a separate charge must be paid before collection', async () => {
      const queued: Array<Record<string, unknown>> = [];
      const notifier = new AlterationNotifierService(
        prisma,
        {
          queueSms: (_b: string, p: Record<string, unknown>) => {
            queued.push(p);
            return Promise.resolve({ id: 'n-1' });
          },
        } as never,
        {
          sendGuestNotice: () =>
            Promise.resolve({ id: 'e-1', suppressed: true }),
        } as never,
      );
      notifier.env = {
        ALTERATION_SMS_ENABLE: 'on',
        SMS_DLT_TEMPLATE_ALTERATION_READY: '1107000000000049',
      };
      const alt = new AlterationService(
        prisma,
        s.menu,
        s.orders,
        s.audit,
        notifier,
      );
      const STAFF = { userId: staffId, name: 'Cashier', role: 'staff' };
      const member = await prisma.businessUser.findFirst({
        where: { businessId, userId: staffId },
      });
      if (!member) {
        await prisma.businessUser.create({
          data: { businessId, userId: staffId, role: 'staff' },
        });
      }
      const shopper = await prisma.customer.create({
        data: {
          businessId,
          name: `Ravi ${run}`,
          createdBy: ownerId,
          ...buildEncryptedCustomerPii({
            phone: '+919800049049',
            email: null,
            address: null,
            taxId: null,
          }),
        } as never,
      });

      // The sale: the jacket at its tag (GST inside) + the hem at ₹150 + 5 %.
      const counted = await countQueries(() =>
        s.orders.createOrder(
          businessId,
          ownerId,
          'Owner',
          {
            orderType: 'counter',
            customerId: shopper.id,
            idempotencyKey: `golden-r-${run}-alt-sale`,
            items: [
              lineOf('IND-M'),
              {
                menuItemId: 'm-hem',
                name: 'Alteration - hem',
                quantity: 1,
                basePrice: 150,
              },
            ],
            settle: { payments: [{ method: 'cash', amount: 2782.5 }] },
          } as never,
          { actorRole: 'restaurant_owner', quota },
        ),
      );
      withinBudget(
        'POST orders instant sale (variant + alteration service)',
        60,
        {
          count: counted.count,
          statements: counted.statements,
        },
      );
      cash += 2782.5;
      money += 2782.5;
      const sale = await prisma.order.findFirstOrThrow({
        where: { id: (counted.result as any).order.id, businessId },
      });
      expect(sale.paymentStatus).toBe('paid');
      expect((sale.pricing as any).total).toBe(2782.5);
      const items = sale.items as Array<{ id: string; menuItemId: string }>;
      const jacketLine = items.find((l) => l.menuItemId === 'm-jacket').id;
      const hemLine = items.find((l) => l.menuItemId === 'm-hem').id;

      // The ticket, by a STAFF member, charged by the hem line.
      const today = new Intl.DateTimeFormat('en-CA', { timeZone: TZ }).format(
        new Date(),
      );
      const ticketDto = {
        idempotencyKey: `golden-r-${run}-alt-1`,
        orderId: sale.id,
        orderItemId: jacketLine,
        work: ['hem', 'sleeves'],
        measurements: [{ label: 'Inseam', value: '31 in' }],
        notes: 'Keep the original stitching',
        tailorName: 'Ramesh Tailors',
        dueDate: today,
        notifyCustomer: true,
        locale: 'hi',
        charge: { mode: 'line', orderItemId: hemLine },
      };
      const ticket = await alt.create(businessId, STAFF, ticketDto as never);
      expect(ticket.number).toBe('ALT-0001');
      // A retry with the same key is the same ticket (no second one).
      expect((await alt.create(businessId, STAFF, ticketDto as never)).id).toBe(
        ticket.id,
      );
      expect(ticket.customer).toEqual({
        id: shopper.id,
        name: `Ravi ${run}`,
        phoneLast4: '9049',
      });
      expect(ticket.charge).toMatchObject({
        mode: 'line',
        orderId: sale.id,
        lineAmount: 150,
        paid: true,
        balanceDue: 0,
      });
      expect(ticket.measurements).toEqual([
        { label: 'Inseam', value: '31 in' },
      ]);
      // Sealed at rest: neither the measurement nor the note is readable.
      const [raw] = await prisma.$queryRaw<
        { measurements: string; notes: string }[]
      >`SELECT measurements, notes FROM alteration_tickets WHERE id = ${ticket.id}`;
      expect(raw.measurements).not.toContain('31 in');
      expect(raw.notes).not.toContain('stitching');
      // The same charge line can't pay for a second ticket.
      await expect(
        alt.create(businessId, STAFF, {
          idempotencyKey: `golden-r-${run}-alt-dup`,
          orderId: sale.id,
          orderItemId: jacketLine,
          work: ['taper'],
          dueDate: today,
          charge: { mode: 'line', orderItemId: hemLine },
        } as never),
      ).rejects.toMatchObject({
        response: { code: 'ALTERATION_CHARGE_INVALID' },
      });

      // The board: received, due today, no measurements in the list.
      const board = await alt.list(businessId, {});
      expect(board.counts.received).toBe(1);
      expect(board.dueToday).toBe(1);
      expect(board.tickets[0]).toMatchObject({
        number: 'ALT-0001',
        dueBucket: 'today',
        measurements: [],
        notes: null,
      });

      // In progress → ready: the customer is texted (they asked), ids only.
      await alt.move(businessId, STAFF, ticket.id, 'in_progress');
      const ready = await alt.move(businessId, STAFF, ticket.id, 'ready');
      expect(ready.status).toBe('ready');
      expect(ready.notifyResult).toBe('sms');
      expect(queued).toHaveLength(1);
      expect(queued[0]).toMatchObject({
        template: 'alteration_ready',
        refs: { ticketId: ticket.id },
        dltTemplateId: '1107000000000049',
      });
      // Send time rebuilds the number and the words from the rows.
      const sms = await notifier.composeSms({
        businessId,
        notificationLogId: 'n-1',
        template: 'alteration_ready',
        refs: { ticketId: ticket.id },
      });
      expect(sms).toMatchObject({ to: '+919800049049' });
      expect((sms as { body: string }).body).toContain('ALT-0001');

      const collected = await alt.collect(businessId, STAFF, ticket.id);
      expect(collected.status).toBe('collected');
      expect((await alt.list(businessId, {})).counts.collected).toBe(1);

      // A second ticket with a separate charge: its own unpaid bill.
      const secondDto = {
        idempotencyKey: `golden-r-${run}-alt-2`,
        orderId: sale.id,
        orderItemId: jacketLine,
        work: ['taper'],
        dueDate: today,
        charge: { mode: 'separate', menuItemId: 'm-hem' },
      };
      const second = await alt.create(businessId, STAFF, secondDto as never);
      // A retry gets the same ticket and the same one bill.
      const billsBefore = await prisma.order.count({ where: { businessId } });
      expect(
        (await alt.create(businessId, STAFF, secondDto as never)).charge
          .orderId,
      ).toBe(second.charge.orderId);
      expect(await prisma.order.count({ where: { businessId } })).toBe(
        billsBefore,
      );
      expect(second.charge).toMatchObject({
        mode: 'separate',
        paid: false,
        balanceDue: 157.5,
      });
      await alt.move(businessId, STAFF, second.id, 'ready');
      await expect(
        alt.collect(businessId, STAFF, second.id),
      ).rejects.toMatchObject({
        response: {
          code: 'ALTERATION_BALANCE_DUE',
          details: { orderId: second.charge.orderId, balanceDue: 157.5 },
        },
      });
      // The normal payment flow settles the charge bill (its own invoice).
      const paid = await s.payments.createPayment(businessId, ownerId, {
        orderId: second.charge.orderId,
        amount: 157.5,
        method: 'cash',
        idempotencyKey: `golden-r-${run}-alt-pay`,
      } as never);
      cash += 157.5;
      money += 157.5;
      expect(paid.orderPaymentStatus).toBe('paid');
      expect((await alt.collect(businessId, STAFF, second.id)).status).toBe(
        'collected',
      );
      // A third ticket with a separate charge, cancelled by the owner: its
      // unpaid bill is cancelled with it, no money moves. A STAFF member may
      // cancel such a fresh, unpaid bill too (what a failed create undoes).
      const third = await alt.create(businessId, STAFF, {
        idempotencyKey: `golden-r-${run}-alt-3`,
        orderId: sale.id,
        orderItemId: jacketLine,
        work: ['buttons'],
        dueDate: today,
        charge: { mode: 'separate', menuItemId: 'm-hem' },
      } as never);
      const cancelled = await alt.cancel(
        businessId,
        { userId: ownerId, name: 'Owner', role: 'restaurant_owner' },
        third.id,
        'Customer changed their mind',
      );
      expect(cancelled.chargeBillLeftOpen).toBe(false);
      expect(cancelled.ticket.status).toBe('cancelled');
      const thirdBill = await prisma.order.findFirstOrThrow({
        where: { id: third.charge.orderId, businessId },
        select: { status: true, paymentStatus: true },
      });
      expect(thirdBill).toEqual({
        status: 'cancelled',
        paymentStatus: 'pending',
      });
      const fourth = await alt.create(businessId, STAFF, {
        idempotencyKey: `golden-r-${run}-alt-4`,
        orderId: sale.id,
        orderItemId: jacketLine,
        work: ['zip'],
        dueDate: today,
        charge: { mode: 'separate', menuItemId: 'm-hem' },
      } as never);
      await s.orders.updateOrderStatus(
        businessId,
        fourth.charge.orderId,
        staffId,
        { status: 'cancelled', reason: 'test: compensating a failed create' },
        { role: 'staff', userId: staffId, name: 'Cashier' },
      );
      // That bill gone, the charge is void: collection needs a manager's waiver.
      await alt.move(businessId, STAFF, fourth.id, 'ready');
      await expect(
        alt.collect(businessId, STAFF, fourth.id, { waiveCharge: true }),
      ).rejects.toMatchObject({ response: { code: 'ALTERATION_CHARGE_VOID' } });
      expect(
        (
          await alt.collect(
            businessId,
            { userId: ownerId, name: 'Owner', role: 'restaurant_owner' },
            fourth.id,
            { waiveCharge: true },
          )
        ).status,
      ).toBe('collected');
      expect((await drawer()).expectedAmount).toBeCloseTo(OPENING + cash, 2);
    });
  },
);
