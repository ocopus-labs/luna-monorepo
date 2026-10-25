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
// 6. Refusals: a company outlet on another GSTIN (409 TRANSFER_NEEDS_INVOICE,
//    until RX-11), a franchisee (409 TRANSFER_NEEDS_SALE), another brand
//    (404), an uncovered outlet (403 FEATURE_NOT_IN_PLAN).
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
import { CatalogReader, CatalogRepository } from 'src/modules/catalog';
import { MenuVariantService } from 'src/modules/menu/menu-variant.service';
import {
  StockAvailabilityService,
  TransferService,
} from 'src/modules/inventory';
import { assertSeriesPrefixFree } from 'src/modules/tax';
import { financialYearFor } from 'src/modules/tax';
import { Gstr1Service, TaxService } from 'src/modules/tax';
import { seedCatalogFromBlob } from './helpers/seed-catalog';
import { coverOutlets } from './helpers/franchise-coverage';
import { purgeBusinesses, rowsLeft } from './helpers/golden-cleanup';

const url = process.env.DATABASE_URL ?? '';
const enabled = /\/pos_test(\?|$)/.test(url);
const d = enabled ? describe : describe.skip;

const TZ = 'Asia/Kolkata';
const GSTIN = '27AAACR5055K1Z7';
const GSTIN_GJ = '24AAACR5055K1Z5';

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
    const all = [wh, st, gj, fz, xx];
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
      await business(wh, {
        name: 'DC',
        kind: 'warehouse',
        gstin: GSTIN,
        prefix: 'WH',
      });
      await business(st, { name: 'Andheri', gstin: GSTIN, prefix: 'AN' });
      await business(gj, { name: 'Surat', gstin: GSTIN_GJ, prefix: 'SU' });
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
      await coverOutlets(prisma, [wh, st, gj, fz, xx]);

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

    it.each([
      ['a company outlet on another GSTIN', () => gj, 'TRANSFER_NEEDS_INVOICE'],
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
