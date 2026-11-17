// RX-39: a brand variant sold at an outlet before it has a stock link there
// gets its stock item + recipe inside the order's transaction (the lazy
// link, `ensureBrandVariantStockInTx`), and the sale deducts through it in
// the same reconcile. Lines whose variant is linked, and lines without a
// variant, never call it (no extra statement on the usual path).
import { Prisma } from '@prisma/client';
import { inventorySettingsOf } from '@ocopus/domain';
import { OrderConsumptionService } from './order-consumption.service';
import { StockAvailabilityService } from './stock-availability.service';
import { ensureBrandVariantStockInTx } from './variant-stock-link';
import {
  createFakeStockDb,
  type FakeRecipe,
} from '../../../test/helpers/fake-stock-db';

jest.mock('./variant-stock-link', () => ({
  ensureBrandVariantStockInTx: jest.fn(),
}));
const ensure = ensureBrandVariantStockInTx as jest.Mock;

const FLAGS = {
  enabled: true,
  full: true,
  settings: inventorySettingsOf({ inventory: { deductFromSales: true } }),
  consumes: true,
};

const MENU = {
  categories: [{ id: 'c-1', name: 'Tops' }],
  items: [
    {
      id: 'polo',
      name: 'Polo',
      price: 999,
      categoryId: 'c-1',
      variantAxes: [{ key: 'size', label: 'Size' }],
      variants: [
        { id: 'v-m', values: { size: 'M' } },
        { id: 'v-l', values: { size: 'L' } },
      ],
    },
    { id: 'cap', name: 'Cap', price: 299, categoryId: 'c-1' },
  ],
  modifierGroups: [],
};

const link = (optionId: string, inventoryItemId: string): FakeRecipe => ({
  id: `r-${optionId}`,
  businessId: 'b-1',
  ownerType: 'catalog_option',
  menuItemId: 'polo',
  optionId,
  mode: 'replace',
  lines: [{ inventoryItemId, qtyBase: '1' }],
});

function setup(lines: Array<Record<string, unknown>>, recipes: FakeRecipe[]) {
  const db = createFakeStockDb({
    items: [
      { id: 'inv-m', businessId: 'b-1', baseUnit: 'pc', stockBase: '5' },
      { id: 'inv-l', businessId: 'b-1', baseUnit: 'pc', stockBase: '0' },
    ],
    recipes,
    orders: [
      {
        id: 'o-1',
        businessId: 'b-1',
        status: 'active',
        orderNumber: 'ORD-1',
        staffName: 'Asha',
        orderSource: 'pos',
        timestamps: {},
        items: lines,
      },
    ],
    restaurants: [{ id: 'b-1', enabledFeatures: ['inventory'] }],
    menus: [{ businessId: 'b-1', categories: MENU }],
  });
  const service = new OrderConsumptionService(
    new StockAvailabilityService(db.client),
  );
  const run = () =>
    service.reconcile(
      db.client,
      'b-1',
      'o-1',
      { userId: 'u-1', name: 'Asha' },
      [],
      FLAGS,
      MENU.items as never,
    );
  const ledger = () =>
    db.ledger.map((r: Record<string, unknown>) => ({
      item: r.inventoryItemId as string,
      line: r.orderLineId as string,
      qty: new Prisma.Decimal(r.qtyBase as string).toString(),
    }));
  return { db, run, ledger };
}

const sold = (id: string, variantId?: string) => ({
  id,
  menuItemId: variantId ? 'polo' : 'cap',
  name: 'x',
  quantity: 1,
  status: 'pending',
  ...(variantId && { variantId }),
});

beforeEach(() => ensure.mockReset());

describe('OrderConsumptionService.reconcile: brand variants (RX-39)', () => {
  it('links an unlinked variant in the order transaction, then deducts 1 pc through it', async () => {
    const s = setup([sold('l-1', 'v-l')], [link('v-m', 'inv-m')]);
    ensure.mockImplementation(async (tx: unknown, businessId: string) => {
      expect(tx).toBe(s.db.client);
      expect(businessId).toBe('b-1');
      (s.db.recipes as FakeRecipe[]).push(link('v-l', 'inv-l'));
      return { linked: 1, inventoryItemIds: ['inv-l'], menuItemIds: ['polo'] };
    });
    const r = await s.run();
    expect(ensure).toHaveBeenCalledWith(
      s.db.client,
      'b-1',
      [{ itemId: 'polo', variantId: 'v-l' }],
      'u-1',
    );
    expect(r.snapshotted).toBe(1);
    expect(s.ledger()).toEqual([{ item: 'inv-l', line: 'l-1', qty: '-1' }]);
  });

  it('never calls it for a linked variant or a line without a variant', async () => {
    const s = setup([sold('l-1', 'v-m'), sold('l-2')], [link('v-m', 'inv-m')]);
    await s.run();
    expect(ensure).not.toHaveBeenCalled();
    expect(s.ledger()).toEqual([{ item: 'inv-m', line: 'l-1', qty: '-1' }]);
  });

  it('nothing to link (an own variant without a link): no reload, no deduction', async () => {
    const s = setup([sold('l-1', 'v-l')], []);
    ensure.mockResolvedValue({
      linked: 0,
      inventoryItemIds: [],
      menuItemIds: [],
    });
    const r = await s.run();
    expect(ensure).toHaveBeenCalledTimes(1);
    expect(r.posted).toBe(0);
  });
});
