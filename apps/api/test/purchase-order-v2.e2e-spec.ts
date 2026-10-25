/* eslint-disable @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-member-access -- service results are read loosely here */
// RX-03 PO v2 against a REAL database (pos_test), through the real catalog
// read (CAT-9 variants as rows) and recipes:
//
// 1. A grid PO by catalog variant lands on each variant's own stock item,
//    with the HSN and the TAX-1 rate; a variant without a stock link is 422.
// 2. The server splits GST from the supplier's state: an out-of-state
//    supplier is IGST; switching to an in-state one re-splits to CGST + SGST.
//    The SQL CHECK (total = taxable + heads) holds every write.
// 3. Owner approval above the threshold: a manager's send waits, the owner
//    approves; receiving it posts stock as before (partial receiving kept).
// 4. The PDF renders, the email goes through MailService with
//    MAIL_DELIVERY=off (suppressed), audited with the address masked.
// 5. The new SQL CHECKs refuse what the service never writes.
//
// Opt-in, and it refuses any database but pos_test:
//
//   DATABASE_URL=<pos_test url> pnpm --filter api exec jest \
//     --config ./test/jest-e2e.json test/purchase-order-v2.e2e-spec.ts
import { randomBytes, randomUUID } from 'crypto';

process.env.FIELD_ENCRYPTION_KEY ??= randomBytes(32).toString('hex');
process.env.BLIND_INDEX_KEY ??= randomBytes(32).toString('hex');
process.env.MAIL_DELIVERY = 'off';

import { Logger } from '@nestjs/common';
import { USER_ROLES } from '@ocopus/domain';
import { PrismaService } from 'src/modules/prisma/prisma.service';
import { AuditLogService } from 'src/lib/common';
import { PdfService } from 'src/lib/common/services/pdf.service';
import { CatalogReader, CatalogRepository } from 'src/modules/catalog';
import { MenuVariantService } from 'src/modules/menu/menu-variant.service';
import { StockAvailabilityService } from 'src/modules/inventory';
import {
  PurchaseOrderService,
  PurchaseOrderShareService,
  SupplierService,
} from 'src/modules/purchase-order';
import { seedCatalogFromBlob } from './helpers/seed-catalog';
import { purgeBusinesses } from './helpers/golden-cleanup';

const url = process.env.DATABASE_URL ?? '';
const enabled = /\/pos_test(\?|$)/.test(url);
const d = enabled ? describe : describe.skip;

const MENU = {
  categories: [
    { id: 'c-men', name: 'Menswear', requiresKitchen: false, isActive: true },
  ],
  items: [
    {
      id: 'm-kurta',
      categoryId: 'c-men',
      name: 'Linen kurta',
      price: 2400,
      taxCode: '6205',
      customTaxRate: 5,
      isAvailable: true,
    },
  ],
  modifierGroups: [],
  groups: [],
};

d('RX-03 PO v2 on pos_test', () => {
  let prisma: PrismaService;
  let pos: PurchaseOrderService;
  let share: PurchaseOrderShareService;
  const sent: unknown[] = [];
  const run = randomUUID().slice(0, 8);
  const ownerId = randomUUID();
  const businessId = randomUUID();
  const MGR = { userId: ownerId, name: 'Meera', role: USER_ROLES.MANAGER };
  const OWNER = {
    userId: ownerId,
    name: 'Omkar',
    role: USER_ROLES.RESTAURANT_OWNER,
  };
  const stock: Record<string, string> = {};
  const variantIds: Record<string, string> = {};
  let supplierKa = '';
  let supplierMh = '';

  beforeAll(async () => {
    Logger.overrideLogger(['error']);
    prisma = new PrismaService();
    await prisma.$connect();
    await prisma.user.create({
      data: {
        id: ownerId,
        email: `rx03-${run}@example.test`,
        name: 'RX03 Owner',
      },
    });
    await prisma.business.create({
      data: {
        id: businessId,
        name: `RX03 Shop ${run}`,
        slug: `rx03-${run}`,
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
          inventory: { poApprovalThreshold: 20000 },
        },
      } as never,
    });
    await seedCatalogFromBlob(prisma, businessId, MENU);
    const variants = new MenuVariantService(
      new CatalogRepository(prisma),
      new CatalogReader(prisma),
      new AuditLogService(prisma),
      { emit: () => true } as never,
    );
    const item = await variants.setItemVariants(
      businessId,
      'm-kurta',
      {
        axes: [
          { key: 'size', label: 'Size' },
          { key: 'colour', label: 'Colour' },
        ],
        variants: ['M', 'L', 'XL'].map((size) => ({
          values: { size, colour: 'Navy' },
          sku: `LK-${size}-${run}`,
        })),
      } as never,
      ownerId,
    );
    for (const v of item.variants) {
      variantIds[v.values.size] = v.id;
      if (v.values.size === 'XL') continue; // XL: no stock link
      const id = randomUUID();
      stock[v.values.size] = id;
      await prisma.inventoryItem.create({
        data: {
          id,
          businessId,
          name: `Kurta Navy ${v.values.size}`,
          sku: `LK-${v.values.size}-${run}`,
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
      const r = await prisma.recipe.create({
        data: {
          businessId,
          ownerType: 'catalog_option',
          menuItemId: 'm-kurta',
          optionId: v.id,
          mode: 'replace',
        },
      });
      await prisma.recipeLine.create({
        data: {
          businessId,
          recipeId: r.id,
          inventoryItemId: id,
          qty: 1,
          unit: 'pc',
          qtyBase: 1,
        },
      });
    }
    const suppliers = new SupplierService(prisma);
    supplierKa = (
      await suppliers.create(
        businessId,
        {
          name: `Bengaluru Mills ${run}`,
          taxId: '29AAACR5055K1Z3',
          email: 'orders@mills.example',
        } as never,
        MGR,
      )
    ).id;
    supplierMh = (
      await suppliers.create(
        businessId,
        { name: `Pune Textiles ${run}`, stateCode: '27' } as never,
        MGR,
      )
    ).id;
    pos = new PurchaseOrderService(
      prisma,
      new StockAvailabilityService(prisma as never),
      { emit: () => true } as never,
      suppliers,
    );
    share = new PurchaseOrderShareService(prisma, pos, new PdfService(), {
      send: async (o: unknown) => {
        sent.push(o);
        return { success: true, message: 'suppressed' };
      },
    } as never);
  });

  afterAll(async () => {
    if (!prisma) return;
    await purgeBusinesses(prisma, [businessId]);
    await prisma.user.deleteMany({ where: { id: ownerId } });
    await prisma.$disconnect();
  });

  let poId = '';

  it('1. grid lines by variant -> each variant’s stock item; an unlinked variant is 422', async () => {
    await expect(
      pos.create(
        businessId,
        {
          supplierId: supplierKa,
          items: [
            {
              catalogItemId: 'm-kurta',
              variantId: variantIds.XL,
              quantity: 1,
              unitPrice: 900,
            },
          ],
        },
        MGR,
      ),
    ).rejects.toMatchObject({ response: { code: 'PO_VARIANT_NO_STOCK_LINK' } });

    const { purchaseOrder: po } = await pos.create(
      businessId,
      {
        supplierId: supplierKa,
        items: [
          {
            catalogItemId: 'm-kurta',
            variantId: variantIds.M,
            quantity: 10,
            unitPrice: 900,
          },
          {
            catalogItemId: 'm-kurta',
            variantId: variantIds.L,
            quantity: 5,
            unitPrice: 900,
          },
        ],
      },
      MGR,
    );
    poId = po.id;
    expect(po.lines.map((l: any) => l.inventoryItemId)).toEqual([
      stock.M,
      stock.L,
    ]);
    expect(po.lines[0]).toMatchObject({
      hsnCode: '6205',
      gstRate: '5.00',
      description: 'Linen kurta · M / Navy',
    });
  });

  it('2. out-of-state supplier = IGST; switching to an in-state one re-splits to CGST + SGST', async () => {
    const po = await pos.findById(businessId, poId);
    expect(po).toMatchObject({
      supplyType: 'inter',
      placeOfSupply: '27',
      supplierStateCode: '29',
      taxableAmount: '13500.00',
      igstAmount: '675.00',
      totalAmount: '14175.00',
    });
    const moved = await pos.update(
      businessId,
      poId,
      { supplierId: supplierMh },
      MGR,
    );
    expect(moved).toMatchObject({
      supplyType: 'intra',
      cgstAmount: '337.50',
      sgstAmount: '337.50',
      igstAmount: '0.00',
      totalAmount: '14175.00',
    });
    const [row] = await prisma.$queryRaw<{ total: string; heads: string }[]>`
      SELECT "total_amount"::text AS total,
             ("taxable_amount" + "cgst_amount" + "sgst_amount" + "igst_amount")::text AS heads
        FROM "purchase_orders" WHERE "id" = ${poId} AND "business_id" = ${businessId}`;
    expect(row.total).toBe(row.heads);
  });

  it('3. above the threshold a manager’s send waits; the owner approves; receiving still works in parts', async () => {
    const big = await pos.update(
      businessId,
      poId,
      {
        items: [
          {
            catalogItemId: 'm-kurta',
            variantId: variantIds.M,
            quantity: 20,
            unitPrice: 900,
          },
          {
            catalogItemId: 'm-kurta',
            variantId: variantIds.L,
            quantity: 5,
            unitPrice: 900,
          },
        ],
      },
      MGR,
    );
    expect(big.totalAmount).toBe('23625.00');
    const waiting = await pos.markSent(businessId, poId, MGR);
    expect(waiting.status).toBe('pending_approval');
    await expect(share.email(businessId, poId, {}, MGR)).rejects.toMatchObject({
      response: { code: 'PO_NOT_SHAREABLE' },
    });
    const approved = await pos.approve(businessId, poId, OWNER);
    expect(approved.status).toBe('sent');

    const line = approved.lines[0];
    const res = await pos.receiveItems(
      businessId,
      poId,
      { items: [{ purchaseOrderItemId: line.id, receivedQuantity: 8 }] },
      MGR,
    );
    expect(res.purchaseOrder.status).toBe('partially_received');
    const item = await prisma.inventoryItem.findFirstOrThrow({
      where: { id: stock.M, businessId },
      select: { stockBase: true, avgCostBase: true },
    });
    // Stock in at the taxable unit price (GST is input tax, not cost).
    expect(Number(item.stockBase)).toBe(8);
    expect(Number(item.avgCostBase)).toBe(900);
  });

  it('4. the PDF renders; the email goes through MailService (suppressed) and is audited masked', async () => {
    const { buffer, filename } = await share.pdfFor(businessId, poId);
    expect(filename).toMatch(/^PO-\d{4}\.pdf$/);
    expect(buffer.subarray(0, 5).toString()).toBe('%PDF-');
    const out = await share.email(
      businessId,
      poId,
      { to: 'buyer@mills.example' },
      MGR,
    );
    expect(out.sentTo).not.toContain('buyer@');
    expect(sent).toHaveLength(1);
    expect((sent[0] as any).attachments[0].contentType).toBe('application/pdf');
    const audit = await prisma.auditLog.findFirst({
      where: {
        businessId,
        resourceId: poId,
        details: { path: ['action'], equals: 'email_supplier' },
      },
    });
    expect(JSON.stringify(audit?.details)).not.toContain('mills.example');
  });

  it('5. the CHECKs refuse a total that isn’t taxable + heads, mixed heads, a bad HSN', async () => {
    await expect(
      prisma.$executeRaw`UPDATE "purchase_orders" SET "total_amount" = "total_amount" + 1 WHERE "id" = ${poId}`,
    ).rejects.toThrow(/purchase_orders_tax_heads_check/);
    await expect(
      prisma.$executeRaw`UPDATE "purchase_order_items" SET "igst_amount" = 1 WHERE "purchase_order_id" = ${poId}`,
    ).rejects.toThrow(/purchase_order_items_tax_heads_check/);
    await expect(
      prisma.$executeRaw`UPDATE "purchase_order_items" SET "hsn_code" = '12a' WHERE "purchase_order_id" = ${poId}`,
    ).rejects.toThrow(/purchase_order_items_hsn_code_check/);
  });
});
