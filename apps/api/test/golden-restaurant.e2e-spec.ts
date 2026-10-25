// FND-0a golden net: the restaurant money path against a REAL database
// (pos_test), through the real Menu, Order, Payment, Tax, CashDrawer,
// inventory and QR services (helpers/golden-services.ts). It freezes today's
// outputs so the foundations PRs (rename, relational catalog, order core) are
// judged against them. A changed number here is a behaviour change: never
// "fix" a golden to match new code without saying why in the PR.
//
// 1. POS order: a coffee with a size and an add-on, a dosa → priced from the
//    menu, GST 5 % split CGST/SGST per line (per-head rounding is statutory).
// 2. KOT: kitchen lines stamped, audited.
// 3. Cash + UPI split → paid in full, invoiced (one number, the tax point).
// 4. Partial refund with "return to stock": a return_restock ledger row, the
//    stock back, a credit note.
// 5. QR guest order at a table → pending approval, server-priced.
// 6. Offline replay of an `order.create` citing the older menu revision:
//    an honest captured price is charged from that revision's price book; a
//    captured price the book never held is re-priced to today's menu.
// 7. Query budgets (helpers/query-count.ts) for POST orders, POST
//    orders/:id/items (a round, with and without its idempotency key),
//    GET menu, GET home and GET public/order/:slug/menu; and the round key
//    on the real database (replay, reuse 409, concurrent copies).
//
// Opt-in, and it refuses any database but pos_test:
//
//   DATABASE_URL=<pos_test url> pnpm --filter api exec jest \
//     --config ./test/jest-e2e.json test/golden-restaurant.e2e-spec.ts
import { randomBytes, randomUUID } from 'crypto';

process.env.FIELD_ENCRYPTION_KEY ??= randomBytes(32).toString('hex');
process.env.BLIND_INDEX_KEY ??= randomBytes(32).toString('hex');

import { PrismaService } from 'src/modules/prisma/prisma.service';
import { recordMenuRevision } from 'src/lib/sync/price-book';
import { seedCatalogFromBlob } from './helpers/seed-catalog';
import { createOfflineContext } from 'src/lib/sync/offline-context';
import { orderQuotaHintOf, resolveEntitlement } from 'src/lib/billing';
import { AnalyticsService } from 'src/modules/analytics/analytics.service';
import { HomeService } from 'src/modules/analytics/home.service';
import { getDefaultFeatures } from '@ocopus/domain';
import { goldenServices, type GoldenServices } from './helpers/golden-services';
import { countQueries, describeStatements } from './helpers/query-count';
import { purgeBusinesses, rowsLeft } from './helpers/golden-cleanup';

const url = process.env.DATABASE_URL ?? '';
const enabled = /\/pos_test(\?|$)/.test(url);
const d = enabled ? describe : describe.skip;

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

/** Revision 1 of the menu. Prices chosen so per-head GST rounding shows. */
const GOLDEN_MENU = {
  categories: [
    { id: 'c-hot', name: 'Hot drinks', requiresKitchen: true, isActive: true },
    { id: 'c-food', name: 'Food', requiresKitchen: true, isActive: true },
    { id: 'c-cold', name: 'Bottled', requiresKitchen: false, isActive: true },
  ],
  items: [
    {
      id: 'm-coffee',
      categoryId: 'c-hot',
      name: 'Filter Coffee',
      price: 105,
      isAvailable: true,
      modifiers: {
        sizes: [
          { id: 's-reg', name: 'Regular', price: 0 },
          { id: 's-lg', name: 'Large', price: 30 },
        ],
        addOns: [{ id: 'a-shot', name: 'Extra shot', price: 25 }],
      },
    },
    {
      id: 'm-dosa',
      categoryId: 'c-food',
      name: 'Masala Dosa',
      price: 149,
      isAvailable: true,
    },
    {
      id: 'm-water',
      categoryId: 'c-cold',
      name: 'Water',
      price: 20,
      isAvailable: true,
    },
  ],
  modifierGroups: [],
  groups: [],
};

d('FND-0a golden restaurant flow on pos_test', () => {
  let prisma: PrismaService;
  let s: GoldenServices;
  const run = randomUUID().slice(0, 8);
  const ownerId = randomUUID();
  const businessId = randomUUID();
  const slug = `golden-r-${run}`;
  const tableId = randomUUID();
  const tableToken = `qr${run}token`;
  const drawerId = randomUUID();
  const beansId = randomUUID();
  const deviceId = randomUUID();

  // Carried between the steps (the flow is one story).
  let posOrderId = '';
  let coffeeLineId = '';
  let cashPaymentId = '';

  beforeAll(async () => {
    prisma = new PrismaService();
    await prisma.$connect();
    s = goldenServices(prisma);
    await prisma.user.create({
      data: {
        id: ownerId,
        email: `golden-r-${run}@example.test`,
        name: 'Owner',
      },
    });
    await prisma.business.create({
      data: {
        id: businessId,
        name: `Golden Cafe ${run}`,
        slug,
        type: 'restaurant',
        timezone: 'Asia/Kolkata',
        currency: 'INR',
        ownerId,
        address: { country: 'IN', state: 'Maharashtra', city: 'Pune' },
        contact: {},
        businessInfo: {},
        enabledFeatures: [
          'pos',
          'orders',
          'menu',
          'kds',
          'tables',
          'qr-ordering',
          'inventory',
        ],
        settings: {
          businessHours: OPEN_ALL_WEEK,
          tax: {
            enabled: true,
            regime: 'gst_india',
            regionCode: '27',
            defaultTaxRate: 5,
            invoicePrefix: 'INV',
            financialYearStart: 4,
          },
          ordering: { selfOrderEnabled: true },
          inventory: { deductFromSales: true },
        },
      },
    });
    await prisma.businessUser.create({
      data: {
        businessId,
        userId: ownerId,
        role: 'restaurant_owner',
      },
    });
    // The plan: QR ordering granted (a Free business is view-only).
    await prisma.businessFeatureGrant.create({
      data: {
        businessId,
        slug: 'qr-ordering',
        source: 'grandfather',
        expiresAt: new Date(Date.now() + 90 * 86_400_000),
        createdBy: 'test:fnd-0a',
      },
    });
    // Menu revision 1 and its price book, as a catalog write commits them.
    // CAT-7a: the catalog is rows only.
    const menu = await seedCatalogFromBlob(prisma, businessId, GOLDEN_MENU);
    await recordMenuRevision(prisma, businessId, menu.revision, GOLDEN_MENU);
    // Stock: 1 kg of beans, 18 g per coffee.
    await prisma.inventoryItem.create({
      data: {
        id: beansId,
        businessId,
        name: 'Coffee beans',
        sku: `BEANS-${run}`,
        category: 'beverages',
        currentStock: 1000,
        minimumStock: 0,
        unit: 'g',
        costPerUnit: 1,
        totalValue: 1000,
        baseUnit: 'g',
        displayUnit: 'g',
        stockBase: 1000,
        avgCostBase: 1,
      },
    });
    const recipe = await prisma.recipe.create({
      data: {
        businessId,
        ownerType: 'catalog_item',
        menuItemId: 'm-coffee',
      },
    });
    await prisma.recipeLine.create({
      data: {
        businessId,
        recipeId: recipe.id,
        inventoryItemId: beansId,
        qty: 18,
        unit: 'g',
        qtyBase: 18,
      },
    });
    await prisma.table.create({
      data: {
        id: tableId,
        businessId,
        tableNumber: 'T1',
        displayName: 'Table 1',
        capacity: 4,
        position: { x: 0, y: 0 },
        settings: {},
        qrToken: tableToken,
      },
    });
    // The till that captured the offline commands (sync_commands FK).
    await prisma.device.create({
      data: {
        id: deviceId,
        businessId,
        kind: 'shared',
        name: 'Till A',
        platform: 'android',
        publicKey: 'test-key',
        keyAlgorithm: 'p256',
        mode: 'counter',
        registeredBy: ownerId,
      },
    });
    await prisma.cashDrawerSession.create({
      data: {
        id: drawerId,
        businessId,
        openedById: ownerId,
        status: 'open',
        openingAmount: 1000,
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

  const loadOrder = (id: string) =>
    prisma.order.findFirstOrThrow({ where: { id, businessId } });
  type Line = {
    id: string;
    menuItemId: string;
    name: string;
    quantity: number;
    basePrice: number;
    totalPrice: number;
    taxRate: number;
    status: string;
    modifiers?: unknown;
    kotPrintedAt?: string;
    stock?: { parts: Array<{ inventoryItemId: string; qtyBase: string }> };
  };
  const linesOf = (items: unknown) => items as Line[];
  /**
   * The pricing without per-order ids (breakdown lines carry line ids) and
   * without the order's own clock (TAX-1: the rate-rule stamp's supply time).
   */
  const pricingShape = (pricing: unknown) =>
    JSON.parse(
      JSON.stringify(pricing)
        .replace(/"itemId":"[^"]+"/g, '"itemId":"<line>"')
        .replace(
          /"supplyAt":"\d{4}-\d{2}-\d{2}T[^"]+Z"/g,
          '"supplyAt":"<instant>"',
        ),
    ) as Record<string, unknown>;
  const ledger = async () =>
    (
      await prisma.stockTransaction.findMany({
        where: { businessId },
        select: {
          kind: true,
          qtyBase: true,
          orderLineId: true,
          stockAfterBase: true,
        },
        orderBy: { createdAt: 'asc' },
      })
    ).map((l) => ({
      ...l,
      qtyBase: String(l.qtyBase),
      stockAfterBase: String(l.stockAfterBase),
    }));

  const POS_BODY = () =>
    ({
      orderType: 'takeaway',
      idempotencyKey: `golden-pos-${run}`,
      items: [
        {
          menuItemId: 'm-coffee',
          name: 'Filter Coffee',
          quantity: 2,
          basePrice: 105,
          modifiers: {
            size: { id: 's-lg', price: 30 },
            addOns: [{ id: 'a-shot', price: 25 }],
          },
        },
        {
          menuItemId: 'm-dosa',
          name: 'Masala Dosa',
          quantity: 1,
          basePrice: 149,
        },
      ],
    }) as never;

  /** GST 5 % intra-state (MH, 27): CGST and SGST each rounded per line. */
  const POS_PRICING = {
    subtotal: 469,
    discountAmount: 0,
    serviceCharge: 0,
    taxRate: 5,
    taxAmount: 23.46,
    total: 492.46,
    taxContext: {
      mode: 'regime',
      regime: 'gst_india',
      regionCode: '27',
      placeOfSupply: '27',
      // TAX-1: the rate-rule set the order is priced under (no line matches
      // a rule here, so the money is as before).
      taxRules: { set: 'in-gst', version: 1, supplyAt: '<instant>' },
    },
    taxBreakdown: {
      regime: 'gst_india',
      totalTax: 23.46,
      metadata: {
        isInterState: false,
        businessState: '27',
        placeOfSupply: '27',
      },
      items: [
        {
          itemId: '<line>',
          itemName: 'Filter Coffee',
          taxRate: 5,
          taxableValue: 320,
          totalTax: 16,
          components: [
            { name: 'CGST', rate: 2.5, amount: 8 },
            { name: 'SGST', rate: 2.5, amount: 8 },
          ],
        },
        {
          // 149 × 2.5 % = 3.725 → 3.73 per head (7.46, not 7.45): statutory.
          itemId: '<line>',
          itemName: 'Masala Dosa',
          taxRate: 5,
          taxableValue: 149,
          totalTax: 7.46,
          components: [
            { name: 'CGST', rate: 2.5, amount: 3.73 },
            { name: 'SGST', rate: 2.5, amount: 3.73 },
          ],
        },
      ],
      rateSummary: [
        {
          rate: 5,
          total: 23.46,
          taxableValue: 469,
          components: { CGST: 11.73, SGST: 11.73 },
        },
      ],
      componentTotals: { CGST: 11.73, SGST: 11.73 },
    },
  };

  it('1. POS order: size + add-on priced from the menu, GST split per line, stock taken', async () => {
    const res = await s.orders.createOrder(
      businessId,
      ownerId,
      'Owner',
      POS_BODY(),
      { actorRole: 'restaurant_owner' },
    );
    posOrderId = res.order.id;
    const row = await loadOrder(posOrderId);
    expect(row).toMatchObject({
      status: 'active',
      paymentStatus: 'pending',
      orderType: 'takeaway',
      orderSource: 'pos',
      currency: 'INR',
      dailyNumber: 1,
    });
    expect(Number(row.balanceDue)).toBe(492.46);
    const lines = linesOf(row.items);
    expect(
      lines.map((l) => ({
        menuItemId: l.menuItemId,
        name: l.name,
        quantity: l.quantity,
        basePrice: l.basePrice,
        totalPrice: l.totalPrice,
        taxRate: l.taxRate,
        status: l.status,
        modifiers: l.modifiers,
      })),
    ).toEqual([
      {
        menuItemId: 'm-coffee',
        name: 'Filter Coffee',
        quantity: 2,
        basePrice: 105,
        // (105 + 30 + 25) × 2: option names and prices from the menu.
        totalPrice: 320,
        taxRate: 5,
        status: 'pending',
        modifiers: {
          size: { id: 's-lg', name: 'Large', price: 30 },
          addOns: [{ id: 'a-shot', name: 'Extra shot', price: 25 }],
        },
      },
      {
        menuItemId: 'm-dosa',
        name: 'Masala Dosa',
        quantity: 1,
        basePrice: 149,
        totalPrice: 149,
        taxRate: 5,
        status: 'pending',
        modifiers: undefined,
      },
    ]);
    expect(pricingShape(row.pricing)).toEqual(POS_PRICING);
    coffeeLineId = lines[0].id;

    // The recipe snapshot is pinned on the line and the sale is on the
    // ledger inside the order transaction: 2 × 18 g of beans.
    expect(lines[0].stock?.parts).toEqual([
      expect.objectContaining({ inventoryItemId: beansId, qtyBase: '18' }),
    ]);
    expect(await ledger()).toEqual([
      {
        kind: 'sale',
        qtyBase: '-36',
        orderLineId: coffeeLineId,
        stockAfterBase: '964',
      },
    ]);

    // A resend with the same key replays the order, never a second one.
    const again = await s.orders.createOrder(
      businessId,
      ownerId,
      'Owner',
      POS_BODY(),
      { actorRole: 'restaurant_owner' },
    );
    expect(again).toMatchObject({ idempotentReplay: true });
    expect(again.order.id).toBe(posOrderId);
    expect(await prisma.order.count({ where: { businessId } })).toBe(1);
  });

  it('2. KOT: the kitchen lines are stamped and the print is audited', async () => {
    const res = await s.orders.printKot(businessId, posOrderId, ownerId);
    expect(res.message).toBe('KOT print logged');
    expect(res.kot).toMatchObject({
      dailyNumber: 1,
      orderType: 'takeaway',
      orderSource: 'pos',
      isReprint: false,
    });
    expect(
      (res.kot.items as Array<{ name: string; quantity: number }>).map((i) => [
        i.name,
        i.quantity,
      ]),
    ).toEqual([
      ['Filter Coffee', 2],
      ['Masala Dosa', 1],
    ]);
    const row = await loadOrder(posOrderId);
    expect(
      linesOf(row.items).every((l) => typeof l.kotPrintedAt === 'string'),
    ).toBe(true);
    const trail = row.auditTrail as Array<{ action: string }>;
    expect(trail.map((e) => e.action)).toEqual([
      'order.create',
      'order.kot_printed',
    ]);
  });

  it('3. cash + UPI split: paid in full, invoiced once, cash in the drawer', async () => {
    const res = await s.payments.createSplitPayment(businessId, ownerId, {
      orderId: posOrderId,
      idempotencyKey: `golden-split-${run}`,
      payments: [
        { method: 'cash', amount: 200, cashReceived: 200 },
        { method: 'upi', amount: 292.46 },
      ],
    } as never);
    expect(res.payments).toHaveLength(2);
    const row = await loadOrder(posOrderId);
    expect(row.paymentStatus).toBe('paid');
    expect(Number(row.balanceDue)).toBe(0);
    // Compact invoice number in the FY series (OFF-05a), stamped by the
    // settling payment; the order itself stays open until it is closed.
    expect(row.invoiceNumber).toMatch(/^INV\d{4}\/\d{6}$/);
    expect(row.invoicedAt).toBeInstanceOf(Date);
    expect(row.status).toBe('active');
    const pays = await prisma.payment.findMany({
      where: { orderId: posOrderId, businessId },
      orderBy: { amount: 'asc' },
    });
    expect(
      pays.map((p) => ({
        method: p.method,
        amount: Number(p.amount),
        status: p.status,
        verification: p.verification,
      })),
    ).toEqual([
      { method: 'cash', amount: 200, status: 'completed', verification: null },
      {
        method: 'upi',
        amount: 292.46,
        status: 'completed',
        verification: null,
      },
    ]);
    // Every part carries the order's tax summary.
    expect(pays[0].taxDetails).toMatchObject({
      total: 492.46,
      taxAmount: 23.46,
      taxBreakdown: { componentTotals: { CGST: 11.73, SGST: 11.73 } },
    });
    cashPaymentId = pays[0].id;
    const drawer = await prisma.cashDrawerSession.findUniqueOrThrow({
      where: { id: drawerId },
    });
    expect(drawer.cashIn).toEqual([
      expect.objectContaining({ paymentId: cashPaymentId, amount: 200 }),
    ]);
  });

  it('4. partial refund with return to stock: ledger row, stock back, credit note', async () => {
    const res = await s.payments.processRefund(
      businessId,
      cashPaymentId,
      ownerId,
      {
        amount: 168,
        refundMethod: 'cash',
        reason: 'Guest returned one coffee',
        idempotencyKey: `golden-refund-${run}`,
        restock: [{ orderLineId: coffeeLineId, qty: 1 }],
      } as never,
    );
    expect(res).toMatchObject({
      refundAmount: 168,
      orderPaymentStatus: 'partially_refunded',
      balanceDue: 0,
      drawerRecorded: true,
    });
    expect(await ledger()).toEqual([
      {
        kind: 'sale',
        qtyBase: '-36',
        orderLineId: coffeeLineId,
        stockAfterBase: '964',
      },
      {
        kind: 'return_restock',
        qtyBase: '18',
        orderLineId: coffeeLineId,
        stockAfterBase: '982',
      },
    ]);
    const beans = await prisma.inventoryItem.findUniqueOrThrow({
      where: { id: beansId },
    });
    expect(String(beans.stockBase)).toBe('982');
    expect(String(beans.currentStock)).toBe('982');
    const refunds = await prisma.refund.findMany({
      where: { businessId },
    });
    expect(refunds).toHaveLength(1);
    expect(refunds[0]).toMatchObject({
      paymentId: cashPaymentId,
      method: 'cash',
      status: 'completed',
      restock: [{ qty: 1, orderLineId: coffeeLineId }],
    });
    expect(Number(refunds[0].amount)).toBe(168);
    expect(Number(refunds[0].creditNoteAmount)).toBe(168);
    expect(refunds[0].creditNoteNumber).toMatch(/^INV\d{4}\/C\d{6}$/);
    expect((await loadOrder(posOrderId)).paymentStatus).toBe(
      'partially_refunded',
    );
    const cash = await prisma.payment.findUniqueOrThrow({
      where: { id: cashPaymentId },
    });
    expect(cash.status).toBe('partially_refunded');
  });

  it('5. QR guest order: pending approval, priced by the server, accepted to the kitchen', async () => {
    const res = await s.qr.placeCustomerOrder(slug, {
      tableNumber: 'T1',
      tableToken,
      customerName: 'Asha',
      customerPhone: '+919876500011',
      items: [{ menuItemId: 'm-dosa', quantity: 2, price: 1 }],
      idempotencyKey: `golden-qr-${run}`,
    } as never);
    expect(res.order).toMatchObject({
      status: 'pending_approval',
      paymentStatus: 'pending',
      tableNumber: 'T1',
      // The client's price is ignored: 2 × 149 from the menu, GST 5 %.
      pricing: {
        subtotal: 298,
        discountAmount: 0,
        serviceCharge: 0,
        taxRate: 5,
        taxAmount: 14.9,
        total: 312.9,
      },
    });
    const row = await loadOrder(res.order.id);
    expect(row).toMatchObject({
      orderSource: 'customer_qr',
      orderType: 'dine_in',
      tableId,
      staffId: null,
    });
    expect(
      linesOf(row.items).map((l) => [
        l.menuItemId,
        l.quantity,
        l.basePrice,
        l.totalPrice,
      ]),
    ).toEqual([['m-dosa', 2, 149, 298]]);
    expect(pricingShape(row.pricing)).toMatchObject({
      taxBreakdown: { componentTotals: { CGST: 7.45, SGST: 7.45 } },
    });
    // The guest's phone is sealed at rest on the order.
    expect(JSON.stringify(row.customerInfo)).not.toContain('9876500011');

    await s.orders.acceptQrOrder(businessId, res.order.id, ownerId, {
      userId: ownerId,
      role: 'restaurant_owner',
    });
    expect((await loadOrder(res.order.id)).status).toBe('active');
  });

  it('6. offline replay citing the older menu revision: charged from that price book, or re-priced', async () => {
    // Captured while revision 1 was live; then the dosa goes 149 → 159 (rev 2).
    const capturedAt = new Date(Date.now() - 1000);
    await s.menu.updateItem(businessId, 'm-dosa', { price: 159 }, ownerId);
    const revisions = await prisma.menuRevision.findMany({
      where: { businessId },
      select: { revision: true },
      orderBy: { revision: 'asc' },
    });
    expect(revisions.map((r) => r.revision)).toEqual([1, 2]);

    const replay = async (seq: number, captured: number) => {
      const commandId = randomUUID();
      const offline = createOfflineContext({
        businessId,
        commandId,
        kind: 'order.create',
        deviceId,
        seq,
        hash: 'a'.repeat(64),
        prevHash: '',
        capturedAt,
        grantId: randomUUID(),
        online: false,
        actor: { userId: ownerId, name: 'Owner', role: 'restaurant_owner' },
        menuRevision: 1,
        fields: {
          orderId: randomUUID(),
          lineIds: [randomUUID()],
          capturedUnitPrices: [captured],
        },
      } as never);
      const res = await s.orders.createOrder(
        businessId,
        ownerId,
        'Owner',
        {
          orderType: 'takeaway',
          idempotencyKey: commandId,
          items: [
            {
              menuItemId: 'm-dosa',
              name: 'Masala Dosa',
              quantity: 1,
              basePrice: captured,
            },
          ],
        } as never,
        { actorRole: 'restaurant_owner' },
        { offline },
      );
      const row = await loadOrder(res.order.id);
      const sync = await prisma.syncCommand.findUniqueOrThrow({
        where: {
          businessId_commandId: { businessId, commandId },
        },
        select: { outcome: true, orderId: true, kind: true },
      });
      return { offline, row, sync };
    };

    // An honest capture: revision 1's price book held 149 and the revision
    // was live at capture (verified), so the device's price stands, flagged.
    const honest = await replay(1, 149);
    expect(
      linesOf(honest.row.items).map((l) => [l.basePrice, l.totalPrice]),
    ).toEqual([[149, 149]]);
    expect(pricingShape(honest.row.pricing)).toMatchObject({
      subtotal: 149,
      taxAmount: 7.46,
      total: 156.46,
      // The effective rate is display-only and rounds to 5.01 here.
      taxRate: 5.01,
    });
    expect([...honest.offline.flags]).toEqual(['priced_from_offline_menu']);
    expect(honest.offline.result).toMatchObject({
      outcome: 'applied_with_flags',
      server: {
        total: 156.46,
        balanceDue: 156.46,
        paymentStatus: 'pending',
        status: 'active',
      },
      flags: ['priced_from_offline_menu'],
    });
    expect(honest.sync).toEqual({
      outcome: 'applied_with_flags',
      orderId: honest.row.id,
      kind: 'order.create',
    });

    // A captured price the book never held: re-priced to today's menu.
    const stale = await replay(2, 140);
    expect(
      linesOf(stale.row.items).map((l) => [l.basePrice, l.totalPrice]),
    ).toEqual([[159, 159]]);
    expect(pricingShape(stale.row.pricing)).toMatchObject({
      subtotal: 159,
      taxAmount: 7.96,
      total: 166.96,
    });
    expect([...stale.offline.flags]).toEqual(['repriced']);
    expect(stale.offline.notes).toEqual({
      repriced: [
        { lineIndex: 0, menuItemId: 'm-dosa', captured: 140, charged: 159 },
      ],
    });
    expect(stale.sync.outcome).toBe('applied_with_flags');
  });
});

// ── Query budgets ───────────────────────────────────────────────────────
// docs/benchmarks/2026-10-18-fewer-queries.md, on a business shaped like the
// load-test seed (test/load/seed.mjs): a restaurant with its default
// features + QR ordering, flat 5 % tax, no inventory, a takeaway order.
// Counted at the service the controller calls: the session, role and
// business-access guards are cache hits in steady state (what the load runs
// measured) and the plan quota rides on the cached access state, so both are
// resolved before the counted call, as the guard does.
d('FND-0a query budgets on pos_test', () => {
  let prisma: PrismaService;
  let s: GoldenServices;
  let home: HomeService;
  const run = randomUUID().slice(0, 8);
  const ownerId = randomUUID();
  const businessId = randomUUID();
  const slug = `golden-q-${run}`;
  const counted: Record<string, number> = {};

  const BENCH_MENU = {
    categories: [{ id: 'c-mains', name: 'Mains', isActive: true }],
    items: [
      { id: 'm-bc', categoryId: 'c-mains', name: 'Butter Chicken', price: 349 },
      { id: 'm-dm', categoryId: 'c-mains', name: 'Dal Makhani', price: 279 },
    ],
    modifierGroups: [],
    groups: [],
  };
  const order = (n: number) =>
    s.orders.createOrder(
      businessId,
      ownerId,
      'Owner',
      {
        orderType: 'takeaway',
        idempotencyKey: `golden-q-${run}-${n}`,
        items: [
          {
            menuItemId: 'm-bc',
            name: 'Butter Chicken',
            quantity: 1,
            basePrice: 349,
          },
          {
            menuItemId: 'm-dm',
            name: 'Dal Makhani',
            quantity: 2,
            basePrice: 279,
          },
        ],
      } as never,
      { actorRole: 'restaurant_owner', quota },
    );
  let quota: Awaited<ReturnType<typeof orderQuotaHintOf>> = null;

  beforeAll(async () => {
    prisma = new PrismaService();
    await prisma.$connect();
    s = goldenServices(prisma);
    const analytics = new AnalyticsService(
      prisma,
      s.payments,
      s.drawers,
      {} as never,
    );
    home = new HomeService(
      prisma,
      analytics,
      {} as never,
      s.drawers,
      {} as never,
      {} as never,
      {} as never,
    );
    await prisma.user.create({
      data: {
        id: ownerId,
        email: `golden-q-${run}@example.test`,
        name: 'Owner',
      },
    });
    await prisma.business.create({
      data: {
        id: businessId,
        name: `Golden Bench ${run}`,
        slug,
        type: 'restaurant',
        timezone: 'Asia/Kolkata',
        currency: 'INR',
        ownerId,
        address: { country: 'IN' },
        contact: {},
        businessInfo: {},
        enabledFeatures: [...getDefaultFeatures('restaurant'), 'qr-ordering'],
        settings: {
          businessHours: OPEN_ALL_WEEK,
          taxRate: '5',
          ordering: { selfOrderEnabled: true, qrRequireSeated: false },
        },
      },
    });
    await prisma.businessFeatureGrant.create({
      data: {
        businessId,
        slug: 'qr-ordering',
        source: 'grandfather',
        expiresAt: new Date(Date.now() + 90 * 86_400_000),
        createdBy: 'test:fnd-0a',
      },
    });
    // CAT-7a: the catalog is rows only.
    const menu = await seedCatalogFromBlob(prisma, businessId, BENCH_MENU);
    await recordMenuRevision(prisma, businessId, menu.revision, BENCH_MENU);
    const now = new Date();
    quota = orderQuotaHintOf(
      await resolveEntitlement(prisma, businessId, now),
      now,
    );
    // Warm-up: the first order of the day takes the day counter's insert
    // path, and the guest menu's access state fills its cache.
    await order(0);
    await s.qr.getPublicMenu(slug);
  });

  afterAll(async () => {
    if (!prisma) return;
    // Measured counts, for the PR and for whoever moves a budget next.
    process.stdout.write(`FND-0a query counts: ${JSON.stringify(counted)}\n`);
    await purgeBusinesses(prisma, [businessId]);
    await prisma.user.deleteMany({ where: { id: ownerId } });
    expect(await rowsLeft(prisma, [businessId])).toEqual({});
    await prisma.$disconnect();
  });

  /** Count `fn` and assert it stays inside `budget`, listing the SQL if not. */
  async function withinBudget<T>(
    name: string,
    budget: number,
    fn: () => Promise<T>,
  ): Promise<T> {
    const { result, count, statements } = await countQueries(fn);
    counted[name] = count;
    if (count > budget) {
      throw new Error(
        `${name}: ${count} queries > budget ${budget}\n${describeStatements(statements)}`,
      );
    }
    return result;
  }

  it('POST orders ≤ 12 queries (takeaway, two lines, idempotency key)', async () => {
    const res = await withinBudget('POST orders', 12, () => order(1));
    expect(res.order.id).toBeTruthy();
  });

  // Rounds (#310 follow-up). Without a key: what POST …/items cost before
  // round keys existed. With one: + the key lookup and its `order_rounds`
  // row, inside the order's transaction.
  const addRound = (orderId: string, idempotencyKey?: string, quantity = 1) =>
    s.orders.addItemsToOrder(
      businessId,
      orderId,
      ownerId,
      {
        items: [
          {
            menuItemId: 'm-dm',
            name: 'Dal Makhani',
            quantity,
            basePrice: 279,
          },
        ],
        ...(idempotencyKey && { idempotencyKey }),
      } as never,
      { role: 'restaurant_owner', userId: ownerId },
    );
  const linesOn = async (orderId: string) =>
    (
      (await prisma.order.findUniqueOrThrow({ where: { id: orderId } }))
        .items as unknown[]
    ).length;

  it('POST orders/:id/items ≤ 18 queries without a key, ≤ 20 with one', async () => {
    const { order: o } = await order(2);
    await addRound(o.id); // warm the menu read for this order's path
    await withinBudget('POST orders/:id/items (no key)', 18, () =>
      addRound(o.id),
    );
    const res = await withinBudget('POST orders/:id/items (key)', 20, () =>
      addRound(o.id, `golden-q-${run}-round-1`),
    );
    expect(res.order.id).toBe(o.id);
    expect(await linesOn(o.id)).toBe(5);
  });

  it('round key on the real database: replay, reuse 409, concurrent copies add one round', async () => {
    const { order: o } = await order(3);
    const key = `golden-q-${run}-round-2`;
    await addRound(o.id, key);
    expect(await linesOn(o.id)).toBe(3);

    // A retry after a lost response: the same order, the round once.
    const replay = await addRound(o.id, key);
    expect(replay).toMatchObject({ idempotentReplay: true });
    expect(await linesOn(o.id)).toBe(3);

    // The key reused for other lines: refused, nothing added.
    await expect(addRound(o.id, key, 2)).rejects.toMatchObject({
      response: { code: 'IDEMPOTENCY_KEY_REUSED' },
    });
    expect(await linesOn(o.id)).toBe(3);

    // Three copies of one new round at once (a double tap and a retry):
    // the order lock serialises them, the unique key lets one in.
    const racing = `golden-q-${run}-round-3`;
    const results = await Promise.all([
      addRound(o.id, racing),
      addRound(o.id, racing),
      addRound(o.id, racing),
    ]);
    expect(
      results.filter(
        (r) => !(r as { idempotentReplay?: boolean }).idempotentReplay,
      ),
    ).toHaveLength(1);
    expect(await linesOn(o.id)).toBe(4);
    expect(
      await prisma.orderRound.count({ where: { businessId, orderId: o.id } }),
    ).toBe(2);
  });

  it('GET menu ≤ 2 queries', async () => {
    const menu = await withinBudget('GET menu', 2, () =>
      s.menu.getMenu(businessId),
    );
    expect(menu.items).toHaveLength(2);
  });

  it('GET home ≤ 5 queries on a miss (first read of the day, then warm)', async () => {
    const cold = await withinBudget('GET home (cold)', 5, () =>
      home.getHome(businessId, {}, 'restaurant_owner'),
    );
    expect(cold.orders).toBeTruthy();
    await withinBudget('GET home (warm day cache)', 5, () =>
      home.getHome(businessId, {}, 'restaurant_owner'),
    );
  });

  it('GET public/order/:slug/menu ≤ 2 queries', async () => {
    const menu = await withinBudget('GET public/order/:slug/menu', 2, () =>
      s.qr.getPublicMenu(slug),
    );
    expect(JSON.stringify(menu)).toContain('Butter Chicken');
  });
});
