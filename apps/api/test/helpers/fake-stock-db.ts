import { Prisma } from '@prisma/client';
import {
  isCatalogRead,
  scopedBusinessId,
  staleCatalogRow,
} from './fake-catalog-raw';

/**
 * An in-memory stand-in for the slice of Prisma the stock path uses
 * (inventory items, the ledger, recipes, orders, the menu (catalog reads), business
 * settings). It applies the ledger's atomic UPDATE by reading the constant
 * parameter row the SQL puts first (id, restaurant, qty, cost, floor,
 * keep_last), with Decimal arithmetic, so specs assert on the resulting stock
 * to the gram. Also modelled: stock counts and their lines, team members
 * (`businessUser.count`), users, and range filters (`gt/gte/lt/lte`, `not`).
 */

export interface FakeInventoryItem {
  id: string;
  businessId: string;
  name?: string;
  kind?: string;
  baseUnit?: string;
  displayUnit?: string;
  stockBase: string;
  parBase?: string;
  avgCostBase?: string;
  yieldPct?: string;
  trackStock?: boolean;
  gatesAvailability?: boolean;
  isActive?: boolean;
  category?: string;
  tolerancePct?: string | null;
  toleranceAbsBase?: string | null;
  restockOnReturn?: boolean;
  lastCountedAt?: Date | null;
  lastCostBase?: string | null;
  /** Custom units ("Case" = 24 pc). */
  units?: Array<{ name: string; factorBase: string }>;
  /** RX-12: the item's own codes (default sku = id, no barcode). */
  sku?: string;
  barcode?: string | null;
}

export interface FakeRecipe {
  id: string;
  businessId: string;
  ownerType: 'catalog_item' | 'catalog_option' | 'prep_item';
  menuItemId: string | null;
  optionId: string | null;
  mode: 'base' | 'scale' | 'add' | 'replace';
  scaleFactor?: string | null;
  version?: number;
  stopWhenOut?: boolean;
  /** Moves on every save (a test that edits a recipe sets a new one). */
  updatedAt?: Date;
  lines: Array<{
    inventoryItemId: string;
    qtyBase: string;
    yieldPctOverride?: string | null;
  }>;
}

const D = (v: unknown) => new Prisma.Decimal(v as string);

const RANGE_OPS = ['gt', 'gte', 'lt', 'lte'] as const;

/** Comparable value: Dates by time, Decimals/numbers/numeric strings by value. */
function cmp(a: unknown, b: unknown): number | null {
  if (a == null || b == null) return null;
  if (a instanceof Date || b instanceof Date) {
    const x = new Date(a as string).getTime();
    const y = new Date(b as string).getTime();
    return Number.isNaN(x) || Number.isNaN(y) ? null : x - y;
  }
  try {
    return D(a).cmp(D(b));
  } catch {
    return null;
  }
}

function same(a: unknown, b: unknown): boolean {
  if (b === null) return a == null;
  if (a instanceof Date && b instanceof Date)
    return a.getTime() === b.getTime();
  if (a instanceof Prisma.Decimal || b instanceof Prisma.Decimal) {
    return cmp(a, b) === 0;
  }
  return a === b;
}

export function matches(
  row: Record<string, any>,
  where: Record<string, any> = {},
): boolean {
  return Object.entries(where).every(([k, v]) => {
    if (v === undefined) return true;
    if (k === 'OR') return (v as any[]).some((w) => matches(row, w));
    if (k === 'AND') return (v as any[]).every((w) => matches(row, w));
    if (k === 'NOT') return !matches(row, v);
    if (
      v &&
      typeof v === 'object' &&
      !(v instanceof Date) &&
      !(v instanceof Prisma.Decimal)
    ) {
      if ('in' in v) return (v.in as unknown[]).some((x) => same(row[k], x));
      if ('notIn' in v)
        return !(v.notIn as unknown[]).some((x) => same(row[k], x));
      const ops = RANGE_OPS.filter((op) => op in v);
      if ('not' in v || ops.length) {
        if ('not' in v && same(row[k], v.not)) return false;
        return ops.every((op) => {
          const c = cmp(row[k], v[op]);
          if (c === null) return false;
          return op === 'gt'
            ? c > 0
            : op === 'gte'
              ? c >= 0
              : op === 'lt'
                ? c < 0
                : c <= 0;
        });
      }
      // Relation filters and string ops (contains, …) are not modelled.
      return true;
    }
    return same(row[k], v);
  });
}

export function createFakeStockDb(seed: {
  items?: FakeInventoryItem[];
  recipes?: FakeRecipe[];
  orders?: Array<Record<string, any>>;
  restaurants?: Array<{
    id: string;
    enabledFeatures: string[];
    settings?: unknown;
  }>;
  menus?: Array<{ businessId: string; categories: unknown }>;
  /** Ledger history; `performedAt` defaults to now. */
  ledger?: Array<Record<string, any>>;
  stockCounts?: Array<Record<string, any>>;
  stockCountLines?: Array<Record<string, any>>;
  /** Team members, for the D13 self-approval check. */
  businessUsers?: Array<{
    businessId: string;
    userId: string;
    role: string;
    status?: string;
  }>;
  users?: Array<{ id: string; name: string }>;
  /** RX-12: scans already on a count. */
  stockCountScans?: Array<Record<string, any>>;
}) {
  const items = new Map(
    (seed.items ?? []).map((i) => [
      i.id,
      {
        name: i.id,
        kind: 'raw',
        baseUnit: 'g',
        displayUnit: 'kg',
        parBase: '0',
        avgCostBase: '0',
        yieldPct: '100',
        trackStock: true,
        gatesAvailability: true,
        isActive: true,
        lastCostBase: null as string | null,
        category: 'other',
        tolerancePct: null as string | null,
        toleranceAbsBase: null as string | null,
        restockOnReturn: false,
        lastCountedAt: null as Date | null,
        units: [] as Array<{ name: string; factorBase: string }>,
        ...i,
      },
    ]),
  );
  const ledger: Array<Record<string, any>> = (seed.ledger ?? []).map(
    (r, n) => ({
      id: `st-seed-${n + 1}`,
      businessId: 'r-1',
      performedAt: new Date(),
      value: '0',
      orderId: null,
      orderLineId: null,
      ...r,
    }),
  );
  const orders = seed.orders ?? [];
  const restaurants = seed.restaurants ?? [];
  const recipes = seed.recipes ?? [];
  const states: Array<Record<string, any>> = [];
  const menus = seed.menus ?? [];
  const updateOrder: string[] = [];

  const itemRow = (id: string) => {
    const i = items.get(id)!;
    return {
      ...i,
      stockBase: D(i.stockBase),
      parBase: D(i.parBase),
      avgCostBase: D(i.avgCostBase),
      yieldPct: D(i.yieldPct),
      lastCostBase: i.lastCostBase ? D(i.lastCostBase) : null,
      tolerancePct: i.tolerancePct != null ? D(i.tolerancePct) : null,
      toleranceAbsBase:
        i.toleranceAbsBase != null ? D(i.toleranceAbsBase) : null,
      sku: (i as { sku?: string }).sku ?? i.id,
      barcode: (i as { barcode?: string | null }).barcode ?? null,
      barcodeFormat: null,
      trackExpiry: false,
      expiryDate: null,
      createdAt: new Date('2026-10-01T00:00:00Z'),
      updatedAt: new Date('2026-10-01T00:00:00Z'),
      units: i.units.map((u, n) => ({
        id: `${i.id}-u${n}`,
        inventoryItemId: i.id,
        name: u.name,
        factorBase: D(u.factorBase),
        isPurchaseDefault: false,
        isCountDefault: n === 0,
        createdAt: new Date(Date.UTC(2026, 9, 1, 0, 0, n)),
      })),
    };
  };

  const loadedRecipe = (r: FakeRecipe) => ({
    ...r,
    version: r.version ?? 1,
    stopWhenOut: r.stopWhenOut ?? true,
    needsReview: false,
    scaleFactor: r.scaleFactor ? D(r.scaleFactor) : null,
    updatedAt: r.updatedAt ?? new Date('2026-10-01T00:00:00Z'),
    lines: r.lines
      .filter((l) => items.has(l.inventoryItemId))
      .map((l, i) => ({
        id: `${r.id}-l${i}`,
        recipeId: r.id,
        businessId: r.businessId,
        inventoryItemId: l.inventoryItemId,
        qty: D(l.qtyBase),
        unit: 'g',
        qtyBase: D(l.qtyBase),
        yieldPctOverride: l.yieldPctOverride ? D(l.yieldPctOverride) : null,
        sortOrder: i,
        inventoryItem: itemRow(l.inventoryItemId),
      })),
  });

  const counts: Array<Record<string, any>> = (seed.stockCounts ?? []).map(
    (c) => ({ ...c }),
  );
  const LINE_DECIMALS = [
    'countedBase',
    'scannedBase',
    'expectedBase',
    'usageBase',
    'bandBase',
    'tolerancePct',
    'varianceBase',
    'unitCostBase',
    'varianceValue',
  ];
  const newLine = (d: Record<string, any>): Record<string, any> => ({
    id: `cl-${d.countId}-${d.inventoryItemId}`,
    countedBase: null,
    countedEntry: null,
    countedById: null,
    countedBy: null,
    countedAt: null,
    scannedBase: '0',
    expectedBase: null,
    usageBase: null,
    bandBase: null,
    tolerancePct: null,
    varianceBase: null,
    unitCostBase: null,
    varianceValue: null,
    withinTolerance: null,
    reasonCode: null,
    note: null,
    ...d,
  });
  const countLines: Array<Record<string, any>> = (
    seed.stockCountLines ?? []
  ).map(newLine);
  const scans: Array<Record<string, any>> = (seed.stockCountScans ?? []).map(
    (r, n) => ({
      id: `scan-seed-${n + 1}`,
      zone: '',
      code: null,
      variantId: null,
      createdAt: new Date(),
      ...r,
    }),
  );
  const outbox: Array<Record<string, any>> = [];
  const scanRow = (r: Record<string, any>) => ({ ...r, qtyBase: D(r.qtyBase) });
  const team = (seed.businessUsers ?? []).map((m) => ({
    status: 'active',
    ...m,
  }));
  const users = seed.users ?? [];
  const countRow = (c: Record<string, any>) => ({
    ...c,
    varianceValue: c.varianceValue != null ? D(c.varianceValue) : null,
  });
  const lineRow = (l: Record<string, any>, withItem: boolean) => {
    const out: Record<string, any> = {
      ...l,
      countedEntry: l.countedEntry
        ? JSON.parse(JSON.stringify(l.countedEntry))
        : null,
    };
    for (const k of LINE_DECIMALS) out[k] = l[k] != null ? D(l[k]) : null;
    if (withItem) out.inventoryItem = itemRow(l.inventoryItemId);
    return out;
  };

  const queryRaw = async (first: any, ...rest: any[]) => {
    // CAT-6: a catalog read statement (consumption's pricing menu, the
    // recipe screens) answers from `menus` as the reader answers stale rows:
    // the compat copy. The rows path: catalog-analytics-reads e2e.
    if (isCatalogRead(first)) {
      const businessId = scopedBusinessId(first);
      return staleCatalogRow(
        menus.find((m) => m.businessId === businessId) ?? null,
      );
    }
    const strings: readonly string[] = Array.isArray(first)
      ? first
      : first.strings;
    const values: unknown[] = Array.isArray(first) ? rest : first.values;
    const sql = strings.join('?');
    // RX-39: the brand-variant stock-link probe. The fake models no brand
    // catalogs, so nothing needs a lazy link.
    if (
      sql.includes('FROM catalog_variants v') &&
      sql.includes('c.franchise_id IS NOT NULL')
    ) {
      return [];
    }
    if (sql.includes('UPDATE "inventory_items"')) {
      const [id, rid, qty, cost, floor, keepLast] = values as [
        string,
        string,
        string,
        string | null,
        boolean,
        boolean | undefined,
      ];
      const it = items.get(id);
      if (!it || it.businessId !== rid) return [];
      updateOrder.push(id);
      const stock = D(it.stockBase);
      const next = stock.add(D(qty));
      if (floor && next.lt(0)) return [];
      if (cost !== null) {
        const held = Prisma.Decimal.max(stock, 0);
        it.avgCostBase = held
          .mul(D(it.avgCostBase))
          .add(D(qty).mul(D(cost)))
          .div(held.add(D(qty)))
          .toDecimalPlaces(6, Prisma.Decimal.ROUND_HALF_UP)
          .toFixed(6);
        // A return at its sale cost is not a purchase (keep_last).
        if (!keepLast) it.lastCostBase = cost;
      }
      it.stockBase = next.toFixed(3);
      return [
        {
          stock_base: next,
          prev_stock: stock,
          avg_cost_base: D(it.avgCostBase),
        },
      ];
    }
    if (sql.includes('FROM "stock_count_lines"')) {
      // RX-12: a scan's line lock (FOR UPDATE) by count and item.
      const [rid, cid, itemId] = values;
      const l = countLines.find(
        (x) =>
          x.businessId === rid &&
          x.countId === cid &&
          x.inventoryItemId === itemId,
      );
      return l ? [{ id: l.id }] : [];
    }
    if (sql.includes('FROM "stock_counts"')) {
      // The next count number, or the count row lock (FOR UPDATE).
      if (sql.includes('max("number")')) {
        const rid = values[0];
        const max = counts
          .filter((c) => c.businessId === rid)
          .reduce((m, c) => Math.max(m, Number(c.number) || 0), 0);
        return [{ next: max + 1 }];
      }
      const [cid, rid] = values;
      const c = counts.find((x) => x.id === cid && x.businessId === rid);
      return c ? [{ id: cid, status: c.status }] : [];
    }
    return [{ id: values[0] }];
  };

  const client: any = {
    $queryRaw: jest.fn(queryRaw),
    $queryRawUnsafe: jest.fn(async () => [{}]),
    $executeRaw: jest.fn(async () => 1),
    $transaction: jest.fn(async (arg: any) =>
      typeof arg === 'function' ? arg(client) : Promise.all(arg),
    ),
    business: {
      findUnique: jest.fn(
        async ({ where }: any) =>
          restaurants.find((r) => r.id === where.id) ?? null,
      ),
    },
    inventoryItem: {
      findFirst: jest.fn(async ({ where }: any) => {
        if (where.id === undefined) {
          // RX-12: by own barcode or SKU (`OR`), first created.
          const hit = [...items.values()]
            .map((x) => itemRow(x.id))
            .find((r) => matches(r, where));
          return hit ?? null;
        }
        const i = items.get(where.id);
        if (!i || i.businessId !== where.businessId) return null;
        if (where.isActive !== undefined && i.isActive !== where.isActive)
          return null;
        return itemRow(i.id);
      }),
      findMany: jest.fn(async ({ where }: any) =>
        [...items.values()]
          // A plain id, or `{ in: [...] }` (RX-10 reads several outlets).
          .filter((i) =>
            typeof where.businessId === 'string'
              ? i.businessId === where.businessId
              : matches(
                  { businessId: i.businessId },
                  { businessId: where.businessId },
                ),
          )
          .map((i) => itemRow(i.id))
          .filter((r) => matches(r, where)),
      ),
      // CQ-24: a transfer receive creating the receiver's stock item.
      createMany: jest.fn(async ({ data }: any) => {
        for (const d of data) {
          if (items.has(d.id)) throw new Error('duplicate id');
          items.set(d.id, {
            yieldPct: '100',
            lastCostBase: null,
            tolerancePct: null,
            toleranceAbsBase: null,
            lastCountedAt: null,
            units: [],
            ...d,
          });
        }
        return { count: data.length };
      }),
      updateMany: jest.fn(async ({ where, data }: any) => {
        const hit = [...items.values()].filter((i) =>
          matches(itemRow(i.id), where),
        );
        for (const i of hit) {
          if (data?.lastCountedAt !== undefined) {
            i.lastCountedAt = data.lastCountedAt;
          }
        }
        return { count: hit.length };
      }),
    },
    stockTransaction: {
      create: jest.fn(async ({ data }: any) => {
        const row = {
          id: `st-${ledger.length + 1}`,
          performedAt: new Date(),
          ...data,
        };
        ledger.push(row);
        return row;
      }),
      findMany: jest.fn(async ({ where }: any) =>
        ledger
          .filter((r) => matches(r, where))
          .map((r) => ({ ...r, qtyBase: D(r.qtyBase) })),
      ),
      findFirst: jest.fn(
        async ({ where }: any) => ledger.find((r) => matches(r, where)) ?? null,
      ),
      updateMany: jest.fn(async ({ where, data }: any) => {
        const hit = ledger.filter((r) => matches(r, where));
        for (const r of hit) Object.assign(r, data);
        return { count: hit.length };
      }),
    },
    order: {
      findFirst: jest.fn(async ({ where }: any) => {
        const o = orders.find(
          (x) => x.id === where.id && x.businessId === where.businessId,
        );
        return o ? JSON.parse(JSON.stringify(o)) : null;
      }),
      updateMany: jest.fn(async ({ where, data }: any) => {
        const o = orders.find(
          (x) => x.id === where.id && x.businessId === where.businessId,
        );
        if (o) Object.assign(o, JSON.parse(JSON.stringify(data)));
        return { count: o ? 1 : 0 };
      }),
    },
    recipe: {
      findMany: jest.fn(async ({ where }: any) =>
        recipes
          .filter((r) => matches(r as any, where))
          // `lines: { some }` (the restate's "recipes touching these items").
          .filter(
            (r) =>
              !where?.lines?.some ||
              r.lines.some((l) =>
                matches({ ...l, businessId: r.businessId }, where.lines.some),
              ),
          )
          .map(loadedRecipe),
      ),
    },
    recipeLine: {
      findMany: jest.fn(async ({ where }: any) =>
        recipes
          .filter((r) => r.businessId === where.businessId)
          .flatMap((r) =>
            r.lines
              .filter((l) =>
                where.inventoryItemId.in.includes(l.inventoryItemId),
              )
              .map(() => ({
                recipe: { menuItemId: r.menuItemId, optionId: r.optionId },
              })),
          ),
      ),
    },
    catalogStockState: {
      findMany: jest.fn(async ({ where }: any) =>
        states.filter((s) => matches(s, where)).map((s) => ({ ...s })),
      ),
      upsert: jest.fn(async ({ where, create, update }: any) => {
        const k = where.businessId_menuItemId_optionId;
        const found = states.find(
          (s) =>
            s.businessId === k.businessId &&
            s.menuItemId === k.menuItemId &&
            s.optionId === k.optionId,
        );
        if (found) Object.assign(found, update);
        else states.push({ ...create });
        return {};
      }),
      delete: jest.fn(async ({ where }: any) => {
        const k = where.businessId_menuItemId_optionId;
        const i = states.findIndex(
          (s) =>
            s.businessId === k.businessId &&
            s.menuItemId === k.menuItemId &&
            s.optionId === k.optionId,
        );
        if (i >= 0) states.splice(i, 1);
        return {};
      }),
    },
    auditLog: { create: jest.fn(async () => ({})) },
    stockCount: {
      findFirst: jest.fn(async ({ where }: any) => {
        const c = counts.find((x) => matches(x, where));
        return c ? countRow(c) : null;
      }),
      findMany: jest.fn(async ({ where }: any) =>
        counts.filter((x) => matches(x, where)).map(countRow),
      ),
      count: jest.fn(
        async ({ where }: any) =>
          counts.filter((x) => matches(x, where)).length,
      ),
      create: jest.fn(async ({ data }: any) => {
        if (
          counts.some(
            (c) =>
              c.businessId === data.businessId &&
              (c.idempotencyKey === data.idempotencyKey ||
                c.number === data.number),
          )
        ) {
          throw new Prisma.PrismaClientKnownRequestError('unique', {
            code: 'P2002',
            clientVersion: 'test',
          });
        }
        const row = {
          id: `cnt-${counts.length + 1}`,
          status: 'counting',
          blind: true,
          notes: null,
          scope: {},
          startedAt: new Date(),
          submittedById: null,
          submittedBy: null,
          submittedAt: null,
          postedById: null,
          postedBy: null,
          postedAt: null,
          postKey: null,
          cancelledById: null,
          cancelledAt: null,
          varianceValue: null,
          outsideCount: 0,
          ownerNotified: false,
          ...data,
        };
        counts.push(row);
        return countRow(row);
      }),
      updateMany: jest.fn(async ({ where, data }: any) => {
        const hit = counts.filter((x) => matches(x, where));
        for (const c of hit) Object.assign(c, data);
        return { count: hit.length };
      }),
    },
    stockCountLine: {
      findFirst: jest.fn(async ({ where, include }: any) => {
        const l = countLines.find((x) => matches(x, where));
        return l ? lineRow(l, !!include) : null;
      }),
      findMany: jest.fn(async ({ where, include }: any) =>
        countLines
          .filter((l) => matches(l, where))
          .map((l) => lineRow(l, !!include)),
      ),
      count: jest.fn(
        async ({ where }: any) =>
          countLines.filter((l) => matches(l, where)).length,
      ),
      createMany: jest.fn(async ({ data }: any) => {
        for (const d of data) countLines.push(newLine(d));
        return { count: data.length };
      }),
      updateMany: jest.fn(async ({ where, data }: any) => {
        const hit = countLines.filter((l) => matches(l, where));
        for (const l of hit) {
          for (const [k, v] of Object.entries(data)) {
            l[k] =
              v === Prisma.DbNull || v === Prisma.JsonNull
                ? null
                : v && typeof v === 'object' && !(v instanceof Date)
                  ? JSON.parse(JSON.stringify(v))
                  : v;
          }
        }
        return { count: hit.length };
      }),
    },
    stockCountScan: {
      findFirst: jest.fn(async ({ where }: any) => {
        const r = scans.find((x) => matches(x, where));
        return r ? scanRow(r) : null;
      }),
      create: jest.fn(async ({ data }: any) => {
        if (
          scans.some(
            (x) =>
              x.businessId === data.businessId &&
              x.countId === data.countId &&
              x.idempotencyKey === data.idempotencyKey,
          )
        ) {
          throw new Prisma.PrismaClientKnownRequestError('unique', {
            code: 'P2002',
            clientVersion: 'test',
          });
        }
        const row = {
          id: `scan-${scans.length + 1}`,
          createdAt: new Date(),
          ...data,
        };
        scans.push(row);
        return scanRow(row);
      }),
      aggregate: jest.fn(async ({ where }: any) => {
        const hit = scans.filter((x) => matches(x, where));
        return {
          _sum: {
            qtyBase: hit.length
              ? hit.reduce((t, x) => t.add(D(x.qtyBase)), D(0))
              : null,
          },
        };
      }),
      groupBy: jest.fn(async ({ where, by }: any) => {
        const keys: string[] = by;
        const groups = new Map<string, Record<string, any>>();
        for (const x of scans.filter((r) => matches(r, where))) {
          const k = keys.map((f) => String(x[f])).join('|');
          const g = groups.get(k) ?? {
            ...Object.fromEntries(keys.map((f) => [f, x[f]])),
            _sum: { qtyBase: D(0) },
            _count: { _all: 0 },
            _min: { createdAt: x.createdAt },
          };
          g._sum.qtyBase = g._sum.qtyBase.add(D(x.qtyBase));
          g._count._all++;
          if (x.createdAt < g._min.createdAt) g._min.createdAt = x.createdAt;
          groups.set(k, g);
        }
        return [...groups.values()].sort((a, b) =>
          keys
            .map((f) => String(a[f] ?? '').localeCompare(String(b[f] ?? '')))
            .reduce((acc, c) => acc || c, 0),
        );
      }),
    },
    accountingOutbox: {
      createMany: jest.fn(async ({ data }: any) => {
        for (const d of data) {
          if (
            !outbox.some(
              (o) =>
                o.businessId === d.businessId &&
                o.docType === d.docType &&
                o.docId === d.docId &&
                o.version === d.version,
            )
          ) {
            outbox.push({ ...d });
          }
        }
        return { count: data.length };
      }),
    },
    businessUser: {
      count: jest.fn(
        async ({ where }: any) => team.filter((m) => matches(m, where)).length,
      ),
    },
    user: {
      findUnique: jest.fn(
        async ({ where }: any) => users.find((u) => u.id === where.id) ?? null,
      ),
    },
  };

  return {
    client,
    ledger,
    states,
    updateOrder,
    stockOf: (id: string) => D(items.get(id)!.stockBase).toFixed(3),
    avgOf: (id: string) => D(items.get(id)!.avgCostBase).toFixed(6),
    setStock: (id: string, v: string) => {
      items.get(id)!.stockBase = v;
    },
    /** Change an ingredient's flags (track stock, active, gates availability). */
    setItem: (id: string, patch: Partial<FakeInventoryItem>) => {
      Object.assign(items.get(id)!, patch);
    },
    order: (id: string) => orders.find((o) => o.id === id)!,
    recipes,
    lastCostOf: (id: string) => items.get(id)!.lastCostBase,
    lastCountedOf: (id: string) => items.get(id)!.lastCountedAt,
    counts,
    countLines,
    team,
    scans,
    outbox,
  };
}
