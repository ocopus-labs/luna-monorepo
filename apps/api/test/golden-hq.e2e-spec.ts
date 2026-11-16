// golden-hq (retail-erp-plan §5 "Goldens"; created by RX-09, lanes B, D and S
// extend it), against a REAL database (pos_test), through the real
// TransferService, stock ledger, GST note counters, accounting outbox and the
// RX-23 series guard.
//
// The brand: a clothing chain with one warehouse and one store on ONE
// Maharashtra GSTIN (distinct series prefixes WH… / AN…), both company
// outlets of the franchise, both on Enterprise coverage (RX-36). A kurta
// sold by size: the warehouse holds M (20 @ ₹400) and L (10 @ ₹350), each
// variant linked to its own stock item (CAT-9 option recipes). The store has
// its own catalog; its stock items carry the same SKUs, so the receive
// places lines by SKU.
//
// 1. The store asks for 6 M + 4 L by catalog variant (resolved to the
//    warehouse's stock items); the warehouse approves.
// 2. The warehouse dispatches 6 M + 3 L: `transfer_out` at its WAC
//    (2,400 + 1,050), the Rule 55 challan from its `delivery_challan`
//    series, the accounting outbox row; a retry posts nothing more.
// 3. The RX-23 guard now sees the issued challan: the store can't take the
//    warehouse's old prefix even after the warehouse changes its own.
// 4. The store receives in two goes (4 M, then 1 M + 1 damaged) and closes
//    with 2 L (1 short): `transfer_in` at the dispatched cost, WAC blended at
//    the store, damaged kept out, short/damaged valued; sent = received +
//    damaged + short to the paisa; a retried receive posts once.
// 5. The challan PDF renders and the e-way bill source is the CHL / own-use
//    document of the same value.
// RX-37 (lane B): HQ figures equal each outlet's own. While the goods are on
//    the road HQ stock shows them in transit at the store at the dispatched
//    cost (2b); after the receive HQ stock per outlet equals the outlet's own
//    inventory stock value, and HQ today / top items equal the outlet's own
//    sales figures and item sales, with the kurta split by size (5c), and
//    by style through the outlets' stock links (5d).
//    RX-39 (5f): HQ adds a brand size; the store sells it at once (its stock
//    item + recipe made in the order transaction, 1 pc deducted) and HQ
//    stock by style shows it at the store.
//    RX-43 (8b): HQ transfers per outlet equal each outlet's own transfer
//    list (on the road, requested, received, short/damaged values), HQ
//    payables at the warehouse equal its own Payables totals, the
//    franchisee is console-only, and HQ stock health flags the low tee.
//    RX-44 (8c, lane E): HQ P&L per outlet equals each outlet's own Books
//    P&L (totals and every head), the store's period lock is marked, the
//    franchisee is console-only, and the brand total eliminates the
//    warehouse → Gujarat transfer invoice (branch transfer sales, its cost,
//    Gujarat's price difference); narrowed to the warehouse alone nothing
//    is eliminated.
//    RX-45 (8d, lane E): HQ balance sheet per outlet equals each outlet's
//    own balance sheet, the brand block balances, the branch accounts
//    between the outlets cancel to zero (all transfers closed) and are
//    merged into one row; narrowed to the warehouse nothing cancels; a date
//    before the outlets joined reads nothing.
//    RX-47 (5g, lane S): a tee low at the store with a warehouse rule →
//    suggestion up to max with the warehouse's on hand → a transfer request
//    from the warehouse (requested, nothing moved; a retry replays); a belt
//    low at the warehouse with a supplier rule → a draft PO there; HQ sees
//    both from the right sources.
// 7. RX-11, Maharashtra → Gujarat (two GSTINs of one PAN, distinct persons):
//    a) dispatch issues a tax invoice from the warehouse's `transfer_invoice`
//       series (WH…/B000001) at WAC with IGST (Schedule I para 2, IGST Act
//       s.7/s.10), HSN per line (the dispatch line carries it when the stock
//       item has none), no challan, `transfer_invoice` in the books;
//    b) the Gujarat store receives 58 of 60: stock at the dispatched cost, the
//       credit note for 2 valued on close, ITC = invoice tax − credit;
//    c) the warehouse issues the credit note from its `credit_note` series;
//    d) GSTR-1 for the Maharashtra GSTIN: B2B to the Gujarat GSTIN (POS 24),
//       CDNR for the note, HSN B2B net, Table 13 rows, reconciled;
//    e) e-invoice: both are in the bulk file (INV-01 schema-valid, with the
//       e-way bill's transport), the IRP response records the IRN and the
//       e-way bill (IRP channel), GSTR-1 then carries the IRN;
//    f) e-way bill: the same-GSTIN challan of step 2 goes to the portal file
//       as CHL / sub-supply 5 and its number is imported.
// 9. RX-51 central buying: a brand supplier on the HQ master is linked into
//    the warehouse and two stores (created as each outlet's own supplier,
//    bank details sealed; the console-only franchisee skipped); an HQ edit
//    reaches every copy, which the outlet can't change (it keeps its notes).
//    The warehouse orders 10 shirts from it, allocates 6 to Andheri (same
//    GSTIN) and 4 to Surat (Gujarat GSTIN), receives 8: "Create transfers"
//    splits 8 pro rata (5 / 3, largest remainder) into a challan transfer
//    and a transfer invoice (IGST at WAC), each the warehouse's own
//    document; a retry replays. Allocation can't go below what left. The
//    line is closed short: the next run settles 1 short per branch (state
//    sent). HQ purchasing lists the central PO with each branch's figures.
//    Deleting the brand supplier leaves each outlet its own supplier.
// 6. Refusals: one outlet unregistered beside a registered one (409
//    TRANSFER_NEEDS_GSTIN), a franchisee (409 TRANSFER_NEEDS_SALE), another
//    brand (404), an uncovered outlet (403 FEATURE_NOT_IN_PLAN).
//
// Opt-in, and it refuses any database but pos_test:
//
//   DATABASE_URL=<pos_test url> pnpm --filter api exec jest \
//     --config ./test/jest-e2e.json test/golden-hq.e2e-spec.ts
import { randomBytes, randomUUID } from 'crypto';

process.env.FIELD_ENCRYPTION_KEY ??= randomBytes(32).toString('hex');
process.env.BLIND_INDEX_KEY ??= randomBytes(32).toString('hex');

import { Logger } from '@nestjs/common';
import { PrismaService } from 'src/modules/prisma/prisma.service';
import { AuditLogService } from 'src/lib/common';
import { PdfService } from 'src/lib/common/services/pdf.service';
import {
  BrandCatalogRepository,
  CatalogReader,
  CatalogRepository,
  brandOwner,
} from 'src/modules/catalog';
import { MenuVariantService } from 'src/modules/menu/menu-variant.service';
import {
  InventoryService,
  StockAvailabilityService,
  TransferService,
} from 'src/modules/inventory';
import {
  HqBalanceSheetService,
  HqOversightService,
  HqPnlService,
  HqReportingService,
  hqBalanceSheetCsv,
  hqPnlCsv,
} from 'src/modules/franchise';
import {
  BalanceSheetService,
  LedgerProjector,
  LedgerService,
  PROJECTED_DOC_TYPES,
  shiftDateKey,
} from 'src/modules/ledger';
import { itemSales, rolledSalesFigures, rollupPlan } from 'src/lib/reporting';
import { formatDateOnlyInTz } from 'src/lib/common/utils/date.util';
import { parseFinanceRange } from 'src/lib/common/utils/finance-range.util';
import { assertSeriesPrefixFree } from 'src/modules/tax';
import { financialYearFor } from 'src/modules/tax';
import {
  EwayBillService,
  Gstr1Service,
  Gstr3bService,
  TaxService,
} from 'src/modules/tax';
import { EinvoiceDocumentsService } from 'src/modules/tax/einvoice/einvoice-documents.service';
import { nicEinvoiceSchema } from 'src/modules/tax/einvoice/irp/schema/nic-schema';
import Ajv from 'ajv';
import { seedCatalogFromBlob } from './helpers/seed-catalog';
import { coverOutlets } from './helpers/franchise-coverage';
import { goldenServices } from './helpers/golden-services';
import { loadCatalogLines } from 'src/modules/purchase-order/goods-receipt-core';
import { purgeBusinesses, rowsLeft } from './helpers/golden-cleanup';
import {
  BrandSupplierService,
  CentralPoService,
  PayablesService,
  PurchaseBillService,
  PurchaseOrderService,
  SupplierService,
  openSupplierBank,
} from 'src/modules/purchase-order';
import { ReplenishmentService, stockHealthOf } from 'src/modules/replenishment';

/**
 * An outlet that joined (and existed) since `at`: ML-1 never reads the
 * owner's own outlet before its creation, so a backdated join backdates the
 * creation and HQ's window too.
 */
const joinedLongAgo = (at: Date) => ({
  franchiseJoinedAt: at,
  createdAt: at,
  franchiseVisibleFrom: at,
});

const url = process.env.DATABASE_URL ?? '';
const enabled = /\/pos_test(\?|$)/.test(url);
const d = enabled ? describe : describe.skip;

const TZ = 'Asia/Kolkata';
const GSTIN = '27AAACR5055K1Z7';
// A valid Gujarat GSTIN of the same PAN: another registration (RX-11).
const GSTIN_GJ = '24AAACR5055K1ZD';

const menu = (sku: string) => ({
  categories: [
    { id: 'c-eth', name: 'Ethnic', requiresKitchen: false, isActive: true },
  ],
  items: [
    {
      id: 'm-kurta',
      categoryId: 'c-eth',
      name: 'Linen kurta',
      price: 1499,
      mrp: 1499,
      taxCode: '6211',
      customTaxRate: 5,
      isAvailable: true,
      sku,
    },
  ],
  modifierGroups: [],
  groups: [],
});

d(
  'golden-hq: same-GSTIN challan transfer warehouse → store on pos_test',
  () => {
    jest.setTimeout(180_000);
    let prisma: PrismaService;
    let transfers: TransferService;
    let hq: HqReportingService;
    let inventory: InventoryService;
    const run = randomUUID().slice(0, 8);
    const ownerId = randomUUID();
    const otherOwnerId = randomUUID();
    const franchiseId = randomUUID();
    const otherFranchiseId = randomUUID();
    const wh = randomUUID();
    const st = randomUUID();
    const gj = randomUUID();
    const fz = randomUUID();
    const xx = randomUUID();
    const nr = randomUUID();
    const all = [wh, st, gj, fz, xx, nr];
    const sku = { M: `KUR-M-${run}`, L: `KUR-L-${run}` };
    const variant = {} as Record<'M' | 'L', string>;
    const whItem = {} as Record<'M' | 'L', string>;
    const stItem = {} as Record<'M' | 'L', string>;
    let transferId = '';
    const manager = (userId: string) => ({
      userId,
      name: 'Manager',
      role: 'restaurant_owner',
    });

    const business = (
      id: string,
      o: {
        name: string;
        owner?: string;
        franchise?: string;
        relation?: string;
        kind?: string;
        gstin: string;
        prefix: string;
        address?: Record<string, string>;
      },
    ) =>
      prisma.business.create({
        data: {
          id,
          name: `${o.name} ${run}`,
          slug: `ghq-${o.name.toLowerCase()}-${run}`,
          type: 'retail',
          timezone: TZ,
          currency: 'INR',
          ownerId: o.owner ?? ownerId,
          address: o.address ?? {
            street: '1 Link Rd',
            city: 'Mumbai',
            state: 'Maharashtra',
            postalCode: '400053',
            country: 'IN',
          },
          contact: {},
          businessInfo: {},
          enabledFeatures: ['menu', 'inventory', 'stock-transfers'],
          franchiseId: o.franchise ?? franchiseId,
          franchiseRelation: o.relation ?? 'company',
          franchiseJoinedAt: new Date(),
          businessKind: o.kind ?? 'store',
          settings: {
            tax: {
              enabled: true,
              regime: 'gst_india',
              registrationNumber: o.gstin,
              regionCode: o.gstin.slice(0, 2),
              invoicePrefix: o.prefix,
              financialYearStart: 4,
            },
          },
        },
      });

    const stockItem = (
      businessId: string,
      s: string,
      stock: number,
      avg: number,
    ) =>
      prisma.inventoryItem.create({
        data: {
          businessId,
          name: `Linen kurta ${s}`,
          sku: s,
          category: 'retail',
          kind: 'retail',
          currentStock: stock,
          minimumStock: 0,
          unit: 'piece',
          costPerUnit: avg,
          totalValue: stock * avg,
          baseUnit: 'pc',
          displayUnit: 'piece',
          stockBase: stock,
          avgCostBase: avg,
        },
        select: { id: true },
      });

    const item = (id: string) =>
      prisma.inventoryItem.findUniqueOrThrow({
        where: { id },
        select: { stockBase: true, avgCostBase: true },
      });

    const ledger = (businessId: string) =>
      prisma.stockTransaction.findMany({
        where: { businessId, sourceType: 'transfer_line' },
        orderBy: { createdAt: 'asc' },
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
      hq = new HqReportingService(prisma);
      inventory = new InventoryService(
        prisma,
        new AuditLogService(prisma),
        new StockAvailabilityService(prisma),
        { emit: () => true } as never,
      );
      await prisma.user.createMany({
        data: [
          { id: ownerId, email: `ghq-${run}@example.test`, name: 'Owner' },
          {
            id: otherOwnerId,
            email: `ghq-o-${run}@example.test`,
            name: 'Other',
          },
        ],
      });
      await prisma.franchise.createMany({
        data: [
          {
            id: franchiseId,
            name: `Trendz ${run}`,
            slug: `ghq-trendz-${run}`,
            ownerId,
          },
          {
            id: otherFranchiseId,
            name: `Other ${run}`,
            slug: `ghq-other-${run}`,
            ownerId: otherOwnerId,
          },
        ],
      });
      // RX-37: the owner reads HQ as the brand's franchise owner.
      await prisma.franchiseUser.create({
        data: {
          franchiseId,
          userId: ownerId,
          role: 'franchise_owner',
          status: 'active',
        },
      });
      await business(wh, {
        name: 'DC',
        kind: 'warehouse',
        gstin: GSTIN,
        prefix: 'WH',
      });
      await business(st, { name: 'Andheri', gstin: GSTIN, prefix: 'AN' });
      await business(gj, {
        name: 'Surat',
        gstin: GSTIN_GJ,
        prefix: 'SU',
        address: {
          street: '4 Ring Rd',
          city: 'Surat',
          state: 'Gujarat',
          postalCode: '395003',
          country: 'IN',
        },
      });
      // A company outlet with no GSTIN yet (RX-11: neither a challan nor an invoice).
      await business(nr, { name: 'Thane', gstin: '', prefix: 'TH' });
      await business(fz, {
        name: 'Pune',
        owner: otherOwnerId,
        relation: 'franchisee',
        gstin: GSTIN,
        prefix: 'PU',
      });
      await business(xx, {
        name: 'Elsewhere',
        owner: otherOwnerId,
        franchise: otherFranchiseId,
        gstin: GSTIN,
        prefix: 'EL',
      });
      await coverOutlets(prisma, [wh, st, gj, fz, xx, nr]);

      // The warehouse's catalog: the kurta by size, each variant linked to its stock item.
      await seedCatalogFromBlob(prisma, wh, menu(`KUR-${run}`));
      const variants = new MenuVariantService(
        new CatalogRepository(prisma),
        new CatalogReader(prisma),
        new AuditLogService(prisma),
        { emit: () => true } as never,
      );
      const kurta = await variants.setItemVariants(
        wh,
        'm-kurta',
        {
          axes: [{ key: 'size', label: 'Size' }],
          variants: (['M', 'L'] as const).map((s) => ({
            values: { size: s },
            sku: sku[s],
          })),
        },
        ownerId,
      );
      for (const [s, stock, avg] of [
        ['M', 20, 400],
        ['L', 10, 350],
      ] as const) {
        variant[s] = kurta.variants.find((v) => v.values.size === s).id;
        whItem[s] = (await stockItem(wh, sku[s], stock, avg)).id;
        const recipe = await prisma.recipe.create({
          data: {
            businessId: wh,
            ownerType: 'catalog_option',
            menuItemId: 'm-kurta',
            optionId: variant[s],
            mode: 'replace',
          },
        });
        await prisma.recipeLine.create({
          data: {
            businessId: wh,
            recipeId: recipe.id,
            inventoryItemId: whItem[s],
            qty: 1,
            unit: 'pc',
            qtyBase: 1,
          },
        });
      }
      // The store: same SKUs on its own stock items (no catalog link needed).
      stItem.M = (await stockItem(st, sku.M, 2, 500)).id;
      stItem.L = (await stockItem(st, sku.L, 0, 0)).id;
    });

    afterAll(async () => {
      if (!prisma) return;
      await purgeBusinesses(prisma, all);
      expect(await rowsLeft(prisma, all)).toEqual({});
      await prisma.franchiseUser.deleteMany({
        where: { franchiseId: { in: [franchiseId, otherFranchiseId] } },
      });
      // RX-37 5d's brand catalog (its rows cascade from it).
      await prisma.$executeRaw`DELETE FROM catalogs WHERE franchise_id = ${franchiseId}`;
      await prisma.franchise.deleteMany({
        where: { id: { in: [franchiseId, otherFranchiseId] } },
      });
      await prisma.user.deleteMany({
        where: { id: { in: [ownerId, otherOwnerId] } },
      });
      await prisma.$disconnect();
    });

    it('1. the store asks by catalog variant; the warehouse approves', async () => {
      const { transfer } = await transfers.create(
        st,
        {
          fromBusinessId: wh,
          toBusinessId: st,
          lines: [
            { catalogItemId: 'm-kurta', variantId: variant.M, qty: 6 },
            { catalogItemId: 'm-kurta', variantId: variant.L, qty: 4 },
          ],
          note: 'Diwali top-up',
          idempotencyKey: `ghq-req-${run}`,
        },
        manager(ownerId),
      );
      transferId = transfer.id;
      expect(transfer).toMatchObject({
        status: 'requested',
        side: 'destination',
      });
      expect(
        transfer.lines.map((l) => [l.name, l.sku, l.hsnCode, l.qtyRequested]),
      ).toEqual([
        ['Linen kurta · M', sku.M, '6211', '6.000'],
        ['Linen kurta · L', sku.L, '6211', '4.000'],
      ]);
      // Seen from the warehouse: its own stock items.
      const seen = await transfers.get(wh, transferId, 'restaurant_owner');
      expect(seen.lines.map((l) => l.fromItemId)).toEqual([whItem.M, whItem.L]);
      const { transfer: ok } = await transfers.approve(
        wh,
        transferId,
        { idempotencyKey: `ghq-ap-${run}` },
        manager(ownerId),
      );
      expect(ok.status).toBe('approved');
    });

    it('2. dispatch: transfer_out at the warehouse WAC, the challan, the books; a retry posts once', async () => {
      const lines = (await transfers.get(wh, transferId, 'restaurant_owner'))
        .lines;
      const dto = {
        idempotencyKey: `ghq-dis-${run}`,
        lines: [
          { lineId: lines[0].id, qty: 6 },
          { lineId: lines[1].id, qty: 3 },
        ],
      };
      const { transfer } = await transfers.dispatch(
        wh,
        transferId,
        dto,
        manager(ownerId),
      );
      const fy = financialYearFor(4, new Date(), TZ).replace(
        /^(\d{2})(\d{2})-(\d{2})$/,
        '$2$3',
      );
      expect(transfer).toMatchObject({
        status: 'in_transit',
        gstin: GSTIN,
        valueSent: '3450.00',
      });
      expect(transfer.challanNumber).toBe(`WH${fy}/T000001`);
      expect(
        transfer.lines.map((l) => [l.qtySent, l.unitCost, l.valueSent]),
      ).toEqual([
        ['6.000', '400.000000', '2400.00'],
        ['3.000', '350.000000', '1050.00'],
      ]);
      const out = await ledger(wh);
      expect(
        out.map((r) => [r.kind, r.qtyBase.toFixed(3), r.value?.toFixed(2)]),
      ).toEqual(
        expect.arrayContaining([
          ['transfer_out', '-6.000', '-2400.00'],
          ['transfer_out', '-3.000', '-1050.00'],
        ]),
      );
      expect((await item(whItem.M)).stockBase.toFixed(3)).toBe('14.000');
      expect((await item(whItem.L)).stockBase.toFixed(3)).toBe('7.000');
      const outbox = await prisma.accountingOutbox.findMany({
        where: { businessId: wh, docId: transferId },
      });
      expect(outbox.map((o) => [o.docType, o.version])).toEqual([
        ['transfer_challan', 1],
      ]);

      const again = await transfers.dispatch(
        wh,
        transferId,
        dto,
        manager(ownerId),
      );
      expect(again.idempotentReplay).toBe(true);
      expect(await ledger(wh)).toHaveLength(2);
      const counter = await prisma.gstNoteCounter.findMany({
        where: { businessId: wh, kind: 'delivery_challan' },
      });
      expect(counter.map((c) => c.lastNumber)).toEqual([1]);
    });

    it('2b. RX-37 HQ stock: the dispatched goods are in transit at the store, at the dispatched cost', async () => {
      const stock = await hq.stock(franchiseId, ownerId, { by: 'sku', q: run });
      expect(stock.notCovered).toEqual([]);
      expect(stock.outlets.map((o) => o.businessId)).not.toContain(xx);
      const row = (s: string) => stock.rows.find((r) => r.key === s);
      const cell = (s: string, b: string) =>
        row(s)?.cells.find((c) => c.businessId === b);
      expect(cell(sku.M, st)).toEqual({
        businessId: st,
        onHand: '2.000',
        inTransit: '6.000',
        value: '1000.00',
        inTransitValue: '2400.00',
      });
      expect(cell(sku.L, st)).toMatchObject({
        onHand: '0.000',
        inTransit: '3.000',
        inTransitValue: '1050.00',
      });
      expect(cell(sku.M, wh)).toMatchObject({
        onHand: '14.000',
        inTransit: '0.000',
        value: '5600.00',
      });
      expect([row(sku.M)?.onHand, row(sku.M)?.inTransit]).toEqual([
        '16.000',
        '6.000',
      ]);
      expect(row(sku.M)?.totals).toEqual([
        { currency: 'INR', value: '6600.00', inTransitValue: '2400.00' },
      ]);
      const totals = new Map(
        (stock.outletTotals ?? []).map((t) => [t.businessId, t]),
      );
      expect(totals.get(st)).toMatchObject({
        items: 2,
        value: '1000.00',
        inTransitValue: '3450.00',
      });
      expect(totals.get(wh)).toMatchObject({ value: '8050.00' });
      // The brand has no catalog of its own yet: by style says so.
      const styles = await hq.stock(franchiseId, ownerId, { by: 'style' });
      expect(styles.brandCatalog).toBe(false);
      expect(styles.rows).toEqual([]);
    });

    it('3. the RX-23 guard sees the issued challan series', async () => {
      const fy = financialYearFor(4, new Date(), TZ);
      // The warehouse moves to a new prefix; its challan still owns WH… this FY.
      const w = await prisma.business.findUniqueOrThrow({
        where: { id: wh },
        select: { settings: true },
      });
      const settings = w.settings as { tax: Record<string, unknown> };
      await prisma.business.update({
        where: { id: wh },
        data: {
          settings: {
            ...settings,
            tax: { ...settings.tax, invoicePrefix: 'WHX' },
          },
        },
      });
      await expect(
        prisma.$transaction((tx) =>
          assertSeriesPrefixFree(tx, {
            businessId: st,
            userId: ownerId,
            gstin: GSTIN,
            prefix: 'WH',
            financialYear: fy,
          }),
        ),
      ).rejects.toMatchObject({ response: { code: 'SERIES_PREFIX_TAKEN' } });
    });

    it('4. receive in parts: transfer_in at the dispatched cost, WAC at the store, discrepancies valued; nets to zero', async () => {
      const lines = (await transfers.get(st, transferId, 'restaurant_owner'))
        .lines;
      const first = await transfers.receive(
        st,
        transferId,
        {
          idempotencyKey: `ghq-r1-${run}`,
          lines: [{ lineId: lines[0].id, qtyReceived: 4 }],
        },
        manager(ownerId),
      );
      expect(first.transfer.status).toBe('partially_received');
      const retry = await transfers.receive(
        st,
        transferId,
        {
          idempotencyKey: `ghq-r1-${run}`,
          lines: [{ lineId: lines[0].id, qtyReceived: 4 }],
        },
        manager(ownerId),
      );
      expect(retry.idempotentReplay).toBe(true);
      expect(await ledger(st)).toHaveLength(1);

      await transfers.receive(
        st,
        transferId,
        {
          idempotencyKey: `ghq-r2-${run}`,
          lines: [{ lineId: lines[0].id, qtyReceived: 1, qtyDamaged: 1 }],
        },
        manager(ownerId),
      );
      const { transfer } = await transfers.receive(
        st,
        transferId,
        {
          idempotencyKey: `ghq-r3-${run}`,
          close: true,
          lines: [{ lineId: lines[1].id, qtyReceived: 2 }],
        },
        manager(ownerId),
      );
      expect(transfer).toMatchObject({
        status: 'received',
        valueSent: '3450.00',
        valueReceived: '2700.00',
        valueDamaged: '400.00',
        valueShort: '350.00',
        valueExcess: '0.00',
      });
      // 3450 = 2700 received + 400 damaged + 350 short.
      expect(
        transfer.lines.map((l) => [
          l.toItemId,
          l.qtyReceived,
          l.qtyDamaged,
          l.qtyShort,
        ]),
      ).toEqual([
        [stItem.M, '5.000', '1.000', '0.000'],
        [stItem.L, '2.000', '0.000', '1.000'],
      ]);
      const m = await item(stItem.M);
      expect(m.stockBase.toFixed(3)).toBe('7.000');
      // (2 × 500 + 4 × 400) / 6 = 433.333333 (6 dp per movement), then
      // (6 × 433.333333 + 1 × 400) / 7 = 428.571428.
      expect(m.avgCostBase.toFixed(6)).toBe('428.571428');
      const l = await item(stItem.L);
      expect([l.stockBase.toFixed(3), l.avgCostBase.toFixed(6)]).toEqual([
        '2.000',
        '350.000000',
      ]);
      const ins = await ledger(st);
      expect(ins.every((r) => r.kind === 'transfer_in')).toBe(true);
      expect(ins.reduce((s, r) => s + Number(r.value), 0).toFixed(2)).toBe(
        '2700.00',
      );
      const outbox = await prisma.accountingOutbox.findMany({
        where: { businessId: st, docId: transferId },
        orderBy: { version: 'asc' },
      });
      expect(outbox.map((o) => o.version)).toEqual([1, 2, 3]);
    });

    it('5. the challan PDF and the e-way bill source', async () => {
      const pdf = await transfers.challanPdf(st, transferId);
      expect(pdf.buffer.subarray(0, 4).toString()).toBe('%PDF');
      const src = await transfers.ewbSourceOf(wh, transferId);
      expect(src).toMatchObject({
        docType: 'CHL',
        subSupplyType: 5,
        value: '3450.00',
        interState: false,
      });
      expect(src.consigner.gstin).toBe(GSTIN);
      expect(src.lines).toHaveLength(2);
    });

    it('5b. RX-26: GSTR-1 for the GSTIN takes both outlets and lists the challan in Table 13', async () => {
      const month = new Intl.DateTimeFormat('en-CA', { timeZone: TZ })
        .format(new Date())
        .slice(0, 7);
      const gstr1 = new Gstr1Service(prisma, new TaxService(prisma));
      const out = await gstr1.file(wh, ownerId, month);
      expect(out.summary.outlets.map((o) => o.id).sort()).toEqual(
        [wh, st].sort(),
      );
      expect(out.summary.outletsNotIncluded).toBe(0);
      const fy = financialYearFor(4, new Date(), TZ).replace(
        /^(\d{2})(\d{2})-(\d{2})$/,
        '$2$3',
      );
      expect(out.file.doc_issue?.doc_det).toEqual([
        {
          doc_num: 12,
          doc_typ:
            'Delivery Challan in cases other than by way of supply (excluding at S no. 9 to 11)',
          docs: [
            {
              num: 1,
              from: `WH${fy}/T000001`,
              to: `WH${fy}/T000001`,
              totnum: 1,
              cancel: 0,
              net_issue: 1,
            },
          ],
        },
      ]);
      // A transfer is not a supply: nothing in the sales sections.
      expect(out.file.b2b).toBeUndefined();
      expect(out.file.b2cs).toBeUndefined();
      expect(out.summary.net.taxableValue).toBe(0);
    });

    it("5c. RX-37 HQ figures equal each outlet's own: stock value, today, top items, by size", async () => {
      // Stock: nothing left on the road; HQ per outlet = the outlet's own
      // inventory stock value.
      const stock = await hq.stock(franchiseId, ownerId, { by: 'sku', q: run });
      for (const b of [wh, st]) {
        const own = await inventory.getInventoryStats(b, true);
        const t = (stock.outletTotals ?? []).find((x) => x.businessId === b);
        expect(t?.value).toBe(own.stockValue);
        expect(t?.inTransitValue).toBe('0.00');
      }
      // 7 M at 428.571428 = 3000.00; 2 L at 350 = 700.00.
      expect(
        stock.rows.map((r) => [
          r.key,
          r.cells.find((c) => c.businessId === st),
        ]),
      ).toEqual([
        [
          sku.L,
          expect.objectContaining({
            onHand: '2.000',
            value: '700.00',
            inTransit: '0.000',
          }),
        ],
        [
          sku.M,
          expect.objectContaining({
            onHand: '7.000',
            value: '3000.00',
            inTransit: '0.000',
          }),
        ],
      ]);

      // Sales: two invoices at the store today, one at the warehouse.
      let n = 0;
      const sale = (
        businessId: string,
        lines: Array<{ v: 'M' | 'L'; qty: number; price: number }>,
      ) => {
        const total = lines.reduce((a, l) => a + l.qty * l.price, 0);
        // After the outlets joined (seconds ago): HQ never reads before a join.
        const at = new Date(Date.now() - 500);
        n += 1;
        return prisma.order.create({
          data: {
            orderNumber: `GHQ-${run}-${n}`,
            status: 'completed',
            paymentStatus: 'paid',
            businessId,
            orderType: 'takeaway',
            orderChannel: 'pos',
            customerInfo: {},
            items: lines.map((l, i) => ({
              id: `l-${n}-${i}`,
              menuItemId: 'm-kurta',
              name: 'Linen kurta',
              variantId: variant[l.v],
              variant: { id: variant[l.v], label: l.v, sku: sku[l.v] },
              quantity: l.qty,
              basePrice: l.price,
              totalPrice: l.qty * l.price,
              status: 'served',
            })),
            pricing: { subtotal: total, taxAmount: 0, total },
            timestamps: {},
            currency: 'INR',
            createdAt: at,
            invoicedAt: at,
          } as never,
        });
      };
      await sale(st, [
        { v: 'M', qty: 2, price: 1499 },
        { v: 'L', qty: 1, price: 1499 },
      ]);
      await sale(st, [{ v: 'M', qty: 1, price: 1499 }]);
      await sale(wh, [{ v: 'L', qty: 1, price: 1399 }]);

      const now = new Date();
      const key = formatDateOnlyInTz(now, TZ);
      const day = parseFinanceRange(key, key, TZ);
      const today = await hq.today(franchiseId, ownerId, now);
      const inr = today.currencies.find((c) => c.currency === 'INR');
      for (const b of [wh, st]) {
        const rq = {
          businessId: b,
          currency: 'INR',
          timeZone: TZ,
          from: key,
          to: key,
          today: key,
        };
        const own = await rolledSalesFigures(
          prisma,
          rq,
          await rollupPlan(prisma, rq),
        );
        const row = inr?.outlets.find((o) => o.businessId === b);
        expect(row?.sales).toMatchObject({
          netSales: own.netSales,
          grossSales: own.grossSales,
          bills: own.bills,
        });
        const ownItems = await itemSales(prisma, {
          businessId: b,
          currency: 'INR',
          window: { start: day.start, end: now },
          limit: 10,
        });
        const top = await hq.topItems(
          franchiseId,
          ownerId,
          { businessId: b },
          now,
        );
        expect(
          top.currencies[0].items.map((i) => [i.key, i.quantity, i.value]),
        ).toEqual(ownItems.items.map((i) => [i.key, i.quantity, i.value]));
      }
      expect(inr?.sales).toMatchObject({
        grossSales: 4 * 1499 + 1399,
        bills: 3,
      });

      // Brand-wide: one style, then by size.
      const styles = await hq.topItems(franchiseId, ownerId, {}, now);
      expect(styles.currencies[0].items[0]).toMatchObject({
        key: 'm-kurta',
        quantity: 5,
        value: 4 * 1499 + 1399,
        outlets: 2,
      });
      const sizes = await hq.topItems(
        franchiseId,
        ownerId,
        { style: 'm-kurta' },
        now,
      );
      expect(
        sizes.currencies[0].items.map((i) => [
          i.name,
          i.sku,
          i.quantity,
          i.value,
        ]),
      ).toEqual([
        ['M', sku.M, 3, 3 * 1499],
        ['L', sku.L, 2, 1499 + 1399],
      ]);
    });

    it("5c-ii. RX-37 HQ trend equals each outlet's own days and adds up to HQ sales", async () => {
      const now = new Date();
      const key = formatDateOnlyInTz(now, TZ);
      const week = { period: 'week' };
      for (const b of [wh, st]) {
        const t = await hq.trend(
          franchiseId,
          ownerId,
          { ...week, businessId: b },
          now,
        );
        const rq = {
          businessId: b,
          currency: 'INR',
          timeZone: TZ,
          from: key,
          to: key,
          today: key,
        };
        const own = await rolledSalesFigures(
          prisma,
          rq,
          await rollupPlan(prisma, rq),
        );
        const buckets = t.currencies[0].buckets;
        // Every day before today is before the outlet joined (clipped to 0).
        expect(
          buckets.filter((x) => x.from !== key).every((x) => x.bills === 0),
        ).toBe(true);
        expect(buckets.find((x) => x.from === key)).toMatchObject({
          netSales: own.netSales,
          bills: own.bills,
        });
      }
      const all = await hq.trend(franchiseId, ownerId, week, now);
      const sales = await hq.sales(franchiseId, ownerId, week, now);
      const inr = (n: { currency: string }) => n.currency === 'INR';
      const sum = all.currencies
        .find(inr)
        ?.buckets.reduce((a, x) => a + x.netSales, 0);
      expect(sum).toBeCloseTo(
        sales.byCurrency.find(inr)?.sales.netSales ?? -1,
        2,
      );
    });

    it('5d. RX-37 HQ stock by style: the brand kurta, by size, through each outlet’s stock links', async () => {
      // A brand catalog holding the kurta under the ids the warehouse's
      // option recipes name (outlets of one brand share the brand's ids).
      const catalogId = randomUUID();
      await prisma.$executeRaw`
        INSERT INTO catalogs (id, franchise_id, currency, price_policy, locked_fields, updated_at)
        VALUES (${catalogId}, ${franchiseId}, 'INR', 'free', '{}'::text[], now())`;
      await prisma.$executeRaw`
        INSERT INTO catalog_categories (catalog_id, id, name, updated_at)
        VALUES (${catalogId}, 'c-brand', 'Ethnic', now())`;
      await prisma.$executeRaw`
        INSERT INTO catalog_items (catalog_id, id, category_id, name, price, style_code, updated_at)
        VALUES (${catalogId}, 'm-kurta', 'c-brand', 'Linen kurta', 1499, ${`LK-${run}`}, now())`;
      await prisma.$executeRaw`
        INSERT INTO catalog_item_axes (catalog_id, item_id, key, label, position)
        VALUES (${catalogId}, 'm-kurta', 'size', 'Size', 0)`;
      for (const [i, s] of (['M', 'L'] as const).entries()) {
        await prisma.$executeRaw`
          INSERT INTO catalog_variants (catalog_id, id, item_id, sku, sort_order)
          VALUES (${catalogId}, ${variant[s]}, 'm-kurta', ${sku[s]}, ${i})`;
        await prisma.$executeRaw`
          INSERT INTO catalog_variant_values (catalog_id, variant_id, axis_key, value)
          VALUES (${catalogId}, ${variant[s]}, 'size', ${s})`;
      }

      const stock = await hq.stock(franchiseId, ownerId, {
        by: 'style',
        variants: true,
        q: `LK-${run}`,
      });
      expect(stock.brandCatalog).toBe(true);
      expect(stock.rows).toHaveLength(1);
      const [row] = stock.rows;
      expect([row.key, row.name, row.baseUnit, row.onHand]).toEqual([
        'm-kurta',
        'Linen kurta',
        'pc',
        '21.000',
      ]);
      // The warehouse links each size to its stock item; the store has no
      // links (its stock is by SKU only), so it has no style cell.
      expect(row.cells).toEqual([
        {
          businessId: wh,
          onHand: '21.000',
          inTransit: '0.000',
          value: '8050.00',
          inTransitValue: '0.00',
        },
      ]);
      expect(
        row.variants?.map((v) => [
          v.label,
          v.sku,
          v.cells[0]?.onHand,
          v.cells[0]?.value,
        ]),
      ).toEqual([
        ['M', sku.M, '14.000', '5600.00'],
        ['L', sku.L, '7.000', '2450.00'],
      ]);
      expect(stock.nextCursor).toBeNull();
    });

    it('5e. RX-37 style stock follows the transfer rule: no modifier links, a shared stock item once across pages, goods on the road', async () => {
      const [brand] = await prisma.$queryRaw<Array<{ id: string }>>`
        SELECT id FROM catalogs WHERE franchise_id = ${franchiseId}`;
      // A second brand style with no variants, sorted after the kurta.
      await prisma.$executeRaw`
        INSERT INTO catalog_items (catalog_id, id, category_id, name, price, style_code, updated_at)
        VALUES (${brand.id}, 'm-shawl', 'c-brand', 'Shawl', 999, ${`LK-${run}-2`}, now())`;
      const link = async (
        ownerType: string,
        menuItemId: string,
        optionId: string | null,
        inventoryItemId: string,
      ) => {
        const r = await prisma.recipe.create({
          data: {
            businessId: wh,
            ownerType,
            menuItemId,
            optionId,
            mode: optionId ? 'replace' : 'base',
          },
        });
        await prisma.recipeLine.create({
          data: {
            businessId: wh,
            recipeId: r.id,
            inventoryItemId,
            qty: 1,
            unit: 'pc',
            qtyBase: 1,
          },
        });
      };
      // The kurta's own modifier ("Press it") and a stray base recipe: the
      // kurta is sold by variant, so neither is a stock link.
      const press = (await stockItem(wh, `PRESS-${run}`, 5, 10)).id;
      const loose = (await stockItem(wh, `LOOSE-${run}`, 3, 100)).id;
      await link('catalog_option', 'm-kurta', 'opt-press', press);
      await link('catalog_item', 'm-kurta', null, loose);
      // The shawl's base recipe names the kurta M stock item: it stays the
      // kurta's (first owner), on every page.
      await link('catalog_item', 'm-shawl', null, whItem.M);

      const q = { by: 'style' as const, variants: true, q: `LK-${run}` };
      const p1 = await hq.stock(franchiseId, ownerId, { ...q, limit: 1 });
      expect(p1.rows.map((r) => r.key)).toEqual(['m-kurta']);
      expect(p1.nextCursor).toBe('m-kurta');
      expect(p1.rows[0].cells).toEqual([
        expect.objectContaining({
          businessId: wh,
          onHand: '21.000',
          value: '8050.00',
        }),
      ]);
      expect(p1.rows[0].variants?.map((v) => v.variantId)).toEqual([
        variant.M,
        variant.L,
      ]);
      const p2 = await hq.stock(franchiseId, ownerId, {
        ...q,
        limit: 1,
        after: 'm-kurta',
      });
      expect(p2.rows.map((r) => [r.key, r.cells])).toEqual([['m-shawl', []]]);
      expect(p2.nextCursor).toBeNull();

      // Goods on the road: 1 M dispatched to the store (no style links
      // there): counted at the store under the line's own variant, at the
      // warehouse's WAC; by SKU under the store's SKU.
      const { transfer } = await transfers.create(
        wh,
        {
          fromBusinessId: wh,
          toBusinessId: st,
          lines: [{ catalogItemId: 'm-kurta', variantId: variant.M, qty: 1 }],
          idempotencyKey: `ghq-5e-${run}`,
        },
        manager(ownerId),
      );
      await transfers.dispatch(
        wh,
        transfer.id,
        {
          idempotencyKey: `ghq-5e-d-${run}`,
          lines: [
            {
              lineId: (await transfers.get(wh, transfer.id, 'restaurant_owner'))
                .lines[0].id,
              qty: 1,
            },
          ],
        },
        manager(ownerId),
      );
      const road = await hq.stock(franchiseId, ownerId, q);
      const kurta = road.rows.find((r) => r.key === 'm-kurta');
      expect([kurta?.onHand, kurta?.inTransit]).toEqual(['20.000', '1.000']);
      expect(kurta?.cells.find((c) => c.businessId === st)).toEqual({
        businessId: st,
        onHand: '0.000',
        inTransit: '1.000',
        value: '0.00',
        inTransitValue: '400.00',
      });
      expect(
        kurta?.variants
          ?.find((v) => v.variantId === variant.M)
          ?.cells.find((c) => c.businessId === st)?.inTransit,
      ).toBe('1.000');
      const bySku = await hq.stock(franchiseId, ownerId, {
        by: 'sku',
        q: sku.M,
      });
      expect(
        bySku.rows[0].cells.find((c) => c.businessId === st),
      ).toMatchObject({ onHand: '7.000', inTransit: '1.000' });
    });

    it('5f. RX-39 a brand size HQ publishes sells at the store at once: 1 pc deducted, HQ stock by style shows it', async () => {
      const repo = new CatalogRepository(prisma);
      const brandVariants = new MenuVariantService(
        repo,
        new CatalogReader(prisma),
        new AuditLogService(prisma),
        { emit: () => true } as never,
        new BrandCatalogRepository(prisma, repo),
        prisma,
      );
      const xlSku = `KUR-XL-${run}`;
      const kurta = await brandVariants.setItemVariants(
        brandOwner(franchiseId),
        'm-kurta',
        {
          axes: [{ key: 'size', label: 'Size' }],
          variants: [
            { id: variant.M, values: { size: 'M' }, sku: sku.M },
            { id: variant.L, values: { size: 'L' }, sku: sku.L },
            { values: { size: 'XL' }, sku: xlSku },
          ],
        },
        ownerId,
      );
      const xl = kurta.variants.find((v) => v.values.size === 'XL').id;
      // Published: the store's menu carries the new size, unlinked.
      const stMenu = await new CatalogReader(prisma).menu(st);
      expect(
        stMenu.items
          .find((i) => i.id === 'm-kurta')
          ?.variants?.map((v) => v.id),
      ).toContain(xl);
      const sale = await goldenServices(prisma).orders.createOrder(
        st,
        ownerId,
        'Owner',
        {
          orderType: 'counter',
          idempotencyKey: `ghq-rx39-${run}`,
          items: [
            {
              menuItemId: 'm-kurta',
              variantId: xl,
              name: 'Linen kurta',
              quantity: 1,
              basePrice: 1499,
            },
          ],
        } as never,
        { actorRole: 'restaurant_owner', quota: null },
      );
      expect(sale.order.id).toBeDefined();
      const made = await prisma.inventoryItem.findFirstOrThrow({
        where: { businessId: st, sku: xlSku },
        select: { id: true, stockBase: true, kind: true, baseUnit: true },
      });
      expect([made.kind, made.baseUnit, Number(made.stockBase)]).toEqual([
        'retail',
        'pc',
        -1,
      ]);
      const moves = await prisma.stockTransaction.findMany({
        where: { businessId: st, inventoryItemId: made.id, kind: 'sale' },
        select: { qtyBase: true },
      });
      expect(moves.map((m) => Number(m.qtyBase))).toEqual([-1]);
      const stock = await hq.stock(franchiseId, ownerId, {
        by: 'style',
        variants: true,
        q: `LK-${run}`,
      });
      const row = stock.rows.find((r) => r.key === 'm-kurta');
      expect(
        row?.variants
          ?.find((v) => v.variantId === xl)
          ?.cells.map((c) => c.businessId),
      ).toEqual([st]);
      // A goods receipt line for the brand L at the store is its first stock
      // touch there: linked (in its own transaction) to the store's stock
      // item that already carries the SKU, never a duplicate.
      const lines = await loadCatalogLines(prisma, st, [
        { index: 0, catalogItemId: 'm-kurta', variantId: variant.L },
      ]);
      expect(lines.get(0)?.inventoryItemId).toBe(stItem.L);
      expect(
        await prisma.inventoryItem.count({
          where: { businessId: st, sku: sku.L },
        }),
      ).toBe(1);
    });

    // ── RX-11: Maharashtra warehouse → Gujarat store, another GSTIN ──────
    const saree = { sku: `SAR-${run}`, wh: '', gj: '' };
    let invTransferId = '';
    // Step 3 moved the warehouse to another series prefix (RX-23).
    let pfx = 'WH';
    const fyOf = () =>
      financialYearFor(4, new Date(), TZ).replace(
        /^(\d{2})(\d{2})-(\d{2})$/,
        '$2$3',
      );
    const today = () =>
      new Intl.DateTimeFormat('en-CA', { timeZone: TZ }).format(new Date());

    it('7a. RX-11 dispatch to the Gujarat GSTIN: a tax invoice (IGST at WAC), no challan, the books', async () => {
      const w = await prisma.business.findUniqueOrThrow({
        where: { id: wh },
        select: { settings: true },
      });
      pfx = (w.settings as { tax: { invoicePrefix: string } }).tax
        .invoicePrefix;
      saree.wh = (await stockItem(wh, saree.sku, 80, 1000)).id;
      saree.gj = (await stockItem(gj, saree.sku, 0, 0)).id;
      const { partners } = await transfers.partnersOf(wh);
      expect(partners.find((p) => p.id === gj)?.document).toBe('invoice');
      const { transfer } = await transfers.create(
        wh,
        {
          fromBusinessId: wh,
          toBusinessId: gj,
          lines: [{ inventoryItemId: saree.wh, qty: 60 }],
          idempotencyKey: `ghq-inv-${run}`,
        },
        manager(ownerId),
      );
      invTransferId = transfer.id;
      expect(transfer.documentKind).toBe('invoice');
      // The stock item has no HSN of its own: the dispatch line carries it.
      await expect(
        transfers.dispatch(
          wh,
          invTransferId,
          { idempotencyKey: `ghq-inv-d0-${run}` },
          manager(ownerId),
        ),
      ).rejects.toMatchObject({
        response: { code: 'TRANSFER_INVOICE_LINE_INCOMPLETE' },
      });
      expect((await item(saree.wh)).stockBase.toFixed(3)).toBe('80.000');
      const dto = {
        idempotencyKey: `ghq-inv-d-${run}`,
        lines: [{ lineId: transfer.lines[0].id, qty: 60, hsnCode: '62114200' }],
      };
      const { transfer: sent } = await transfers.dispatch(
        wh,
        invTransferId,
        dto,
        manager(ownerId),
      );
      const fy = fyOf();
      expect(sent).toMatchObject({
        status: 'in_transit',
        documentKind: 'invoice',
        challanNumber: null,
        valueSent: '60000.00',
      });
      expect(sent.invoice).toMatchObject({
        number: `${pfx}${fy}/B000001`,
        supplyType: 'inter',
        placeOfSupply: '24',
        valuation: 'wac',
        sellerGstin: GSTIN,
        buyerGstin: GSTIN_GJ,
        taxableValue: '60000.00',
        cgst: '0.00',
        sgst: '0.00',
        // Apparel ≤ ₹2,500 a piece: 5 %.
        igst: '3000.00',
        total: '63000.00',
      });
      expect(sent.lines[0]).toMatchObject({
        hsnCode: '62114200',
        gstRate: '5.00',
      });
      expect((await item(saree.wh)).stockBase.toFixed(3)).toBe('20.000');
      const outbox = await prisma.accountingOutbox.findMany({
        where: { businessId: wh, docId: invTransferId },
      });
      expect(outbox.map((o) => [o.docType, o.version])).toEqual([
        ['transfer_invoice', 1],
      ]);
      // Its own series per GSTIN prefix, beside the challans.
      const counters = await prisma.gstNoteCounter.findMany({
        where: { businessId: wh, kind: 'transfer_invoice' },
      });
      expect(counters.map((c) => c.lastNumber)).toEqual([1]);
      const again = await transfers.dispatch(
        wh,
        invTransferId,
        dto,
        manager(ownerId),
      );
      expect(again.idempotentReplay).toBe(true);
      await expect(
        transfers.challanPdf(wh, invTransferId),
      ).rejects.toMatchObject({ response: { code: 'TRANSFER_WRONG_STATUS' } });
      const pdf = await transfers.taxDocPdf(gj, invTransferId, 'invoice');
      expect(pdf.buffer.subarray(0, 4).toString()).toBe('%PDF');
    });

    it('7b. RX-11 the Gujarat store receives 58 of 60: stock at the dispatched cost, ITC net of the short credit', async () => {
      const lines = (await transfers.get(gj, invTransferId, 'restaurant_owner'))
        .lines;
      const { transfer } = await transfers.receive(
        gj,
        invTransferId,
        {
          idempotencyKey: `ghq-inv-r-${run}`,
          lines: [{ lineId: lines[0].id, qtyReceived: 58 }],
          close: true,
        },
        manager(ownerId),
      );
      expect(transfer.status).toBe('received');
      expect(transfer.invoice?.itc).toMatchObject({
        igst: '2900.00',
        cgst: '0.00',
        sgst: '0.00',
        total: '2900.00',
      });
      expect(transfer.invoice?.itc?.bookedAt).toBeTruthy();
      expect(transfer.invoice?.creditNote).toMatchObject({
        due: true,
        number: null,
        taxableValue: '2000.00',
        igst: '100.00',
        total: '2100.00',
      });
      const g = await item(saree.gj);
      expect(g.stockBase.toFixed(3)).toBe('58.000');
      expect(g.avgCostBase.toFixed(6)).toBe('1000.000000');
      const outbox = await prisma.accountingOutbox.findMany({
        where: { businessId: gj, docId: invTransferId },
      });
      expect(outbox.map((o) => [o.docType, o.version])).toEqual([
        ['transfer_invoice', 1],
      ]);
      const rows = await transfers.inwardRegister(gj, {
        from: today(),
        to: today(),
      });
      expect(rows).toEqual([
        expect.objectContaining({
          invoiceNumber: `${pfx}${fyOf()}/B000001`,
          supplierGstin: GSTIN,
          igst: '3000.00',
          itcIgst: '2900.00',
        }),
      ]);
    });

    it('7c. RX-11 the warehouse issues the credit note from its own credit-note series (once)', async () => {
      const { transfer } = await transfers.issueCreditNote(
        wh,
        invTransferId,
        { idempotencyKey: `ghq-cn-${run}` },
        manager(ownerId),
      );
      expect(transfer.invoice?.creditNote).toMatchObject({
        number: `${pfx}${fyOf()}/C000001`,
        total: '2100.00',
      });
      const again = await transfers.issueCreditNote(
        wh,
        invTransferId,
        { idempotencyKey: `ghq-cn-${run}` },
        manager(ownerId),
      );
      expect(again.idempotentReplay).toBe(true);
      const outbox = await prisma.accountingOutbox.findMany({
        where: { businessId: wh, docId: invTransferId },
        orderBy: { version: 'asc' },
      });
      expect(outbox.map((o) => [o.docType, o.version])).toEqual([
        ['transfer_invoice', 1],
        ['transfer_invoice', 2],
      ]);
      const pdf = await transfers.taxDocPdf(wh, invTransferId, 'credit_note');
      expect(pdf.filename).toContain('C000001');
    });

    it('7d. RX-11 GSTR-1 for the Maharashtra GSTIN: the invoice in B2B (ctin GJ, POS 24), the note in CDNR, Table 13 rows', async () => {
      const month = today().slice(0, 7);
      const gstr1 = new Gstr1Service(prisma, new TaxService(prisma));
      const out = await gstr1.file(wh, ownerId, month);
      const fy = fyOf();
      expect(out.file.b2b).toEqual([
        {
          ctin: GSTIN_GJ,
          inv: [
            expect.objectContaining({
              inum: `${pfx}${fy}/B000001`,
              val: 63000,
              pos: '24',
              inv_typ: 'R',
              itms: [
                {
                  num: 1,
                  itm_det: { rt: 5, txval: 60000, iamt: 3000, csamt: 0 },
                },
              ],
            }),
          ],
        },
      ]);
      expect(out.file.cdnr).toEqual([
        {
          ctin: GSTIN_GJ,
          nt: [
            expect.objectContaining({
              nt_num: `${pfx}${fy}/C000001`,
              ntty: 'C',
              val: 2100,
            }),
          ],
        },
      ]);
      expect(out.file.hsn?.hsn_b2b).toEqual([
        expect.objectContaining({
          hsn_sc: '62114200',
          qty: 58,
          txval: 58000,
          iamt: 2900,
        }),
      ]);
      const docs = out.file.doc_issue?.doc_det ?? [];
      expect(docs.map((d) => d.doc_num)).toEqual(
        expect.arrayContaining([1, 5, 12]),
      );
      expect(docs.find((d) => d.doc_num === 1)?.docs).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            from: `${pfx}${fy}/B000001`,
            net_issue: 1,
          }),
        ]),
      );
      expect(docs.find((d) => d.doc_num === 5)?.docs).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            from: `${pfx}${fy}/C000001`,
            net_issue: 1,
          }),
        ]),
      );
      expect(out.summary.reconciliation.matches).toBe(true);
      // The store's till sales of earlier steps raise their own problems;
      // none names a transfer document.
      expect(
        out.summary.problems.flatMap((p) => p.examples).join(' '),
      ).not.toMatch(/\/[BC]0/);
      expect(
        out.summary.sections.find((x) => x.section === 'b2b'),
      ).toMatchObject({
        count: 1,
        taxableValue: 60000,
        igst: 3000,
      });
      expect(
        out.summary.sections.find((x) => x.section === 'cdnr'),
      ).toMatchObject({
        count: 1,
        taxableValue: 2000,
        igst: 100,
      });
    });

    it('7d-ii. RX-27 GSTR-3B: the warehouse GSTIN owes the transfer invoice net of its note (= GSTR-1); the Gujarat GSTIN takes its ITC in 4A(5)', async () => {
      const month = today().slice(0, 7);
      const tax = new TaxService(prisma);
      const gstr1 = new Gstr1Service(prisma, tax);
      const gstr3b = new Gstr3bService(prisma, gstr1);
      const g1 = (await gstr1.build(wh, ownerId, month)).summary;
      const mh = await gstr3b.summary(wh, ownerId, month);
      expect(mh.reconciliation.matches).toBe(true);
      expect(mh.table31.a.igst).toBe(g1.net.igst);
      expect(mh.table31.a.taxableValue).toBe(
        g1.net.taxableValue - mh.table31.c.taxableValue,
      );
      // Invoice IGST 3,000 - credit note 100: the GSTIN's only IGST.
      expect(mh.table31.a.igst).toBe(2900);
      const mhIgst = mh.table61.rows.find((r) => r.head === 'igst');
      expect(mhIgst).toMatchObject({ payable: 2900 });
      // B2B to a registered GSTIN: never in 3.2.
      expect(
        mh.table32.unregistered.find((r) => r.pos === '24'),
      ).toBeUndefined();
      // The source claims no ITC on its own transfer.
      expect(mh.outlets.every((o) => o.transfersIn === 0)).toBe(true);

      const gjOut = await gstr3b.summary(gj, ownerId, month);
      expect(gjOut.gstin).toBe(GSTIN_GJ);
      expect(gjOut.outlets.find((o) => o.id === gj)?.transfersIn).toBe(1);
      // Exactly the booked ITC (invoice 3,000 - short credit 100), never both.
      expect(gjOut.table4.available.allOther.igst).toBe(2900);
      expect(gjOut.table4.net.igst).toBe(2900);
      const gjIgst = gjOut.table61.rows.find((r) => r.head === 'igst');
      expect(gjIgst?.paidByItc.igst).toBe(Math.min(2900, gjIgst?.payable ?? 0));
      const reg = await gstr3b.registerCsv(gj, ownerId, month);
      const row = reg.csv
        .split(/\n/)
        .find((l) => l.includes(`${pfx}${fyOf()}/B000001`));
      expect(row).toContain(GSTIN);
      expect(row).toContain('58000.00');
      expect(row).toContain('2900.00');
      expect(row).toContain('4A(5)');
    });

    it('7e. RX-11 e-invoice: the transfer invoice and credit note are in the warehouse GSTIN’s bulk file (B2B to the GJ GSTIN, with the e-way bill), and the import records IRN and e-way bill', async () => {
      const w = await prisma.business.findUniqueOrThrow({
        where: { id: wh },
        select: { settings: true },
      });
      const s = w.settings as { tax: Record<string, unknown> };
      await prisma.business.update({
        where: { id: wh },
        data: {
          settings: {
            ...s,
            tax: { ...s.tax, gstConfig: { eInvoiceEnabled: true } },
          },
        },
      });
      const tax = new TaxService(prisma);
      const einv = new EinvoiceDocumentsService(prisma, tax);
      const ewb = new EwayBillService(prisma, tax);
      const range = { from: today(), to: today() };
      // On e-invoicing the transfer invoice's e-way bill goes with its IRN.
      const ewbList = await ewb.documents(wh, ownerId, range);
      const ewbInv = ewbList.documents.find(
        (x) => x.sourceId === invTransferId,
      );
      expect(ewbInv).toMatchObject({
        sourceKind: 'transfer',
        docType: 'INV',
        channel: 'irp',
        required: true,
        interState: true,
        threshold: 50000,
      });
      await ewb.saveTransport(wh, ownerId, 'transfer', invTransferId, {
        distanceKm: 280,
        mode: '1',
        vehicleNo: 'MH04AB1234',
      });

      const list = await einv.documents(wh, ownerId, range);
      const mine = list.documents.filter((x) => x.sourceId === invTransferId);
      expect(
        mine.map((x) => [x.sourceKind, x.docType, x.value]).sort(),
      ).toEqual(
        [
          ['transfer', 'INV', 63000],
          ['transfer_credit_note', 'CRN', 2100],
        ].sort(),
      );
      expect(mine.every((x) => x.problems.length === 0)).toBe(true);
      const out = await einv.exportBulk(wh, ownerId, range);
      const validate = new Ajv({
        strict: false,
        allErrors: true,
        unicodeRegExp: false,
      }).compile(nicEinvoiceSchema());
      const inv = out.file.find(
        (x) => x.DocDtls.No === `${pfx}${fyOf()}/B000001`,
      )!;
      const crn = out.file.find((x) => x.DocDtls.Typ === 'CRN')!;
      for (const doc of [inv, crn]) {
        if (!validate(doc)) throw new Error(JSON.stringify(validate.errors));
      }
      expect(inv.SellerDtls.Gstin).toBe(GSTIN);
      expect(inv.BuyerDtls).toMatchObject({ Gstin: GSTIN_GJ, Pos: '24' });
      expect(inv.ValDtls).toMatchObject({
        AssVal: 60000,
        IgstVal: 3000,
        TotInvVal: 63000,
      });
      expect(inv.ItemList[0]).toMatchObject({ HsnCd: '62114200', GstRt: 5 });
      expect(inv.EwbDtls).toMatchObject({ Distance: 280, VehNo: 'MH04AB1234' });
      expect(crn.RefDtls?.PrecDocDtls[0].InvNo).toBe(`${pfx}${fyOf()}/B000001`);

      const irn = 'b'.repeat(63) + '1';
      const ack = new Date(Date.now() + 330 * 60_000)
        .toISOString()
        .replace('T', ' ')
        .slice(0, 19);
      const res = await einv.importResponse(wh, ownerId, {
        buffer: Buffer.from(
          JSON.stringify([
            {
              AckNo: 112610000099001,
              AckDt: ack,
              Irn: irn,
              DocNo: inv.DocDtls.No,
              DocTyp: 'INV',
              TotInvVal: 63000,
              EwbNo: 241008680001,
              EwbDt: ack,
              EwbValidTill: ack,
              Status: 'ACT',
            },
          ]),
        ),
        originalname: 'irp-response.json',
      });
      expect(res.counts).toMatchObject({ generated: 1, error: 0 });
      const doc = await prisma.einvoiceDocument.findFirstOrThrow({
        where: {
          businessId: wh,
          sourceKind: 'transfer',
          sourceId: invTransferId,
        },
      });
      expect(doc).toMatchObject({ status: 'generated', irn, orderId: null });
      const ewbDoc = await prisma.ewayBillDocument.findFirstOrThrow({
        where: {
          businessId: wh,
          sourceKind: 'transfer',
          sourceId: invTransferId,
        },
      });
      expect(ewbDoc).toMatchObject({
        status: 'generated',
        ewbNo: '241008680001',
        channel: 'irp',
        orderId: null,
      });
      // GSTR-1 B2B now carries the IRN.
      const gstr1 = new Gstr1Service(prisma, tax);
      const file = await gstr1.file(wh, ownerId, today().slice(0, 7));
      expect(file.file.b2b?.[0].inv[0]).toMatchObject({
        irn,
        srctyp: 'e-Invoice',
      });
    });

    it('7f. RX-25 transfer source: the same-GSTIN challan goes to the e-way bill portal file as CHL / own use', async () => {
      const tax = new TaxService(prisma);
      const ewb = new EwayBillService(prisma, tax);
      const range = { from: today(), to: today(), all: true };
      const list = await ewb.documents(wh, ownerId, range);
      const chl = list.documents.find((x) => x.sourceId === transferId);
      expect(chl).toMatchObject({
        sourceKind: 'transfer',
        docType: 'CHL',
        channel: 'ewb_portal',
        docNumber: `WH${fyOf()}/T000001`,
        value: 3450,
      });
      await ewb.saveTransport(wh, ownerId, 'transfer', transferId, {
        distanceKm: 12,
        mode: '1',
        vehicleNo: 'MH02CD5678',
      });
      const out = await ewb.exportBulk(wh, ownerId, {
        from: today(),
        to: today(),
      });
      const bill = out.file.billLists.find(
        (b) => b.docNo === `WH${fyOf()}/T000001`,
      )!;
      expect(bill).toMatchObject({
        docType: 'CHL',
        subSupplyType: 5,
        fromGstin: GSTIN,
        toGstin: GSTIN,
        totInvValue: 3450,
        igstValue: 0,
        cgstValue: 0,
      });
      const res = await ewb.importResponse(wh, ownerId, {
        buffer: Buffer.from(
          JSON.stringify([
            {
              docNo: bill.docNo,
              docDate: bill.docDate,
              ewayBillNo: 271008680777,
              ewayBillDate: (() => {
                const ist = new Date(Date.now() + 330 * 60_000).toISOString();
                return `${ist.slice(8, 10)}/${ist.slice(5, 7)}/${ist.slice(0, 4)} ${ist.slice(11, 19)}`;
              })(),
              totInvValue: bill.totInvValue,
            },
          ]),
        ),
        originalname: 'ewb-result.json',
      });
      expect(res.counts).toMatchObject({ generated: 1, error: 0 });
      const doc = await prisma.ewayBillDocument.findFirstOrThrow({
        where: { businessId: wh, sourceKind: 'transfer', sourceId: transferId },
      });
      expect(doc).toMatchObject({ status: 'generated', ewbNo: '271008680777' });
    });

    it('5g. RX-47: low at the store → suggestion → transfer request from the warehouse; low at the warehouse → draft PO', async () => {
      const suppliers = new SupplierService(prisma);
      const pos = new PurchaseOrderService(
        prisma,
        new StockAvailabilityService(prisma),
        { emit: () => true } as never,
        suppliers,
      );
      const replenish = new ReplenishmentService(prisma, transfers, pos);
      const actor = manager(ownerId);
      // The chain is on Enterprise (plan §8 Q8): inventory automation (Pro)
      // and stock transfers come with the tier, not with the coverage grant.
      await prisma.businessFeatureGrant.createMany({
        data: [wh, st].map((businessId) => ({
          businessId,
          slug: 'tier:ENTERPRISE',
          source: 'comp',
          expiresAt: new Date(Date.now() + 365 * 86_400_000),
          createdBy: 'test:golden-hq-rx47',
        })),
      });
      // A tee the warehouse holds (30) and the store is nearly out of (1).
      const tee = `TEE-${run}`;
      const stTee = (await stockItem(st, tee, 1, 200)).id;
      await stockItem(wh, tee, 30, 180);
      await replenish.upsertRules(
        st,
        {
          inventoryItemIds: [stTee],
          mode: 'fixed',
          reorderPoint: 5,
          reorderQuantity: 0,
          maxLevel: 12,
          source: 'warehouse',
          sourceBusinessId: wh,
        },
        actor,
      );
      // A belt the warehouse buys from a supplier, low there (2 < 10).
      const supplierId = (
        await suppliers.create(
          wh,
          { name: `Belt Works ${run}`, stateCode: '27' },
          actor,
        )
      ).id;
      const whBelt = (await stockItem(wh, `BELT-${run}`, 2, 90)).id;
      await replenish.upsertRules(
        wh,
        {
          inventoryItemIds: [whBelt],
          mode: 'fixed',
          reorderPoint: 10,
          reorderQuantity: 50,
          source: 'supplier',
          supplierId,
        },
        actor,
      );

      // HQ sees both, from the right sources, quantities only.
      const hqView = await replenish.hqSuggestions(franchiseId, ownerId);
      const at = (id: string) =>
        hqView.outlets.find((o) => o.businessId === id);
      expect(at(st)).toMatchObject({
        state: 'ok',
        needCount: 1,
        fromWarehouse: 1,
      });
      expect(at(wh)).toMatchObject({
        state: 'ok',
        needCount: 1,
        fromSupplier: 1,
      });

      // The store: up to 12 from the warehouse, which holds 30.
      const s1 = await replenish.suggestions(st);
      expect(s1.lines).toHaveLength(1);
      expect(s1.lines[0]).toMatchObject({
        inventoryItemId: stTee,
        source: 'warehouse',
        warehouse: { id: wh, onHand: '30.000' },
        suggestedQty: '11.000',
        problem: null,
      });
      const body = {
        idempotencyKey: `ghqrx47st${run}`,
        lines: [{ inventoryItemId: stTee, qty: 11 }],
      };
      const d1 = await replenish.createDrafts(st, body, actor);
      expect(d1.failed).toEqual([]);
      expect(d1.purchaseOrders).toEqual([]);
      expect(d1.transfers).toHaveLength(1);
      const request = await prisma.stockTransfer.findUniqueOrThrow({
        where: { id: d1.transfers[0].id },
        include: { lines: true },
      });
      // A request the warehouse still has to approve: nothing moved.
      expect([
        request.status,
        request.businessId,
        request.toBusinessId,
      ]).toEqual(['requested', wh, st]);
      expect(
        request.lines.map((l) => [l.sku, l.qtyRequestedBase.toFixed(3)]),
      ).toEqual([[tee, '11.000']]);
      expect(Number((await item(stTee)).stockBase)).toBe(1);
      // A retry of the same confirmation makes no second request.
      const again = await replenish.createDrafts(st, body, actor);
      expect(again.transfers).toEqual([
        expect.objectContaining({ id: d1.transfers[0].id, replay: true }),
      ]);
      // The request counts as inbound: nothing more to suggest.
      expect((await replenish.suggestions(st)).lines).toEqual([]);

      // The warehouse: 50 from the supplier, as a draft PO (not sent).
      const s2 = await replenish.suggestions(wh);
      expect(
        s2.lines.map((l) => [l.inventoryItemId, l.source, l.suggestedQty]),
      ).toEqual([[whBelt, 'supplier', '50.000']]);
      const d2 = await replenish.createDrafts(
        wh,
        {
          idempotencyKey: `ghqrx47wh${run}`,
          lines: [{ inventoryItemId: whBelt, qty: 50 }],
        },
        actor,
      );
      expect(d2.purchaseOrders).toHaveLength(1);
      const po = await prisma.purchaseOrder.findUniqueOrThrow({
        where: { id: d2.purchaseOrders[0].id },
        include: { items: true },
      });
      expect([po.businessId, po.status, po.supplierId]).toEqual([
        wh,
        'draft',
        supplierId,
      ]);
      expect(
        po.items.map((i) => [i.inventoryItemId, i.qtyBase.toFixed(3)]),
      ).toEqual([[whBelt, '50.000']]);
      expect((await replenish.suggestions(wh)).lines).toEqual([]);
      // Clean the store request so the refusals below start from a quiet store.
      await transfers.cancel(
        st,
        d1.transfers[0].id,
        { idempotencyKey: `ghqrx47cx${run}` },
        actor,
      );
    });

    it.each([
      ['an outlet with no GSTIN', () => nr, 'TRANSFER_NEEDS_GSTIN'],
      ['a franchisee', () => fz, 'TRANSFER_NEEDS_SALE'],
      ['another brand', () => xx, 'TRANSFER_PARTNER_NOT_FOUND'],
    ])('6. refuses %s', async (_n, to, code) => {
      await expect(
        transfers.create(
          wh,
          {
            fromBusinessId: wh,
            toBusinessId: to(),
            lines: [{ inventoryItemId: whItem.M, qty: 1 }],
            idempotencyKey: `ghq-x-${code}-${run}`,
          },
          manager(ownerId),
        ),
      ).rejects.toMatchObject({ response: { code } });
    });

    it('8. RX-29 books: each outlet balances, stock in hand = its stock ledger, and the branch accounts net to zero across each pair', async () => {
      const projector = new LedgerProjector(prisma);
      // The destination's receipts re-arm the source (challan transit), so
      // drain until nothing is left for any of the three outlets.
      for (let i = 0; i < 10; i++) {
        let units = 0;
        for (const b of [wh, st, gj]) {
          const t = await projector.drain(500, {
            businessId: b,
            onError: (k, e) => {
              throw new Error(
                `${k}: ${e instanceof Error ? e.message : 'unknown'}`,
              );
            },
          });
          units += t.units;
        }
        if (units === 0) break;
      }
      const left = await prisma.accountingOutbox.count({
        where: {
          businessId: { in: [wh, st, gj] },
          projectedAt: null,
          docType: { in: [...PROJECTED_DOC_TYPES] },
        },
      });
      expect(left).toBe(0);
      const balances = async (b: string) => {
        const rows = await prisma.$queryRaw<
          Array<{ code: string; net: string }>
        >`
          SELECT a.code, SUM(l.debit - l.credit)::text AS net
          FROM journal_lines l
          JOIN ledger_accounts a ON a.id = l.account_id AND a.business_id = l.business_id
          WHERE l.business_id = ${b}
          GROUP BY a.code`;
        return new Map(rows.map((r) => [r.code, Number(r.net)]));
      };
      const ledgerValue = async (b: string) => {
        const [{ v }] = await prisma.$queryRaw<Array<{ v: string }>>`
          SELECT COALESCE(SUM(value), 0)::text AS v FROM stock_transactions WHERE business_id = ${b}`;
        return Number(v);
      };
      const books = new LedgerService(prisma);
      const asOf = formatDateOnlyInTz(new Date(Date.now() + 86_400_000), TZ);
      const net: Record<string, Map<string, number>> = {};
      // Straight from the live outbox path (no rebuild yet).
      for (const b of [wh, st, gj]) {
        const tb = await books.trialBalance(b, { asOf });
        expect(tb.balanced).toBe(true);
        net[b] = await balances(b);
        expect((net[b].get('inventory') ?? 0).toFixed(2)).toBe(
          (await ledgerValue(b)).toFixed(2),
        );
      }
      const pair = (x: string, y: string) =>
        (
          (net[x].get(`inter_branch.${y}`) ?? 0) +
          (net[y].get(`inter_branch.${x}`) ?? 0)
        ).toFixed(2);
      // Challans (one GSTIN): both sides book each receipt, so the pair nets
      // to zero at all times; the source has received goods off transit.
      expect(net[wh].get(`inter_branch.${st}`)).toBeGreaterThan(0);
      expect(pair(wh, st)).toBe('0.00');
      // The invoice to Gujarat: closed (58 of 60) and its credit note issued.
      expect(net[gj].get(`inter_branch.${wh}`)).toBeLessThan(0);
      expect(pair(wh, gj)).toBe('0.00');
      expect(net[wh].get('sales.branch_transfer')).toBeLessThan(0);
      expect(net[gj].get('tax.input.igst.5')).toBeGreaterThan(0);
      // The HQ steps seeded some orders straight into the database (no
      // outbox marker, sales only): the backfill picks them up, as on a real
      // database; after it the books still balance and a second pass is a
      // no-op on every outlet.
      for (const b of [wh, st, gj]) {
        await projector.rebuildBusiness(b, { apply: true });
        expect((await books.trialBalance(b, { asOf })).balanced).toBe(true);
      }
      for (const b of [wh, st, gj]) {
        expect(
          await projector.rebuildBusiness(b, { apply: true }),
        ).toMatchObject({
          posted: 0,
          reversed: 0,
        });
      }
    });

    it('8b. RX-43 HQ transfers, purchasing and stock health equal each outlet’s own figures', async () => {
      const oversight = new HqOversightService(prisma);
      const role = 'restaurant_owner';
      const own = async (b: string, status: string, direction?: 'in' | 'out') =>
        (
          await transfers.list(
            b,
            {
              status: status as never,
              ...(direction ? { direction } : {}),
              limit: 200,
              offset: 0,
            },
            role,
          )
        ).transfers;

      const hqT = await oversight.transfers(franchiseId, ownerId, {});
      const at = (id: string) => hqT.outlets.find((o) => o.businessId === id);
      for (const b of [wh, st, gj]) {
        const road = [
          ...(await own(b, 'in_transit')),
          ...(await own(b, 'partially_received')),
        ];
        expect(at(b).inTransitIn + at(b).inTransitOut).toBe(road.length);
        expect(at(b).requested).toBe((await own(b, 'requested')).length);
        expect(at(b).awaitingDispatch).toBe(
          (await own(b, 'approved', 'out')).length,
        );
        // Everything here closed today: inside the 30-day window.
        const closed = await own(b, 'received', 'in');
        expect(at(b).received).toBe(closed.length);
        const sum = (k: 'valueShort' | 'valueDamaged' | 'valueReceived') =>
          closed.reduce((s, t) => s + Number(t[k] ?? 0), 0).toFixed(2);
        expect(at(b).shortValue).toBe(sum('valueShort'));
        expect(at(b).damagedValue).toBe(sum('valueDamaged'));
        expect(at(b).receivedValue).toBe(sum('valueReceived'));
      }
      // The store's partial receive (1 short, 1 damaged) and Gujarat's 58 of 60.
      expect(at(st).discrepancies).toBeGreaterThanOrEqual(1);
      expect(at(gj).discrepancies).toBe(1);
      const disc = await oversight.transfers(franchiseId, ownerId, {
        state: 'discrepancy',
      });
      expect(disc.transfers.map((t) => t.id)).toContain(transferId);
      expect(disc.total).toBe(hqT.summary.discrepancies);
      // The franchisee and the other brand never appear.
      expect(hqT.outlets.map((o) => o.businessId)).not.toContain(xx);
      // Goods on the road per outlet = RX-37 HQ stock's in-transit value.
      const stockTotals = (await hq.stock(franchiseId, ownerId, { by: 'sku' }))
        .outletTotals;
      for (const b of [wh, st, gj]) {
        expect(at(b).inTransitInValue).toBe(
          stockTotals.find((t) => t.businessId === b)?.inTransitValue,
        );
      }

      // Purchasing at the warehouse: the RX-47 draft PO and an opening payable.
      const suppliers = new SupplierService(prisma);
      const supplierId = (
        await suppliers.create(
          wh,
          { name: `Opening Mills ${run}`, stateCode: '27' },
          manager(ownerId),
        )
      ).id;
      await prisma.supplier.update({
        where: { id: supplierId },
        data: {
          openingBalance: 5000,
          openingBalanceOn: new Date(Date.now() - 45 * 86_400_000),
          openingBalanceCurrency: 'INR',
        },
      });
      // An advance of 1,000 (unallocated) and a payment of 700 voided (RX-07b:
      // off the books, so off HQ too).
      const payment = (n: number, amount: number, voided: boolean) =>
        prisma.vendorPayment.create({
          data: {
            businessId: wh,
            number: 900_000 + n,
            supplierId,
            paidOn: new Date(),
            method: 'bank_transfer',
            paidFrom: 'bank',
            amount,
            currency: 'INR',
            createdBy: ownerId,
            ...(voided
              ? { voidedAt: new Date(), voidedBy: ownerId, voidReason: 'test' }
              : {}),
          },
        });
      await payment(1, 1000, false);
      await payment(2, 700, true);
      // A direct receipt: 10 × ₹40, 4 already billed, ₹50 freight not billed.
      const grn = await prisma.purchaseReceipt.create({
        data: {
          businessId: wh,
          kind: 'direct',
          number: 900_001,
          supplierId,
          receivedBy: ownerId,
          goodsValue: 400,
          freightAmount: 50,
          landedValue: 450,
        },
      });
      await prisma.purchaseReceiptLine.create({
        data: {
          businessId: wh,
          receiptId: grn.id,
          inventoryItemId: whItem.M,
          qty: 10,
          qtyBase: 10,
          unitCost: 40,
          unitCostBase: 45,
          value: 400,
          receivedTotalBase: 10,
          variancePct: 0,
          verdict: 'within',
          billedQty: 4,
        },
      });
      const hqP = await oversight.purchasing(franchiseId, ownerId, {});
      const whP = hqP.outlets.find((o) => o.businessId === wh);
      const payables = new PayablesService(prisma, {} as never, {} as never);
      const mine = (await payables.list(wh, { limit: 50, offset: 0 }))
        .totals[0];
      expect(whP).toMatchObject({
        balance: mine.balance,
        open: mine.open,
        credit: mine.credit,
        overdue: mine.overdue,
        ageing: mine.ageing,
        suppliersOwed: 1,
      });
      // 5,000 owed less the 1,000 advance; the voided 700 counts nowhere.
      expect(whP.balance).toBe('4000.00');
      expect(whP.advances).toBe('1000.00');
      // Receipts to bill = what RX-05 `billable` offers: 6 × ₹40 + ₹50 freight.
      const billable = await new PurchaseBillService(prisma).billable(
        wh,
        supplierId,
      );
      const offered = billable.receipts.reduce(
        (s, r) =>
          s +
          (r.chargesBilled ? 0 : Number(r.charges)) +
          r.lines.reduce(
            (t, l) =>
              t +
              Math.round(Number(l.unbilledQty) * Number(l.grnUnitCost) * 100) /
                100,
            0,
          ),
        0,
      );
      expect(billable.receipts.map((r) => r.receiptId)).toEqual([grn.id]);
      expect(whP.receiptsToBill).toBe(1);
      expect(whP.receiptsToBillValue).toBe(offered.toFixed(2));
      expect(whP.receiptsToBillValue).toBe('290.00');
      expect(whP.draftPos).toBe(
        await prisma.purchaseOrder.count({
          where: { businessId: wh, status: 'draft' },
        }),
      );
      expect(whP.draftPos).toBeGreaterThanOrEqual(1);
      // The franchisee shares only the console: named, never read.
      expect(hqP.consoleOnly.map((o) => o.businessId)).toEqual([fz]);
      expect(hqP.outlets.map((o) => o.businessId)).not.toContain(fz);

      // Stock health: the store's tee (1 on hand, min 5) is low.
      const replenish = new ReplenishmentService(
        prisma,
        transfers,
        new PurchaseOrderService(
          prisma,
          new StockAvailabilityService(prisma),
          { emit: () => true } as never,
          suppliers,
        ),
      );
      const health = await replenish.hqStockHealth(franchiseId, ownerId);
      const stH = health.outlets.find((o) => o.businessId === st);
      expect(stH.low).toBeGreaterThanOrEqual(1);
      expect(stH.lines.map((l) => l.sku)).toContain(`TEE-${run}`);
      const own5 = await replenish.suggestions(st, { all: true });
      expect(stH.rules).toBe(own5.ruleCount);
      // The same levels as the store's own Reorder screen (all rules).
      const ownHealth = stockHealthOf(own5.lines);
      expect([stH.low, stH.over]).toEqual([ownHealth.low, ownHealth.over]);
      expect(stH.lines).toEqual(ownHealth.lines);
    });

    it('8c. RX-44 HQ P&L: each outlet column = its own Books P&L; the brand total eliminates the Gujarat transfer invoice', async () => {
      const pnl = new HqPnlService(prisma);
      const books = new LedgerService(prisma);
      // The outlets joined at the start of a day 60 days ago (books are kept
      // by day: HQ reads from the first whole day in the brand).
      const today = formatDateOnlyInTz(new Date(), TZ);
      const from = shiftDateKey(today, -60);
      const joinedAt = parseFinanceRange(from, from, TZ).start;
      await prisma.business.updateMany({
        where: { id: { in: [wh, st, gj, nr, fz] } },
        data: joinedLongAgo(joinedAt),
      });
      // The store closed its books through yesterday: marked, not hidden.
      const yesterday = shiftDateKey(today, -1);
      await prisma.ledgerPeriodLock.create({
        data: {
          businessId: st,
          lockedThrough: new Date(`${yesterday}T00:00:00Z`),
          lockedBy: ownerId,
        },
      });

      const hqPl = await pnl.profitAndLoss(franchiseId, ownerId, {
        from,
        to: today,
      });
      expect(hqPl.money).toBe(true);
      // The franchisee shares only the console; the other brand never appears.
      expect(hqPl.consoleOnly.map((o) => o.businessId)).toEqual([fz]);
      const ids = hqPl.outlets.map((o) => o.businessId);
      expect(ids).toEqual(expect.arrayContaining([wh, st, gj]));
      expect(ids).not.toContain(fz);
      expect(ids).not.toContain(xx);
      const [inr] = hqPl.currencies;
      expect(hqPl.currencies).toHaveLength(1);

      // Parity: every outlet column is the outlet's own Books P&L.
      for (const b of [wh, st, gj]) {
        const col = hqPl.outlets.find((o) => o.businessId === b);
        expect(col.from).toBe(from);
        const own = await books.profitAndLoss(b, { from, to: today });
        expect(col.totals).toMatchObject({
          revenue: own.totals.revenue.toFixed(2),
          costOfSales: own.totals.costOfSales.toFixed(2),
          grossProfit: own.totals.grossProfit.toFixed(2),
          grossMarginPct: own.totals.grossMarginPct,
          expenses: own.totals.expenses.toFixed(2),
          netProfit: own.netProfit.toFixed(2),
        });
        const i = inr.outletIds.indexOf(b);
        for (const line of [...own.income, ...own.expenses]) {
          const key = line.account.code.startsWith('expense.cat.')
            ? `expense.cat:${line.account.name.trim().toLowerCase()}`
            : line.account.code;
          const row = inr.rows.find((r) => r.key === key);
          expect([key, row?.amounts[i]]).toEqual([key, line.amount.toFixed(2)]);
        }
        expect(col.lockedThrough).toBe(
          b === st ? yesterday : (await books.periodLock(b)).lockedThrough,
        );
        expect(own.lockedThrough).toBe(col.lockedThrough);
      }
      expect(hqPl.outlets.find((o) => o.businessId === st).locked).toBe(false);

      // Eliminations: the warehouse's deemed sale to Gujarat, its cost and
      // Gujarat's transfer price difference are internal to the brand.
      const row = (k: string) => inr.rows.find((r) => r.key === k);
      const sale = row('sales.branch_transfer');
      expect(Number(sale.amounts[inr.outletIds.indexOf(wh)])).toBeGreaterThan(
        0,
      );
      expect(sale.eliminated).toBe(sale.outletTotal);
      expect(sale.consolidated).toBe('0.00');
      expect(Number(row('cogs').eliminated)).toBeGreaterThan(0);
      // Transferred at WAC the price difference is 0 (no line); when there
      // is one, it is internal too.
      expect(row('branch_transfer_margin')?.consolidated ?? '0.00').toBe(
        '0.00',
      );
      expect(Number(inr.eliminations.revenue)).toBeGreaterThan(0);
      // Independent check: once closed with its credit note, the Gujarat
      // invoice moves the brand's profit only by the paisa rounding; the 2
      // short pieces stay a loss at the warehouse's cost (kept in cost of
      // sales) and damaged goods in transit loss.
      const [gjT] = await prisma.$queryRaw<
        Array<{ rounding: string; short: string }>
      >`
        SELECT COALESCE(SUM(value_rounding), 0)::text AS rounding,
               COALESCE(SUM(value_short), 0)::text AS short
          FROM stock_transfers
         WHERE business_id = ${wh} AND to_business_id = ${gj}
           AND document_kind = 'invoice'`;
      expect(Number(gjT.short)).toBeGreaterThan(0);
      expect(inr.eliminations.netProfit).toBe(Number(gjT.rounding).toFixed(2));
      const net = (t: { netProfit: string }) => Number(t.netProfit);
      expect(net(inr.consolidated).toFixed(2)).toBe(
        (net(inr.outletTotal) - Number(gjT.rounding)).toFixed(2),
      );
      // The transit loss on the store's challan stays a loss to the brand.
      expect(row('transit_loss').eliminated).toBe('0.00');

      // Narrowed to the warehouse alone, Gujarat isn't a column: no elimination.
      const whOnly = await pnl.profitAndLoss(franchiseId, ownerId, {
        from,
        to: today,
        businessId: wh,
      });
      expect(whOnly.outlets.map((o) => o.businessId)).toEqual([wh]);
      expect(whOnly.currencies[0].eliminations.revenue).toBe('0.00');
      expect(
        whOnly.currencies[0].rows.find((r) => r.key === 'sales.branch_transfer')
          .consolidated,
      ).toBe(sale.outletTotal);

      // A comparison never changes the period's own figures.
      const vs = await pnl.profitAndLoss(franchiseId, ownerId, {
        from,
        to: today,
        compare: 'last_year',
      });
      expect(vs.currencies[0].consolidated).toEqual(inr.consolidated);
      expect(vs.currencies[0].comparison).not.toBeNull();

      // The CSV: one block, a column per outlet, the brand total.
      const csv = hqPnlCsv(hqPl);
      expect(csv.split('\n')[0]).toContain(`DC ${run}`);
      expect(csv).toContain('Eliminated (inter-branch)');
    });

    it('8d. RX-45 HQ balance sheet: each outlet column = its own balance sheet; the brand balances; the branch accounts between the outlets cancel', async () => {
      const hq = new HqBalanceSheetService(prisma);
      const books = new LedgerService(prisma);
      const none = { list: async () => ({ totals: [] }) } as never;
      const own = new BalanceSheetService(prisma, books, none, none);
      const today = formatDateOnlyInTz(new Date(), TZ);
      const report = await hq.balanceSheet(franchiseId, ownerId, { asOf: today });
      expect(report.money).toBe(true);
      expect(report.consoleOnly.map((o) => o.businessId)).toEqual([fz]);
      const ids = report.outlets.map((o) => o.businessId);
      expect(ids).toEqual(expect.arrayContaining([wh, st, gj]));
      expect(ids).not.toContain(fz);
      expect(ids).not.toContain(xx);
      expect(report.currencies).toHaveLength(1);
      const [inr] = report.currencies;
      for (const b of [wh, st, gj]) {
        const col = report.outlets.find((o) => o.businessId === b);
        expect(col.included).toBe(true);
        const mine = await own.balanceSheet(b, { asOf: today });
        expect(mine.totals.balanced).toBe(true);
        expect(col.totals).toMatchObject({
          assets: mine.totals.assets.toFixed(2),
          liabilities: mine.totals.liabilities.toFixed(2),
          equity: mine.totals.equity.toFixed(2),
          balanced: true,
        });
        // A Books link only where the outlet's Books are on.
        if (!col.booksOn) expect(col.link).toBeNull();
      }
      expect(inr.consolidated.balanced).toBe(true);
      // Every transfer between them is closed (RX-29 step 8): the branch
      // accounts cancel exactly.
      const branch = inr.rows.find((r) => r.key === 'inter_branch');
      expect(branch).toBeDefined();
      expect(Number(inr.eliminated)).toBeGreaterThan(0);
      expect(branch.outletTotal).toBe('0.00');
      expect(inr.interBranchDifference).toBe('0.00');
      expect(inr.rows.some((r) => r.code.startsWith('inter_branch.'))).toBe(false);

      // Narrowed to the warehouse alone: nothing to cancel against.
      const whOnly = await hq.balanceSheet(franchiseId, ownerId, {
        asOf: today,
        businessId: wh,
      });
      expect(whOnly.outlets.map((o) => o.businessId)).toEqual([wh]);
      expect(whOnly.currencies[0].rows.some((r) => r.key === 'inter_branch')).toBe(false);
      expect(whOnly.currencies[0].eliminated).toBe('0.00');
      expect(whOnly.currencies[0].consolidated.balanced).toBe(true);

      // Before the outlets joined, nothing is read.
      const early = await hq.balanceSheet(franchiseId, ownerId, {
        asOf: shiftDateKey(today, -90),
      });
      expect(early.currencies).toEqual([]);
      expect(early.outlets.every((o) => !o.included && o.totals === null)).toBe(true);

      const csv = hqBalanceSheetCsv(report);
      expect(csv.split('\n')[0]).toContain(`DC ${run}`);
      expect(csv).toContain('Inter-branch difference (in transit)');
    });

    it('9. RX-51 brand supplier master → central PO at the warehouse → short GRN → transfers per allocation (challan + invoice) → short settled → HQ', async () => {
      const actor = manager(ownerId);
      const brandSuppliers = new BrandSupplierService(prisma);
      const suppliers = new SupplierService(prisma);
      const pos = new PurchaseOrderService(
        prisma,
        new StockAvailabilityService(prisma),
        { emit: () => true } as never,
        suppliers,
      );
      const central = new CentralPoService(prisma, transfers);

      // ── Brand supplier master: one row at HQ, linked into the outlets ──
      const brandRow = await brandSuppliers.create(
        franchiseId,
        {
          name: `Loom Mills ${run}`,
          code: `LM${run.slice(0, 6).toUpperCase()}`,
          stateCode: '27',
          creditDays: 15,
          bank: {
            holder: 'Loom Mills',
            accountNumber: '001234567890',
            ifsc: 'HDFC0001234',
          },
        },
        ownerId,
      );
      expect(brandRow.bankAccountLast4).toBe('7890');
      const linked = await brandSuppliers.link(
        franchiseId,
        brandRow.id,
        [wh, st, gj, fz],
        ownerId,
      );
      const outcome = Object.fromEntries(
        linked.results.map((r) => [r.businessId, [r.status, r.reason]]),
      );
      expect(outcome[wh]).toEqual(['created', null]);
      expect(outcome[st]).toEqual(['created', null]);
      expect(outcome[gj]).toEqual(['created', null]);
      // The franchisee shares only the console: HQ writes nothing there.
      expect(outcome[fz]).toEqual(['skipped', 'console_access']);
      const copies = await prisma.supplier.findMany({
        where: { brandSupplierId: brandRow.id },
        select: {
          businessId: true,
          bankDetails: true,
          creditDays: true,
          id: true,
        },
      });
      expect(copies.map((c) => c.businessId).sort()).toEqual(
        [wh, st, gj].sort(),
      );
      // Each copy is the outlet's own row, the bank sealed and openable.
      for (const c of copies) {
        expect(c.bankDetails).not.toContain('001234567890');
        expect(openSupplierBank(c.bankDetails)?.accountNumber).toBe(
          '001234567890',
        );
      }
      // An HQ edit reaches every linked copy; the outlet can't change it, but keeps its notes.
      const edited = await brandSuppliers.update(
        franchiseId,
        brandRow.id,
        { creditDays: 30 },
        ownerId,
      );
      expect(edited.supplier.version).toBe(2);
      expect(edited.results.filter((r) => r.status === 'synced')).toHaveLength(
        3,
      );
      const whSupplier = copies.find((c) => c.businessId === wh)!;
      expect(
        (
          await prisma.supplier.findUniqueOrThrow({
            where: { id: whSupplier.id },
          })
        ).creditDays,
      ).toBe(30);
      await expect(
        suppliers.update(wh, whSupplier.id, { name: 'Someone else' }, actor),
      ).rejects.toMatchObject({ response: { code: 'SUPPLIER_BRAND_MANAGED' } });
      const kept = await suppliers.update(
        wh,
        whSupplier.id,
        { notes: 'Dock 2' },
        actor,
      );
      expect([kept.notes, kept.brandManaged]).toEqual(['Dock 2', true]);

      // ── Central PO: 10 shirts at the warehouse, 6 for Andheri, 4 for Surat ──
      const shirt = `SHIRT-${run}`;
      const whShirt = (await stockItem(wh, shirt, 0, 0)).id;
      const stShirt = (await stockItem(st, shirt, 0, 0)).id;
      const gjShirt = (await stockItem(gj, shirt, 0, 0)).id;
      const { purchaseOrder: po } = await pos.create(
        wh,
        {
          supplierId: whSupplier.id,
          status: 'sent',
          items: [{ inventoryItemId: whShirt, quantity: 10, unitPrice: 400 }],
          idempotencyKey: `ghq-rx51-po-${run}`,
        },
        actor,
      );
      const lineId = po.lines[0].id;
      const view0 = await central.view(wh, po.id);
      expect(view0.warehouse).toBe(true);
      // GST type per pair, from the partner rule: one GSTIN → challan, another → invoice.
      const doc = Object.fromEntries(
        view0.branches.map((b) => [b.businessId, b.document]),
      );
      expect([doc[st], doc[gj]]).toEqual(['challan', 'invoice']);
      expect(doc[fz]).toBeUndefined();
      await expect(
        central.setAllocations(
          wh,
          po.id,
          {
            idempotencyKey: `ghq-rx51-a0-${run}`,
            entries: [
              { purchaseOrderItemId: lineId, businessId: st, qty: 7 },
              { purchaseOrderItemId: lineId, businessId: gj, qty: 4 },
            ],
          },
          actor,
        ),
      ).rejects.toMatchObject({ response: { code: 'PO_ALLOCATION_INVALID' } });
      const allocated = await central.setAllocations(
        wh,
        po.id,
        {
          idempotencyKey: `ghq-rx51-a1-${run}`,
          entries: [
            { purchaseOrderItemId: lineId, businessId: st, qty: 6 },
            { purchaseOrderItemId: lineId, businessId: gj, qty: 4 },
          ],
        },
        actor,
      );
      expect(allocated.state).toBe('allocated');
      // A store can't allocate: only a warehouse buys centrally.
      await expect(central.view(st, po.id)).rejects.toThrow();

      // ── Short GRN at the warehouse: 8 of 10 arrive (the line stays open) ──
      await pos.receiveItems(
        wh,
        po.id,
        {
          items: [{ purchaseOrderItemId: lineId, receivedQuantity: 8 }],
          idempotencyKey: `ghq-rx51-grn-${run}`,
        },
        actor,
      );
      expect(Number((await item(whShirt)).stockBase)).toBe(8);
      const view1 = await central.view(wh, po.id);
      const send = Object.fromEntries(
        view1.lines[0].cells.map((c) => [c.businessId, c.sendNow]),
      );
      // Pro rata to 6:4 over 8 = 4.8 / 3.2 → 5 / 3 (largest remainder, whole pieces).
      expect([send[st], send[gj]]).toEqual(['5.000', '3.000']);

      const runKey = `ghq-rx51-run-${run}`;
      const r1 = await central.createTransfers(wh, po.id, runKey, actor);
      expect(r1.results.map((r) => [r.businessId, r.status])).toEqual([
        [st, 'created'],
        [gj, 'created'],
      ]);
      const made = await prisma.stockTransfer.findMany({
        where: { id: { in: r1.results.map((r) => r.transferId!) } },
        include: { lines: true },
      });
      const toSt = made.find((t) => t.toBusinessId === st)!;
      const toGj = made.find((t) => t.toBusinessId === gj)!;
      // Each transfer is the warehouse's own document (source), approved, the paper by pair.
      expect([toSt.businessId, toSt.status, toSt.documentKind]).toEqual([
        wh,
        'approved',
        'challan',
      ]);
      expect([toGj.businessId, toGj.status, toGj.documentKind]).toEqual([
        wh,
        'approved',
        'invoice',
      ]);
      expect(toSt.lines.map((l) => l.qtyRequestedBase.toFixed(3))).toEqual([
        '5.000',
      ]);
      expect(toGj.lines.map((l) => l.qtyRequestedBase.toFixed(3))).toEqual([
        '3.000',
      ]);
      // A retry of the same run replays; nothing more is planned.
      const again = await central.createTransfers(wh, po.id, runKey, actor);
      expect(again.results.map((r) => r.status)).toEqual([
        'replayed',
        'replayed',
      ]);
      expect(
        await prisma.stockTransfer.count({
          where: {
            businessId: wh,
            toBusinessId: { in: [st, gj] },
            note: `From PO ${po.orderNumber}`,
          },
        }),
      ).toBe(2);

      // ── Dispatch both (challan at WAC; inter-GSTIN invoice at WAC with IGST) ──
      await transfers.dispatch(
        wh,
        toSt.id,
        { idempotencyKey: `ghq-rx51-d1-${run}` },
        actor,
      );
      const { transfer: inv } = await transfers.dispatch(
        wh,
        toGj.id,
        {
          idempotencyKey: `ghq-rx51-d2-${run}`,
          lines: [
            {
              lineId: toGj.lines[0].id,
              qty: 3,
              hsnCode: '62052000',
              gstRate: 5,
            },
          ],
        },
        actor,
      );
      expect(inv.invoice).toMatchObject({
        supplyType: 'inter',
        valuation: 'wac',
        taxableValue: '1200.00',
        igst: '60.00',
      });
      expect(Number((await item(whShirt)).stockBase)).toBe(0);
      // Allocation can't go below what left the warehouse.
      await expect(
        central.setAllocations(
          wh,
          po.id,
          {
            idempotencyKey: `ghq-rx51-a2-${run}`,
            entries: [
              { purchaseOrderItemId: lineId, businessId: st, qty: 4 },
              { purchaseOrderItemId: lineId, businessId: gj, qty: 4 },
            ],
          },
          actor,
        ),
      ).rejects.toMatchObject({
        response: { code: 'PO_ALLOCATION_BELOW_SENT' },
      });

      // Andheri receives in its own scope: stock at the warehouse WAC.
      await transfers.receive(
        st,
        toSt.id,
        {
          idempotencyKey: `ghq-rx51-r1-${run}`,
          lines: [{ lineId: toSt.lines[0].id, qtyReceived: 5 }],
        },
        actor,
      );
      const stAfter = await item(stShirt);
      expect([Number(stAfter.stockBase), Number(stAfter.avgCostBase)]).toEqual([
        5, 400,
      ]);
      expect(Number((await item(gjShirt)).stockBase)).toBe(0);

      // ── The supplier won't send the last 2: close the line short; the shortfall settles ──
      await pos.receiveItems(
        wh,
        po.id,
        {
          items: [
            {
              purchaseOrderItemId: lineId,
              receivedQuantity: 0,
              closeShort: true,
              reasonCode: 'supplier_short',
            },
          ],
          idempotencyKey: `ghq-rx51-grn2-${run}`,
        },
        actor,
      );
      const before = await central.view(wh, po.id);
      expect(before.canCreateTransfers).toBe(true);
      const settled = await central.createTransfers(
        wh,
        po.id,
        `ghq-rx51-run2-${run}`,
        actor,
      );
      expect(settled.results).toEqual([]);
      const cells = Object.fromEntries(
        settled.allocation.lines[0].cells.map((c) => [
          c.businessId,
          [c.allocated, c.short],
        ]),
      );
      expect(cells[st]).toEqual(['5.000', '1.000']);
      expect(cells[gj]).toEqual(['3.000', '1.000']);
      expect(settled.allocation.state).toBe('sent');
      await expect(
        central.createTransfers(wh, po.id, `ghq-rx51-run3-${run}`, actor),
      ).rejects.toMatchObject({
        response: { code: 'PO_ALLOCATION_NOTHING_TO_SEND' },
      });

      // ── HQ purchasing lists the central PO with each branch's figures ──
      const oversight = new HqOversightService(prisma);
      const hqP = await oversight.purchasing(franchiseId, ownerId, {});
      const cpo = hqP.centralPos.find((p) => p.purchaseOrderId === po.id)!;
      expect(cpo).toMatchObject({
        businessId: wh,
        orderNumber: po.orderNumber,
        ordered: '10.000',
        received: '8.000',
        allocated: '8.000',
        dispatched: '8.000',
        short: '2.000',
        state: 'sent',
      });
      const br = Object.fromEntries(cpo.branches.map((b) => [b.businessId, b]));
      expect(br[st]).toMatchObject({
        allocated: '5.000',
        dispatched: '5.000',
        received: '5.000',
      });
      expect(br[gj]).toMatchObject({
        allocated: '3.000',
        dispatched: '3.000',
        received: '0.000',
      });

      // Gujarat receives later (in its own scope); close it so the books stay balanced.
      await transfers.receive(
        gj,
        toGj.id,
        {
          idempotencyKey: `ghq-rx51-r2-${run}`,
          lines: [{ lineId: toGj.lines[0].id, qtyReceived: 3 }],
        },
        actor,
      );

      // Deleting the brand supplier leaves each outlet its own supplier, editable again.
      await brandSuppliers.remove(franchiseId, brandRow.id, ownerId);
      const after = await prisma.supplier.findUniqueOrThrow({
        where: { id: whSupplier.id },
      });
      expect(after.brandSupplierId).toBeNull();
      const free = await suppliers.update(
        wh,
        whSupplier.id,
        { name: `Loom Mills WH ${run}` },
        actor,
      );
      expect([free.name, free.brandManaged]).toEqual([
        `Loom Mills WH ${run}`,
        false,
      ]);
    });

    it('6. refuses an outlet without Enterprise coverage', async () => {
      await prisma.businessFeatureGrant.updateMany({
        where: { businessId: st },
        data: { endedAt: new Date(Date.now() - 400 * 86_400_000) },
      });
      await expect(
        transfers.create(
          wh,
          {
            fromBusinessId: wh,
            toBusinessId: st,
            lines: [{ inventoryItemId: whItem.M, qty: 1 }],
            idempotencyKey: `ghq-cov-${run}`,
          },
          manager(ownerId),
        ),
      ).rejects.toMatchObject({ response: { code: 'FEATURE_NOT_IN_PLAN' } });
    });
  },
);
