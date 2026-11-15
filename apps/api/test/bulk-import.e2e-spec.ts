/* eslint-disable @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-member-access -- real-DB test: raw rows */
// RX-16 acceptance (retail-erp-plan §6 lane C), against a REAL database
// (pos_test), through the real catalog, inventory, supplier, customer and
// books services:
//
// 1. Items (XLSX with title rows, Indian amounts, blank rows): the dry run
//    plans every row and writes nothing (row counts of every table it could
//    touch are unchanged); apply in batches of 500 with progress; a batch
//    out of step is a 409; the same file again is all skips (SKU/barcode).
//    Variants get their stock items (retail + inventory on).
// 2. Opening stock (CSV): the posted value equals the file total; one
//    `stock_movement` books unit per batch; the same file again is skips.
// 3. Suppliers with opening payables: created through SupplierService
//    (outbox `supplier_opening`); again = skips.
// 4. Customers with receivables: on the encrypted path (ciphertext + blind
//    index), the balances on the opening balances draft; again = skips
//    (blind index). No phone number in audit rows, import runs or logs.
// 5. Tenant isolation: another business can't continue this run.
// 6. Timings (20k rows: dry run and apply) when RX16_BENCH=1.
//
// Opt-in, and it refuses any database but pos_test:
//
//   DATABASE_URL=<pos_test url> pnpm --filter api exec jest \
//     --config ./test/jest-e2e.json test/bulk-import.e2e-spec.ts --forceExit
import { randomBytes, randomUUID } from 'crypto';

process.env.FIELD_ENCRYPTION_KEY ??= randomBytes(32).toString('hex');
process.env.BLIND_INDEX_KEY ??= randomBytes(32).toString('hex');

import { ConflictException, Logger, NotFoundException } from '@nestjs/common';
import ExcelJS from 'exceljs';
import { PrismaService } from 'src/modules/prisma/prisma.service';
import { CatalogReader, CatalogRepository } from 'src/modules/catalog';
import { StockAvailabilityService } from 'src/modules/inventory/stock-availability.service';
import { SupplierService } from 'src/modules/purchase-order/supplier.service';
import { CustomerService } from 'src/modules/customer/customer.service';
import { CustomerConsentService } from 'src/modules/customer/customer-consent.service';
import { LedgerOpeningService } from 'src/modules/ledger/ledger-opening.service';
import {
  BulkImportService,
  type ImportCaller,
} from 'src/modules/bulk-import/bulk-import.service';
import { ItemsImporter } from 'src/modules/bulk-import/items.importer';
import { StockImporter } from 'src/modules/bulk-import/stock.importer';
import { SuppliersImporter } from 'src/modules/bulk-import/suppliers.importer';
import { CustomersImporter } from 'src/modules/bulk-import/customers.importer';
import { ImportImagesService } from 'src/modules/bulk-import/import-images.service';
import { ImportTemplatesService } from 'src/modules/bulk-import/import-templates.service';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { goldenServices } from './helpers/golden-services';
import { purgeBusinesses, rowsLeft } from './helpers/golden-cleanup';
import { LedgerProjector } from 'src/modules/ledger/ledger-projector';
import { deleteTestAuditRows } from './helpers/audit-maintenance';

const url = process.env.DATABASE_URL ?? '';
const enabled = /\/pos_test(\?|$)/.test(url);
const d = enabled ? describe : describe.skip;
const bench = process.env.RX16_BENCH === '1';

const ITEM_HEAD = [
  'Design No',
  'Item Name',
  'Group',
  'Size',
  'Color',
  'Item Code',
  'Barcode',
  'Sale Rate',
  'MRP',
  'HSN Code',
  'GST %',
];
const ITEM_MAP = {
  styleCode: 0,
  name: 1,
  category: 2,
  size: 3,
  colour: 4,
  sku: 5,
  barcode: 6,
  price: 7,
  mrp: 8,
  hsn: 9,
  gstRate: 10,
};
const SIZES = ['S', 'M', 'L', 'XL', 'XXL', '3XL'];
const COLOURS = ['Indigo', 'Black'];

/** GS1 check digit for a 12-digit body. */
function ean13(body: string): string {
  const sum = [...body].reduce(
    (s, d, i) => s + Number(d) * (i % 2 === 0 ? 1 : 3),
    0,
  );
  return body + String((10 - (sum % 10)) % 10);
}

/** `styles` styles × 12 variants as Vasy-style rows. */
function itemRows(styles: number, tag: string): (string | number)[][] {
  const rows: (string | number)[][] = [];
  for (let s = 0; s < styles; s++) {
    for (const colour of COLOURS) {
      for (const size of SIZES) {
        const n = rows.length;
        rows.push([
          `${tag}-${s}`,
          `Style ${s}`,
          s % 2 ? 'Jackets' : 'Shirts',
          size,
          colour,
          `${tag}${s}-${colour.slice(0, 3).toUpperCase()}-${size}`,
          ean13(`89${String(n).padStart(10, '0')}`),
          n % 3 === 0 ? '1,299.50' : 1299.5,
          '₹ 1,499',
          '6205',
          // GST 2.0: apparel is configured at 5% (12% was retired).
          '5%',
        ]);
      }
    }
  }
  return rows;
}

async function xlsx(
  head: string[],
  rows: (string | number)[][],
): Promise<Buffer> {
  const wb = new ExcelJS.Workbook();
  const ws = wb.addWorksheet('Items');
  ws.addRow(['Trendz Fashions Pvt Ltd']);
  ws.mergeCells(1, 1, 1, head.length);
  ws.addRow(['Item list as on 31-10-2026']);
  ws.addRow([]);
  ws.addRow(head);
  rows.forEach((r, i) => {
    ws.addRow(r);
    if (i === 3) ws.addRow([]);
  });
  return Buffer.from(await wb.xlsx.writeBuffer());
}

const csv = (rows: (string | number)[][]) =>
  Buffer.from(
    '﻿' +
      rows
        .map((r) =>
          r
            .map((c) =>
              /[",\n]/.test(String(c))
                ? `"${String(c).replace(/"/g, '""')}"`
                : String(c),
            )
            .join(','),
        )
        .join('\r\n'),
  );

interface StockFile {
  file: Buffer;
  mapping: Record<string, number>;
  /** Σ qty × cost of the rows that post (the other branch's row left out). */
  fileTotal: string;
}

/** Opening stock for the item rows, Vasy-style (SKU or barcode, ₹ costs, one other branch's row). */
function stockFile(styles: number): StockFile {
  const rows: (string | number)[][] = [
    ['Item Code', 'Barcode', 'Closing Stock', 'Purchase Rate', 'Branch'],
  ];
  let total = 0;
  itemRows(styles, 'TZ').forEach((r, i) => {
    const qty = (i % 7) + 1;
    const cost = 650.25 + (i % 5);
    // Row 5 is another branch's: skipped, not counted.
    if (i !== 5) total += Math.round(qty * cost * 100) / 100;
    const shown =
      i % 3
        ? `₹ ${cost.toLocaleString('en-IN', { minimumFractionDigits: 2 })}`
        : cost;
    rows.push([
      i % 2 ? r[5] : '',
      i % 2 ? '' : r[6],
      qty,
      shown,
      i === 5 ? 'Andheri' : '',
    ]);
  });
  return {
    file: csv(rows),
    mapping: { sku: 0, barcode: 1, quantity: 2, unitCost: 3, outlet: 4 },
    fileTotal: total.toFixed(2),
  };
}

/** A Vasy party list of suppliers: one with a Cr payable, one with a Dr advance, one bad GSTIN. */
function supplierRequest() {
  const file = csv([
    [
      'Party Name',
      'Party Code',
      'Mobile No',
      'GSTIN',
      'City',
      'Credit Days',
      'Closing Balance',
    ],
    [
      'Shree Textiles',
      'SHREE',
      '9820012345',
      '27AAACS1234A1Z2',
      'Mumbai',
      '30',
      '1,25,000.00 Cr',
    ],
    ['Om Garments', '', '', '', 'Surat', '', '4,500 Dr'],
    ['Bad GSTIN Co', '', '', 'NOTAGSTIN', '', '', ''],
  ]);
  const mapping = {
    name: 0,
    code: 1,
    phone: 2,
    gstin: 3,
    city: 4,
    creditDays: 5,
    openingBalance: 6,
  };
  return {
    file: { buffer: file, originalname: 's.csv' },
    entity: 'suppliers' as const,
    mapping: JSON.stringify(mapping),
    asOf: '2026-11-01',
  };
}

const PHONES = ['9876543210', '98765 43211', '+91 98765 43212'];

/** A Vasy customer list: balances Dr, none, plain; a row without a phone; an advance (Cr). */
const CUSTOMER_ROWS = [
  ['Asha Patil', PHONES[0], 'asha@example.test', '4,500.00 Dr'],
  ['Ravi Kumar', PHONES[1], '', ''],
  ['Meera Shah', PHONES[2], '', '1,200'],
  ['No Phone', '', '', ''],
  ['Advance Payer', '9876543213', '', '300 Cr'],
];

function customerRequest(rows: string[][]) {
  return {
    file: {
      buffer: csv([
        ['Customer Name', 'Mobile', 'Email', 'Closing Balance'],
        ...rows,
      ]),
      originalname: 'c.csv',
    },
    entity: 'customers' as const,
    mapping: JSON.stringify({ name: 0, phone: 1, email: 2, openingBalance: 3 }),
    asOf: '2026-11-01',
  };
}

const PHOTO_PNG = Buffer.concat([
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
  Buffer.alloc(64, 7),
]);

interface PhotoServer {
  port: number;
  close: () => Promise<void>;
}

/** Stands in for a CDN: `/a.png` is a PNG, anything else an HTML page. */
async function photoServer(): Promise<PhotoServer> {
  const server = http.createServer((req, res) => {
    const png = req.url === '/a.png';
    res.writeHead(200, { 'Content-Type': png ? 'image/png' : 'text/html' });
    res.end(png ? PHOTO_PNG : '<html>');
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  return {
    port: (server.address() as AddressInfo).port,
    close: () => new Promise<void>((r) => server.close(() => r())),
  };
}

/** Three products: a good URL (plus a bad one), a private address, a page that isn't an image. */
function photoFile(port: number): Buffer {
  return csv([
    ['Item Name', 'Sale Rate', 'Item Code', 'Image URL'],
    ['Photo tee', '499', 'IMG-1', `http://cdn.test:${port}/a.png | not a url`],
    ['Blocked tee', '499', 'IMG-2', `http://intranet.test:${port}/a.png`],
    ['Html tee', '499', 'IMG-3', `http://cdn.test:${port}/page`],
  ]);
}

/** Row counts in the order the summary shows them. */
const tally = (
  create: number,
  update: number,
  skip: number,
  error: number,
) => ({
  create,
  update,
  skip,
  error,
});

d('RX-16 bulk import on pos_test', () => {
  // Real-DB batches of 500 rows: seconds each, not milliseconds.
  jest.setTimeout(120_000);
  let prisma: PrismaService;
  let svc: BulkImportService;
  const run = randomUUID().slice(0, 8);
  const ownerId = randomUUID();
  const businessId = randomUUID();
  const otherId = randomUUID();
  const perf: Record<string, number | string> = {};
  const logged: string[] = [];
  let caller: ImportCaller;
  let other: ImportCaller;
  let images: ImportImagesService;
  let templates: ImportTemplatesService;
  const uploads: number[] = [];

  const mkBusiness = (id: string, tag: string) =>
    prisma.business.create({
      data: {
        id,
        name: `RX16 ${tag} ${run}`,
        slug: `rx16-${tag}-${run}`,
        type: 'retail',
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
          'inventory',
          'customers',
          'accounting-ledgers',
        ],
        settings: { inventory: { deductFromSales: true } },
      },
    });

  const counts = async (id: string) => {
    const [
      catalogItems,
      inventory,
      stockTx,
      suppliers,
      customers,
      audit,
      runs,
      outbox,
      head,
    ] = await Promise.all([
      prisma.$queryRaw<
        { n: bigint }[]
      >`SELECT count(*) n FROM catalog_items ci JOIN catalogs c ON c.id = ci.catalog_id WHERE c.business_id = ${id}`,
      prisma.inventoryItem.count({ where: { businessId: id } }),
      prisma.stockTransaction.count({ where: { businessId: id } }),
      prisma.supplier.count({ where: { businessId: id } }),
      prisma.customer.count({ where: { businessId: id } }),
      prisma.auditLog.count({ where: { businessId: id } }),
      prisma.importRun.count({ where: { businessId: id } }),
      prisma.accountingOutbox.count({ where: { businessId: id } }),
      prisma.catalogHead.findUnique({
        where: { businessId: id },
        select: { revision: true },
      }),
    ]);
    return {
      catalogItems: Number(catalogItems[0].n),
      inventory,
      stockTx,
      suppliers,
      customers,
      audit,
      runs,
      outbox,
      revision: head?.revision ?? 0,
    };
  };

  /** Apply a whole file, batch by batch, as the web stepper does. */
  const applyAll = async (
    who: ImportCaller,
    file: Buffer,
    name: string,
    entity: 'items' | 'stock' | 'suppliers' | 'customers',
    mapping: Record<string, number>,
  ) => {
    let runId: string | undefined;
    let from = 0;
    let last;
    const progress: number[] = [];
    do {
      last = await svc.applyBatch(who, {
        file: { buffer: file, originalname: name },
        entity,
        mapping: JSON.stringify(mapping),
        runId,
        from,
      });
      runId = last.runId;
      from = last.nextRow;
      progress.push(last.nextRow);
    } while (last.status !== 'done');
    return { last, progress };
  };

  beforeAll(async () => {
    Logger.overrideLogger(['error']);
    for (const level of ['log', 'warn', 'error', 'debug', 'verbose'] as const) {
      jest
        .spyOn(Logger.prototype, level)
        .mockImplementation((...args: unknown[]) => {
          logged.push(args.map(String).join(' '));
        });
      jest
        .spyOn(console, level === 'verbose' ? 'log' : level)
        .mockImplementation((...args: unknown[]) => {
          logged.push(args.map(String).join(' '));
        });
    }
    prisma = new PrismaService();
    await prisma.$connect();
    const emitter = {
      emit: () => true,
      emitAsync: () => Promise.resolve([]),
    } as never;
    const availability = new StockAvailabilityService(prisma);
    // The media pipeline is stubbed (no Cloudinary here); the fetch is real.
    const media = {
      uploadImageTo: (file: { buffer: Buffer }) => {
        uploads.push(file.buffer.length);
        return Promise.resolve({
          url: `https://res.cloudinary.test/catalog-images/${uploads.length}.png`,
        });
      },
    };
    images = new ImportImagesService(
      prisma,
      media as never,
      goldenServices(prisma).menu,
    );
    svc = new BulkImportService(
      prisma,
      new ItemsImporter(
        prisma,
        new CatalogRepository(prisma),
        new CatalogReader(prisma),
        availability,
        emitter,
        images,
      ),
      new StockImporter(
        prisma,
        availability,
        emitter,
        new LedgerOpeningService(prisma),
      ),
      new SuppliersImporter(
        prisma,
        new SupplierService(prisma),
        new LedgerOpeningService(prisma),
      ),
      new CustomersImporter(
        new CustomerService(prisma, new CustomerConsentService(prisma)),
        new LedgerOpeningService(prisma),
      ),
      images,
      (templates = new ImportTemplatesService(prisma)),
    );
    await prisma.user.create({
      data: { id: ownerId, email: `rx16-${run}@example.test`, name: 'Owner' },
    });
    await mkBusiness(businessId, 'shop');
    await mkBusiness(otherId, 'other');
    const actor = { userId: ownerId, name: 'Owner', role: 'restaurant_owner' };
    caller = { businessId, actor, featureOn: () => true };
    other = { businessId: otherId, actor, featureOn: () => true };
  });

  afterAll(async () => {
    if (!prisma) return;
    process.stdout.write(`RX-16 perf: ${JSON.stringify(perf)}\n`);
    jest.restoreAllMocks();
    await deleteTestAuditRows(prisma, [businessId, otherId]);
    await purgeBusinesses(prisma, [businessId, otherId]);
    await prisma.user.deleteMany({ where: { id: ownerId } });
    expect(await rowsLeft(prisma, [businessId, otherId])).toEqual({});
    await prisma.$disconnect();
  });

  const STYLES = 110; // 1,320 rows: three batches.
  let itemsFile: Buffer;

  it('1. items: dry run writes nothing; apply in batches; the same file again is all skips', async () => {
    itemsFile = await xlsx(ITEM_HEAD, itemRows(STYLES, 'TZ'));
    const inspect = await svc.inspect(caller, {
      file: { buffer: itemsFile, originalname: 'items.xlsx' },
      entity: 'items',
      preset: 'vasy',
    });
    expect(inspect.headerLine).toBe(4);
    expect(inspect.totalRows).toBe(STYLES * 12);
    expect(inspect.mapping).toEqual(ITEM_MAP);
    expect(inspect.missing).toEqual([]);

    const before = await counts(businessId);
    const t0 = Date.now();
    const dry = await svc.dryRun(caller, {
      file: { buffer: itemsFile, originalname: 'items.xlsx' },
      entity: 'items',
      mapping: JSON.stringify(ITEM_MAP),
    });
    perf.itemsDryRun1320Ms = Date.now() - t0;
    expect(dry.counts).toEqual(tally(STYLES * 12, 0, 0, 0));
    expect(dry.totals.categoriesCreated).toBe(2);
    expect(await counts(businessId)).toEqual(before);

    const t1 = Date.now();
    const { last, progress } = await applyAll(
      caller,
      itemsFile,
      'items.xlsx',
      'items',
      ITEM_MAP,
    );
    perf.itemsApply1320Ms = Date.now() - t1;
    expect(progress).toEqual([500, 1000, 1320]);
    expect(last.runCounts).toEqual(tally(1320, 0, 0, 0));
    const after = await counts(businessId);
    expect(after.catalogItems).toBe(STYLES);
    // Retail + inventory on: every variant has its own stock item.
    expect(after.inventory).toBe(STYLES * 12);
    const menu = await new CatalogReader(prisma).menu(businessId);
    const style0 = menu.items.find((i) => i.styleCode === 'TZ-0')!;
    expect(style0).toMatchObject({
      price: 1299.5,
      mrp: 1499,
      taxCode: '6205',
      customTaxRate: 5,
    });
    expect(style0.variants).toHaveLength(12);
    expect(style0.variants![0].barcodeFormat).toBe('EAN13');

    const again = await applyAll(
      caller,
      itemsFile,
      'items.xlsx',
      'items',
      ITEM_MAP,
    );
    expect(again.last.runCounts).toEqual(tally(0, 0, 1320, 0));
    const afterAgain = await counts(businessId);
    expect(afterAgain.catalogItems).toBe(after.catalogItems);
    expect(afterAgain.inventory).toBe(after.inventory);
    expect(afterAgain.revision).toBe(after.revision);
  });

  it('1b. a batch out of step is a 409; a changed file is refused', async () => {
    const first = await svc.applyBatch(caller, {
      file: { buffer: itemsFile, originalname: 'items.xlsx' },
      entity: 'items',
      mapping: JSON.stringify(ITEM_MAP),
    });
    await expect(
      svc.applyBatch(caller, {
        file: { buffer: itemsFile, originalname: 'items.xlsx' },
        entity: 'items',
        mapping: JSON.stringify(ITEM_MAP),
        runId: first.runId,
        from: 0,
      }),
    ).rejects.toBeInstanceOf(ConflictException);
    const changed = await xlsx(ITEM_HEAD, itemRows(STYLES, 'TZ').slice(1));
    await expect(
      svc.applyBatch(caller, {
        file: { buffer: changed, originalname: 'items.xlsx' },
        entity: 'items',
        mapping: JSON.stringify(ITEM_MAP),
        runId: first.runId,
        from: 500,
      }),
    ).rejects.toMatchObject({ response: { code: 'IMPORT_FILE_CHANGED' } });
    // The same file is offered to continue.
    const inspect = await svc.inspect(caller, {
      file: { buffer: itemsFile, originalname: 'items.xlsx' },
      entity: 'items',
    });
    expect(inspect.resume).toMatchObject({ runId: first.runId, nextRow: 500 });
    // Another business can't continue it.
    await expect(
      svc.applyBatch(other, {
        file: { buffer: itemsFile, originalname: 'items.xlsx' },
        entity: 'items',
        mapping: JSON.stringify(ITEM_MAP),
        runId: first.runId,
        from: 500,
      }),
    ).rejects.toBeInstanceOf(NotFoundException);
  });

  let stock: StockFile;

  it('2. opening stock: dry run writes nothing; the value posted equals the file total', async () => {
    stock = stockFile(STYLES);
    const { file, mapping, fileTotal } = stock;
    const before = await counts(businessId);
    const dry = await svc.dryRun(caller, {
      file: { buffer: file, originalname: 'stock.csv' },
      entity: 'stock',
      mapping: JSON.stringify(mapping),
    });
    expect(await counts(businessId)).toEqual(before);
    expect(dry.counts).toEqual(tally(1319, 0, 1, 0));
    expect(dry.totals.stockValue).toBe(fileTotal);

    const { last } = await applyAll(
      caller,
      file,
      'stock.csv',
      'stock',
      mapping,
    );
    expect(last.runTotals.stockValue).toBe(fileTotal);
    const posted = await prisma.stockTransaction.aggregate({
      where: { businessId, sourceType: 'import' },
      _sum: { value: true },
      _count: true,
    });
    expect(posted._count).toBe(1319);
    expect(posted._sum.value!.toFixed(2)).toBe(fileTotal);
  });

  it('2b. opening stock: one books unit per batch, a rebuild changes nothing; again = skips', async () => {
    const { file, mapping, fileTotal } = stock;
    const units = await prisma.accountingOutbox.findMany({
      where: { businessId, docType: 'stock_movement' },
      select: { docId: true },
    });
    const batches = await prisma.stockTransaction.findMany({
      where: { businessId, sourceType: 'import' },
      distinct: ['sourceId'],
      select: { sourceId: true },
    });
    expect(batches).toHaveLength(3);
    expect(new Set(units.map((u) => u.docId))).toEqual(
      new Set(batches.map((b) => b.sourceId)),
    );

    // The books: one stock entry per batch, and a rebuild changes nothing
    // (an import row is never also projected on its own).
    const projector = new LedgerProjector(prisma);
    for (let i = 0; i < 5; i++) await projector.drain(500, { businessId });
    const rebuild = await projector.rebuildBusiness(businessId);
    expect({ posted: rebuild.posted, reversed: rebuild.reversed }).toEqual({
      posted: 0,
      reversed: 0,
    });
    const [books] = await prisma.$queryRaw<{ v: string | null }[]>`
      SELECT (SUM(l.debit) - SUM(l.credit))::text AS v
        FROM journal_lines l
        JOIN journal_entries e ON e.id = l.entry_id AND e.business_id = ${businessId}
        JOIN ledger_accounts a ON a.id = l.account_id
       WHERE l.business_id = ${businessId} AND e.source_type = 'stock_movement'
         AND a.code = 'inventory'`;
    if (books.v !== null) expect(Number(books.v).toFixed(2)).toBe(fileTotal);

    const again = await applyAll(caller, file, 'stock.csv', 'stock', mapping);
    expect(again.last.runCounts).toEqual(tally(0, 0, 1320, 0));
    expect(
      await prisma.stockTransaction.count({
        where: { businessId, sourceType: 'import' },
      }),
    ).toBe(1319);
  });

  it('3. suppliers with opening payables, through SupplierService; again = skips', async () => {
    const dry = await svc.dryRun(caller, supplierRequest());
    expect(dry.counts).toEqual(tally(2, 0, 0, 1));
    expect(dry.errors[0]).toMatchObject({
      line: 4,
      issues: [{ code: 'gstin_invalid', field: 'gstin' }],
    });
    expect(dry.totals.balance).toBe('120500.00');
    const out = await svc.applyBatch(caller, supplierRequest());
    expect(out.counts).toEqual(tally(2, 0, 0, 1));
    const shree = await prisma.supplier.findFirstOrThrow({
      where: { businessId, code: 'SHREE' },
    });
    expect(shree.openingBalance!.toFixed(2)).toBe('125000.00');
    const om = await prisma.supplier.findFirstOrThrow({
      where: { businessId, name: 'Om Garments' },
    });
    expect(om.openingBalance!.toFixed(2)).toBe('-4500.00');
    const opening = await prisma.accountingOutbox.count({
      where: { businessId, docType: 'supplier_opening' },
    });
    expect(opening).toBe(2);
    const again = await svc.applyBatch(caller, supplierRequest());
    expect(again.counts).toEqual(tally(0, 0, 2, 1));
  });

  /** The draft's debtor amounts, sorted. */
  const draftAmounts = async () => {
    const draft = await prisma.ledgerOpening.findUniqueOrThrow({
      where: { businessId },
    });
    expect(draft.status).toBe('draft');
    return (draft.debtors as Array<{ amount: string }>)
      .map((x) => x.amount)
      .sort();
  };

  it('4. customers: dry run writes nothing; encrypted path; balances on the opening draft', async () => {
    const before = await counts(businessId);
    const dry = await svc.dryRun(caller, customerRequest(CUSTOMER_ROWS));
    expect(await counts(businessId)).toEqual(before);
    expect(dry.counts).toEqual(tally(3, 0, 0, 2));
    expect(dry.totals.balance).toBe('5700.00');
    expect(dry.notices).toEqual([
      { code: 'balances_to_draft', goLiveDate: '2026-11-01' },
    ]);
    // Rows report a name, never a phone.
    expect(JSON.stringify(dry.rows)).not.toMatch(/98765/);

    const out = await svc.applyBatch(caller, customerRequest(CUSTOMER_ROWS));
    expect(out.counts).toEqual(tally(3, 0, 0, 2));
    const rows = await prisma.$queryRaw<
      { phone: string; phone_index: string | null; email: string | null }[]
    >`
      SELECT phone, phone_index, email FROM customers WHERE business_id = ${businessId} ORDER BY name`;
    expect(rows).toHaveLength(3);
    for (const r of rows) {
      expect(r.phone).not.toMatch(/9876543/);
      expect(r.phone_index).toBeTruthy();
    }
    expect(rows.some((r) => r.email && r.email.includes('asha'))).toBe(false);
    expect(await draftAmounts()).toEqual(['1200.00', '4500.00']);
  });

  it('4a. customers again: all skips (blind index); a 0 balance clears the draft; no PII leaks', async () => {
    const again = await svc.applyBatch(caller, customerRequest(CUSTOMER_ROWS));
    expect(again.counts).toEqual(tally(0, 0, 3, 2));
    expect(await prisma.customer.count({ where: { businessId } })).toBe(3);

    // A corrected file with a balance of 0 takes the customer off the draft.
    const c2 = await svc.applyBatch(
      caller,
      customerRequest([['Meera Shah', PHONES[2], '', '0']]),
    );
    expect(c2.counts).toEqual(tally(0, 1, 0, 0));
    expect(await draftAmounts()).toEqual(['4500.00']);

    // No phone (any form) in audit rows, import runs or anything logged.
    const audit = await prisma.auditLog.findMany({
      where: { businessId },
      select: { details: true },
    });
    const runs = await prisma.importRun.findMany({ where: { businessId } });
    const haystack = JSON.stringify([audit, runs, logged]);
    for (const p of [...PHONES, '9876543213']) {
      expect(haystack).not.toContain(p.replace(/\D/g, '').slice(-10));
    }
    expect(haystack).not.toContain('asha@example.test');
  });

  let photos: PhotoServer;
  const photoRequest = () => ({
    file: { buffer: photoFile(photos.port), originalname: 'img.csv' },
    entity: 'items' as const,
    mapping: JSON.stringify({ name: 0, price: 1, sku: 2, imageUrl: 3 }),
  });

  it('4b. image URLs: warnings for bad ones; fetched after commit; failures never fail a row', async () => {
    photos = await photoServer();
    images.fetchOptions = {
      resolve: (h) =>
        Promise.resolve(h === 'cdn.test' ? ['127.0.0.1'] : ['10.0.0.8']),
      allowAddress: (ip) => ip === '127.0.0.1',
      allowPort: () => true,
    };
    const dry = await svc.dryRun(caller, photoRequest());
    expect(dry.totals.images).toBe(3);
    expect(dry.rows.find((r) => r.line === 2)?.warnings).toEqual([
      { code: 'image_url_invalid', field: 'imageUrl', params: { count: 1 } },
    ]);
    expect(await prisma.importImageTask.count({ where: { businessId } })).toBe(
      0,
    );

    const out = await svc.applyBatch(caller, photoRequest());
    expect(out.counts.create).toBe(3);
    expect(out.totals.images).toBe(3);
    const tasks = await prisma.importImageTask.findMany({
      where: { businessId },
      orderBy: { line: 'asc' },
    });
    expect(tasks.map((t) => t.status)).toEqual([
      'pending',
      'pending',
      'pending',
    ]);
    // The worker: the first stores the photo; the others fail without retry.
    const results: string[] = [];
    for (const t of tasks)
      results.push(await images.process({ taskId: t.id, businessId }, 3, 3));
    expect(results).toEqual(['done', 'failed', 'failed']);
    const status = await svc.images({ businessId, runId: out.runId });
    expect(status).toMatchObject({ pending: 0, done: 1, failed: 2 });
    expect(status.failedRows.map((f) => f.code)).toEqual([
      'blocked_address',
      'wrong_type',
    ]);
    const menu = await new CatalogReader(prisma).menu(businessId);
    expect(menu.items.find((i) => i.sku === 'IMG-1')?.image).toBe(
      'https://res.cloudinary.test/catalog-images/1.png',
    );
    expect(uploads).toEqual([PHOTO_PNG.length]);
  });

  it('4c. image URLs again: a stored photo is never fetched or uploaded twice', async () => {
    try {
      const again = await svc.applyBatch(caller, photoRequest());
      // The failed ones are asked for again; the stored one isn't.
      expect(again.totals.images).toBe(2);
      expect(
        await prisma.importImageTask.count({ where: { businessId } }),
      ).toBe(3);
      const done = await prisma.importImageTask.findFirstOrThrow({
        where: { businessId, status: 'done' },
      });
      expect(await images.process({ taskId: done.id, businessId }, 1, 3)).toBe(
        'skip',
      );
      expect(uploads).toHaveLength(1);
    } finally {
      await photos.close();
    }
  });

  it('5. templates are per business', async () => {
    await templates.save({
      businessId,
      userId: ownerId,
      entity: 'items',
      name: 'Vasy items',
      mapping: { name: 'Item Name', sku: 'Item Code' },
    });
    expect(
      await templates.list({ businessId: businessId, entity: 'items' }),
    ).toEqual([
      expect.objectContaining({
        name: 'Vasy items',
        mapping: { name: 'itemname', sku: 'itemcode' },
      }),
    ]);
    expect(
      await templates.list({ businessId: otherId, entity: 'items' }),
    ).toEqual([]);
    const [t] = await templates.list({
      businessId: businessId,
      entity: 'items',
    });
    await expect(
      templates.remove({ businessId: otherId, id: t.id }),
    ).rejects.toBeInstanceOf(NotFoundException);
  });

  (bench ? it : it.skip)(
    '6. 20k rows: dry run and apply in batches (timings)',
    async () => {
      const styles = 1667; // 20,004 rows
      const file = await xlsx(ITEM_HEAD, itemRows(styles, 'BX'));
      perf.bench20kFileBytes = file.length;
      const t0 = Date.now();
      const dry = await svc.dryRun(other, {
        file: { buffer: file, originalname: 'big.xlsx' },
        entity: 'items',
        mapping: JSON.stringify(ITEM_MAP),
      });
      perf.bench20kDryRunMs = Date.now() - t0;
      expect(dry.counts.create).toBe(styles * 12);
      const t1 = Date.now();
      const { last, progress } = await applyAll(
        other,
        file,
        'big.xlsx',
        'items',
        ITEM_MAP,
      );
      perf.bench20kApplyMs = Date.now() - t1;
      perf.bench20kBatches = progress.length;
      expect(last.runCounts.create).toBe(styles * 12);
      const stockRows: (string | number)[][] = [
        ['Item Code', 'Closing Stock', 'Purchase Rate'],
      ];
      itemRows(styles, 'BX').forEach((r, i) =>
        stockRows.push([r[5], (i % 9) + 1, '725.50']),
      );
      const stockFile = csv(stockRows);
      const t2 = Date.now();
      const sdry = await svc.dryRun(other, {
        file: { buffer: stockFile, originalname: 'big.csv' },
        entity: 'stock',
        mapping: JSON.stringify({ sku: 0, quantity: 1, unitCost: 2 }),
      });
      perf.bench20kStockDryRunMs = Date.now() - t2;
      const t3 = Date.now();
      const s = await applyAll(other, stockFile, 'big.csv', 'stock', {
        sku: 0,
        quantity: 1,
        unitCost: 2,
      });
      perf.bench20kStockApplyMs = Date.now() - t3;
      expect(s.last.runTotals.stockValue).toBe(sdry.totals.stockValue);
    },
    30 * 60_000,
  );
});
