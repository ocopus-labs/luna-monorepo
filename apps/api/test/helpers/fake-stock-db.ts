import { Prisma } from '@prisma/client';

/**
 * An in-memory stand-in for the slice of Prisma the stock path uses
 * (inventory items, the ledger, recipes, orders, the menu blob, business
 * settings). It applies the ledger's atomic UPDATE by reading the constant
 * parameter row the SQL puts first (id, restaurant, qty, cost, floor), with
 * Decimal arithmetic, so specs assert on the resulting stock to the gram.
 */

export interface FakeInventoryItem {
  id: string;
  restaurantId: string;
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
}

export interface FakeRecipe {
  id: string;
  restaurantId: string;
  ownerType: 'catalog_item' | 'catalog_option' | 'prep_item';
  menuItemId: string | null;
  optionId: string | null;
  mode: 'base' | 'scale' | 'add' | 'replace';
  scaleFactor?: string | null;
  version?: number;
  stopWhenOut?: boolean;
  lines: Array<{
    inventoryItemId: string;
    qtyBase: string;
    yieldPctOverride?: string | null;
  }>;
}

const D = (v: unknown) => new Prisma.Decimal(v as string);

function matches(
  row: Record<string, any>,
  where: Record<string, any> = {},
): boolean {
  return Object.entries(where).every(([k, v]) => {
    if (k === 'OR') return (v as any[]).some((w) => matches(row, w));
    if (k === 'AND') return (v as any[]).every((w) => matches(row, w));
    if (
      v &&
      typeof v === 'object' &&
      !(v instanceof Date) &&
      !(v instanceof Prisma.Decimal)
    ) {
      if ('in' in v) return (v.in as unknown[]).includes(row[k]);
      if ('notIn' in v) return !(v.notIn as unknown[]).includes(row[k]);
      return true;
    }
    return row[k] === v;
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
  menus?: Array<{ restaurantId: string; categories: unknown }>;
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
        ...i,
      },
    ]),
  );
  const ledger: Array<Record<string, any>> = [];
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
      tolerancePct: null,
      toleranceAbsBase: null,
      sku: i.id,
      category: 'other',
      barcode: null,
      barcodeFormat: null,
      restockOnReturn: false,
      trackExpiry: false,
      expiryDate: null,
      lastCountedAt: null,
      createdAt: new Date('2026-10-01T00:00:00Z'),
      updatedAt: new Date('2026-10-01T00:00:00Z'),
      units: [],
    };
  };

  const loadedRecipe = (r: FakeRecipe) => ({
    ...r,
    version: r.version ?? 1,
    stopWhenOut: r.stopWhenOut ?? true,
    needsReview: false,
    scaleFactor: r.scaleFactor ? D(r.scaleFactor) : null,
    updatedAt: new Date(),
    lines: r.lines
      .filter((l) => items.has(l.inventoryItemId))
      .map((l, i) => ({
        id: `${r.id}-l${i}`,
        recipeId: r.id,
        restaurantId: r.restaurantId,
        inventoryItemId: l.inventoryItemId,
        qty: D(l.qtyBase),
        unit: 'g',
        qtyBase: D(l.qtyBase),
        yieldPctOverride: l.yieldPctOverride ? D(l.yieldPctOverride) : null,
        sortOrder: i,
        inventoryItem: itemRow(l.inventoryItemId),
      })),
  });

  const queryRaw = async (first: any, ...rest: any[]) => {
    const strings: readonly string[] = Array.isArray(first)
      ? first
      : first.strings;
    const values: unknown[] = Array.isArray(first) ? rest : first.values;
    const sql = strings.join('?');
    if (sql.includes('UPDATE "inventory_items"')) {
      const [id, rid, qty, cost, floor] = values as [
        string,
        string,
        string,
        string | null,
        boolean,
      ];
      const it = items.get(id);
      if (!it || it.restaurantId !== rid) return [];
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
        it.lastCostBase = cost;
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
    return [{ id: values[0] }];
  };

  const client: any = {
    $queryRaw: jest.fn(queryRaw),
    $queryRawUnsafe: jest.fn(async () => [{}]),
    $executeRaw: jest.fn(async () => 1),
    $transaction: jest.fn(async (arg: any) =>
      typeof arg === 'function' ? arg(client) : Promise.all(arg),
    ),
    restaurant: {
      findUnique: jest.fn(
        async ({ where }: any) =>
          restaurants.find((r) => r.id === where.id) ?? null,
      ),
    },
    inventoryItem: {
      findFirst: jest.fn(async ({ where }: any) => {
        const i = items.get(where.id);
        if (!i || i.restaurantId !== where.restaurantId) return null;
        if (where.isActive !== undefined && i.isActive !== where.isActive)
          return null;
        return itemRow(i.id);
      }),
      findMany: jest.fn(async ({ where }: any) =>
        [...items.values()]
          .filter((i) => i.restaurantId === where.restaurantId)
          .filter((i) => !where.id?.in || where.id.in.includes(i.id))
          .filter(
            (i) =>
              where.isActive === undefined || i.isActive === where.isActive,
          )
          .map((i) => itemRow(i.id)),
      ),
      updateMany: jest.fn(async () => ({ count: 1 })),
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
    },
    order: {
      findFirst: jest.fn(async ({ where }: any) => {
        const o = orders.find(
          (x) => x.id === where.id && x.restaurantId === where.restaurantId,
        );
        return o ? JSON.parse(JSON.stringify(o)) : null;
      }),
      updateMany: jest.fn(async ({ where, data }: any) => {
        const o = orders.find(
          (x) => x.id === where.id && x.restaurantId === where.restaurantId,
        );
        if (o) Object.assign(o, JSON.parse(JSON.stringify(data)));
        return { count: o ? 1 : 0 };
      }),
    },
    menuItem: {
      findFirst: jest.fn(
        async ({ where }: any) =>
          menus.find((m) => m.restaurantId === where.restaurantId) ?? null,
      ),
    },
    recipe: {
      findMany: jest.fn(async ({ where }: any) =>
        recipes.filter((r) => matches(r as any, where)).map(loadedRecipe),
      ),
    },
    recipeLine: {
      findMany: jest.fn(async ({ where }: any) =>
        recipes
          .filter((r) => r.restaurantId === where.restaurantId)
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
        const k = where.restaurantId_menuItemId_optionId;
        const found = states.find(
          (s) =>
            s.restaurantId === k.restaurantId &&
            s.menuItemId === k.menuItemId &&
            s.optionId === k.optionId,
        );
        if (found) Object.assign(found, update);
        else states.push({ ...create });
        return {};
      }),
      delete: jest.fn(async ({ where }: any) => {
        const k = where.restaurantId_menuItemId_optionId;
        const i = states.findIndex(
          (s) =>
            s.restaurantId === k.restaurantId &&
            s.menuItemId === k.menuItemId &&
            s.optionId === k.optionId,
        );
        if (i >= 0) states.splice(i, 1);
        return {};
      }),
    },
    auditLog: { create: jest.fn(async () => ({})) },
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
    order: (id: string) => orders.find((o) => o.id === id)!,
    recipes,
  };
}
