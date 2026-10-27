import { Prisma } from '@prisma/client';
import {
  createFakeStockDb,
  matches,
  type FakeInventoryItem,
} from './fake-stock-db';

/**
 * Purchasing on top of the in-memory stock db (fake-stock-db): suppliers,
 * purchase orders and their lines, receipts and receipt lines, auto-reorder
 * rules. The stock ledger (`postMovements`) still runs against the stock
 * fake, so specs assert on stock to the gram. Transactions are not rolled
 * back: a spec that expects "nothing written" asserts on the ledger and the
 * line, which the service only writes after validating them.
 */

const D = (v: unknown) => new Prisma.Decimal((v ?? 0) as string);

export interface FakeSupplier {
  id: string;
  businessId: string;
  name: string;
  status?: 'active' | 'inactive';
  /** RX-02 GST state code (RX-03 splits CGST + SGST vs IGST on it). */
  stateCode?: string | null;
  /** GSTIN; without a valid one the PO carries no GST heads (QA INV-2). */
  taxId?: string | null;
  email?: string | null;
}

export interface FakePoLine {
  id: string;
  inventoryItemId: string;
  quantity: string;
  unitPrice: string;
  unit: string;
  factorBase: string;
  receivedQuantity?: string;
  receivedBase?: string;
  closedAt?: Date | null;
}

export interface FakePo {
  id: string;
  businessId: string;
  status: string;
  number?: number;
  orderNumber?: string;
  supplierId?: string | null;
  source?: string;
  lines?: FakePoLine[];
}

export function createFakePoDb(seed: {
  items?: FakeInventoryItem[];
  restaurants?: Array<{
    id: string;
    enabledFeatures: string[];
    settings?: unknown;
    timezone?: string;
  }>;
  suppliers?: FakeSupplier[];
  pos?: FakePo[];
}) {
  const stock = createFakeStockDb({
    items: seed.items,
    restaurants: (seed.restaurants ?? []).map((r) => ({
      timezone: 'Asia/Kolkata',
      ...r,
    })),
  });
  const c = stock.client;
  const suppliers = (seed.suppliers ?? []).map((s) => ({
    status: 'active',
    ...s,
  }));
  const pos: Array<Record<string, any>> = [];
  const lines: Array<Record<string, any>> = [];
  const receipts: Array<Record<string, any>> = [];
  const receiptLines: Array<Record<string, any>> = [];
  const audits: Array<Record<string, any>> = [];
  let seq = 0;
  const nextId = (p: string) => `fake-${p}-${++seq}`;

  const addLine = (
    poId: string,
    businessId: string,
    l: Record<string, any>,
    i: number,
  ) => {
    const factor = D(l.factorBase ?? 1);
    lines.push({
      businessId,
      purchaseOrderId: poId,
      sortOrder: i,
      closedShort: false,
      closeReason: null,
      closeNote: null,
      closedAt: null,
      ...l,
      id: l.id ?? nextId('poi'),
      quantity: D(l.quantity),
      unitPrice: D(l.unitPrice),
      factorBase: factor,
      receivedQuantity: D(l.receivedQuantity ?? 0),
      qtyBase: D(l.qtyBase ?? D(l.quantity).mul(factor)),
      receivedBase: D(l.receivedBase ?? D(l.receivedQuantity ?? 0).mul(factor)),
      // RX-03 tax columns (the migration's backfill for older lines).
      taxableValue: D(
        l.taxableValue ??
          D(l.quantity)
            .mul(D(l.unitPrice))
            .toDecimalPlaces(2, Prisma.Decimal.ROUND_HALF_UP),
      ),
      gstRate: D(l.gstRate ?? 0),
      cgstAmount: D(l.cgstAmount ?? 0),
      sgstAmount: D(l.sgstAmount ?? 0),
      igstAmount: D(l.igstAmount ?? 0),
    });
  };

  for (const p of seed.pos ?? []) {
    const n =
      p.number ?? pos.filter((x) => x.businessId === p.businessId).length + 1;
    pos.push({
      supplierId: null,
      source: 'manual',
      orderNumber: `PO-${String(n).padStart(4, '0')}`,
      orderDate: new Date('2026-10-09T00:00:00.000Z'),
      expectedDate: null,
      totalAmount: D(0),
      notes: null,
      createdBy: 'u-1',
      idempotencyKey: null,
      requestHash: null,
      sentAt: null,
      sentBy: null,
      cancelledAt: null,
      cancelledBy: null,
      createdAt: new Date('2026-10-09T05:00:00.000Z'),
      updatedAt: new Date('2026-10-09T05:00:00.000Z'),
      ...p,
      number: n,
    });
    (p.lines ?? []).forEach((l, i) => addLine(p.id, p.businessId, l, i));
  }

  const itemOf = async (businessId: string, id: string) =>
    c.inventoryItem.findFirst({ where: { id, businessId } });

  const supplierOf = (businessId: string, id: string | null) =>
    id
      ? (suppliers.find((s) => s.id === id && s.businessId === businessId) ??
        null)
      : null;

  const shapePo = async (po: Record<string, any>, include: any) => {
    const out: Record<string, any> = { ...po };
    if (!include) return out;
    if (include.supplier) {
      const s = supplierOf(po.businessId, po.supplierId);
      out.supplier = s ? { id: s.id, name: s.name, status: s.status } : null;
    }
    if (include.items) {
      const own = lines
        .filter(
          (l) => l.purchaseOrderId === po.id && l.businessId === po.businessId,
        )
        .sort((a, b) => a.sortOrder - b.sortOrder);
      out.items = await Promise.all(
        own.map(async (l) => ({
          ...l,
          ...(include.items.include?.inventoryItem && {
            inventoryItem: await itemOf(po.businessId, l.inventoryItemId),
          }),
        })),
      );
    }
    if (include.receipts) {
      const own = receipts
        .filter(
          (r) => r.purchaseOrderId === po.id && r.businessId === po.businessId,
        )
        .slice()
        .reverse();
      out.receipts = await Promise.all(own.map((r) => shapeReceipt(r)));
    }
    return out;
  };

  /** A receipt as RECEIPT_INCLUDE reads it (RX-04). */
  const shapeReceipt = async (r: Record<string, any>) => {
    const s = supplierOf(r.businessId, r.supplierId ?? null);
    const po = r.purchaseOrderId
      ? pos.find((p) => p.id === r.purchaseOrderId)
      : null;
    return {
      kind: 'po',
      number: 1,
      supplierId: null,
      supplierInvoiceNo: null,
      supplierInvoiceDate: null,
      freightAmount: D(0),
      otherCharges: D(0),
      landedBasis: 'value',
      goodsValue: D(0),
      landedValue: D(0),
      damagedValue: D(0),
      costOverrideBy: null,
      costOverrideNote: null,
      ...r,
      supplier: s ? { id: s.id, name: s.name } : null,
      purchaseOrder: po ? { orderNumber: po.orderNumber } : null,
      lines: await Promise.all(
        receiptLines
          .filter((l) => l.receiptId === r.id)
          .map(async (l) => {
            const line = l.purchaseOrderItemId
              ? lines.find((x) => x.id === l.purchaseOrderItemId)
              : null;
            const item = await itemOf(r.businessId, l.inventoryItemId);
            return {
              landedCost: D(0),
              damagedQty: D(0),
              damagedValue: D(0),
              varianceValue: D(0),
              catalogItemId: null,
              variantId: null,
              description: null,
              unit: null,
              ...l,
              inventoryItem: {
                name: item?.name ?? l.inventoryItemId,
                displayUnit: item?.displayUnit ?? 'pc',
              },
              purchaseOrderItem: line
                ? {
                    unit: line.unit,
                    catalogItemId: line.catalogItemId ?? null,
                    variantId: line.variantId ?? null,
                    description: line.description ?? null,
                  }
                : null,
            };
          }),
      ),
    };
  };

  const poWhere = (where: Record<string, any>) => {
    const { items: _i, supplier: _s, ...rest } = where ?? {};
    return rest;
  };

  /** Prisma `{ increment }` and plain values. */
  const apply = (row: Record<string, any>, data: Record<string, any>) => {
    for (const [k, v] of Object.entries(data)) {
      if (v && typeof v === 'object' && 'increment' in v) {
        row[k] = D(row[k]).add(D(v.increment));
      } else row[k] = v;
    }
  };

  c.purchaseOrder = {
    findFirst: jest.fn(async ({ where, include }: any) => {
      const po = pos.find((p) => matches(p, poWhere(where)));
      return po ? shapePo(po, include) : null;
    }),
    findMany: jest.fn(async ({ where, include }: any) =>
      Promise.all(
        pos
          .filter((p) => matches(p, poWhere(where)))
          .map((p) => shapePo(p, include)),
      ),
    ),
    count: jest.fn(
      async ({ where }: any) =>
        pos.filter((p) => matches(p, poWhere(where))).length,
    ),
    create: jest.fn(async ({ data }: any) => {
      const { items, ...rest } = data;
      const row = {
        id: nextId('po'),
        sentAt: null,
        sentBy: null,
        cancelledAt: null,
        cancelledBy: null,
        expectedDate: null,
        createdAt: new Date(),
        updatedAt: new Date(),
        ...rest,
        totalAmount: D(rest.totalAmount),
      };
      if (
        row.idempotencyKey &&
        pos.some(
          (p) =>
            p.businessId === row.businessId &&
            p.idempotencyKey === row.idempotencyKey,
        )
      ) {
        throw Object.assign(new Error('unique'), { code: 'P2002' });
      }
      pos.push(row);
      (items?.create ?? []).forEach((l: any, i: number) =>
        addLine(row.id, row.businessId, l, i),
      );
      return { id: row.id };
    }),
    updateMany: jest.fn(async ({ where, data }: any) => {
      const hit = pos.filter((p) => matches(p, poWhere(where)));
      for (const p of hit) apply(p, data);
      return { count: hit.length };
    }),
  };

  const lineWhere = (where: Record<string, any>) => {
    const { purchaseOrder, ...rest } = where ?? {};
    return (l: Record<string, any>) => {
      if (!matches(l, rest)) return false;
      if (!purchaseOrder) return true;
      const po = pos.find((p) => p.id === l.purchaseOrderId);
      return !!po && matches(po, poWhere(purchaseOrder));
    };
  };

  c.purchaseOrderItem = {
    findMany: jest.fn(async ({ where }: any) =>
      lines.filter(lineWhere(where)).map((l) => ({ ...l })),
    ),
    updateMany: jest.fn(async ({ where, data }: any) => {
      const hit = lines.filter(lineWhere(where));
      for (const l of hit) apply(l, data);
      return { count: hit.length };
    }),
    deleteMany: jest.fn(async ({ where }: any) => {
      const keep = lines.filter((l) => !lineWhere(where)(l));
      const n = lines.length - keep.length;
      lines.splice(0, lines.length, ...keep);
      return { count: n };
    }),
    createMany: jest.fn(async ({ data }: any) => {
      data.forEach((l: any, i: number) =>
        addLine(l.purchaseOrderId, l.businessId, l, i),
      );
      return { count: data.length };
    }),
  };

  const receiptWhere = (where: Record<string, any>) => {
    const { OR: _or, supplier: _s, purchaseOrder: _p, ...rest } = where ?? {};
    return rest;
  };
  c.purchaseReceipt = {
    findFirst: jest.fn(async ({ where, include }: any) => {
      const r = receipts.find((x) => matches(x, receiptWhere(where)));
      if (!r) return null;
      return include ? shapeReceipt(r) : r;
    }),
    findMany: jest.fn(async ({ where }: any) =>
      Promise.all(
        receipts
          .filter((x) => matches(x, receiptWhere(where)))
          .slice()
          .reverse()
          .map((r) => shapeReceipt(r)),
      ),
    ),
    count: jest.fn(
      async ({ where }: any) =>
        receipts.filter((x) => matches(x, receiptWhere(where))).length,
    ),
    create: jest.fn(async ({ data }: any) => {
      if (
        data.idempotencyKey &&
        receipts.some(
          (r) =>
            r.businessId === data.businessId &&
            r.idempotencyKey === data.idempotencyKey,
        )
      ) {
        throw Object.assign(new Error('unique'), { code: 'P2002' });
      }
      const row = { id: nextId('rcpt'), receivedAt: new Date(), ...data };
      receipts.push(row);
      return { id: row.id };
    }),
  };

  c.purchaseReceiptLine = {
    create: jest.fn(async ({ data }: any) => {
      const row = { id: nextId('rl'), createdAt: new Date(), ...data };
      receiptLines.push(row);
      return row;
    }),
  };

  c.supplier = {
    findFirst: jest.fn(
      async ({ where }: any) =>
        suppliers.find((s) => matches(s, where)) ?? null,
    ),
  };

  c.autoReorderRule = {
    findMany: jest.fn(async () => []),
    count: jest.fn(async () => 0),
  };

  c.auditLog = {
    create: jest.fn(async ({ data }: any) => {
      audits.push(data);
      return data;
    }),
  };

  const baseQuery = c.$queryRaw.getMockImplementation()!;
  c.$queryRaw = jest.fn(async (first: any, ...rest: any[]) => {
    const strings: readonly string[] = Array.isArray(first)
      ? first
      : first.strings;
    const values: unknown[] = Array.isArray(first) ? rest : first.values;
    const sql = strings.join('?');
    if (sql.includes('"purchase_receipt_lines"')) {
      const rid = values[0];
      const ids = values.slice(1);
      return ids.map((poId) => {
        const mine = receipts.filter(
          (r) => r.purchaseOrderId === poId && r.businessId === rid,
        );
        const value = receiptLines
          .filter((l) => mine.some((r) => r.id === l.receiptId))
          .reduce((s, l) => s.add(D(l.value)), D(0));
        return { po_id: poId, value };
      });
    }
    if (
      sql.includes('FROM "purchase_receipts"') &&
      sql.includes('max("number")')
    ) {
      const rid = values[0];
      const max = receipts
        .filter((r) => r.businessId === rid)
        .reduce((m, r) => Math.max(m, Number(r.number) || 0), 0);
      return [{ next: max + 1 }];
    }
    if (sql.includes('FROM "purchase_orders"')) {
      if (sql.includes('max("number")')) {
        const rid = values[0];
        const max = pos
          .filter((p) => p.businessId === rid)
          .reduce((m, p) => Math.max(m, Number(p.number) || 0), 0);
        return [{ next: max + 1 }];
      }
      const [id, rid] = values;
      return pos.some((p) => p.id === id && p.businessId === rid)
        ? [{ id }]
        : [];
    }
    return baseQuery(first, ...rest);
  });

  return {
    ...stock,
    client: c,
    pos,
    lines,
    receipts,
    receiptLines,
    suppliers,
    audits,
    po: (id: string) => pos.find((p) => p.id === id)!,
    line: (id: string) => lines.find((l) => l.id === id)!,
  };
}
