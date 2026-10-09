import { member, owner, setFeature, type Owner } from './catalog-fixtures';
import { grantFeatures } from './support';

/**
 * Inventory test setup through the real API (inventory-brief §11.3): a cafe
 * with the `inventory` feature on, a small stock room (weight, volume and
 * count items, one prep, one supply, one untracked), and a menu whose dishes
 * have recipes: a sized pizza with an add-on, a paneer dish, a bottled drink
 * sold as a stock item, and one dish with no recipe. Setup only; the UI under
 * test is driven by the specs.
 */

export interface StockSeed {
  paneer: string;
  flour: string;
  mozzarella: string;
  onion: string;
  milk: string;
  coke: string;
  gravy: string;
  napkins: string;
  salt: string;
}

export interface CoupledMenu {
  mains: string;
  drinks: string;
  tikka: string;
  pizza: string;
  pizzaLarge: string;
  pizzaCheese: string;
  cokeItem: string;
  salad: string;
  water: string;
  sauces: string;
  mint: string;
}

export interface InventoryFixture {
  host: Owner;
  stock: StockSeed;
  menu: CoupledMenu;
}

type Item = { id: string };

export async function inventoryOwner(tag: string, name = 'QA Stock Cafe'): Promise<Owner> {
  const host = await owner(tag, name);
  await setFeature(host, 'inventory', true).catch(() =>
    grantFeatures(host.business.id, ['inventory']),
  );
  await grantFeatures(host.business.id, [
    'inventory',
    'menu',
    'pos',
    'orders',
    'qr-ordering',
    'team',
    'tables',
  ]);
  return host;
}

export async function seedStock(host: Owner): Promise<StockSeed> {
  const base = `/api/v1/business/${host.business.id}/inventory`;
  const add = async (body: Record<string, unknown>) =>
    (await host.call<{ item: Item }>('POST', base, body)).item.id;
  return {
    paneer: await add({
      name: 'Paneer',
      category: 'dairy',
      displayUnit: 'kg',
      unitCost: 380,
      parLevel: 1,
      openingStock: { qty: 4.78, unit: 'kg' },
      units: [{ name: 'Block', qty: 1, unit: 'kg' }],
    }),
    flour: await add({
      name: 'Flour (maida)',
      category: 'raw_materials',
      displayUnit: 'kg',
      unitCost: 42,
      parLevel: 5,
      openingStock: { qty: 2, unit: 'Bag' },
      units: [{ name: 'Bag', qty: 25, unit: 'kg', isPurchaseDefault: true }],
    }),
    mozzarella: await add({
      name: 'Mozzarella',
      category: 'dairy',
      displayUnit: 'kg',
      unitCost: 520,
      parLevel: 2,
      openingStock: { qty: 1.2, unit: 'kg' },
    }),
    onion: await add({
      name: 'Onion',
      category: 'vegetables',
      displayUnit: 'kg',
      unitCost: 40,
      parLevel: 3,
      yieldPct: 90,
      openingStock: { qty: 6, unit: 'kg' },
    }),
    milk: await add({
      name: 'Milk',
      category: 'dairy',
      displayUnit: 'l',
      unitCost: 64,
      parLevel: 4,
      openingStock: { qty: 2.5, unit: 'l' },
    }),
    coke: await add({
      name: 'Coke 300 ml can',
      category: 'beverages',
      kind: 'retail',
      displayUnit: 'piece',
      unitCost: 28,
      parLevel: 12,
      openingStock: { qty: 2, unit: 'Case' },
      units: [{ name: 'Case', qty: 24, unit: 'piece' }],
    }),
    gravy: await add({
      name: 'Makhani gravy',
      category: 'other',
      kind: 'prep',
      displayUnit: 'l',
      unitCost: 128,
      parLevel: 2,
      openingStock: { qty: 0, unit: 'l' },
    }),
    napkins: await add({
      name: 'Paper napkins',
      category: 'packaging',
      kind: 'supply',
      displayUnit: 'pack',
      unitCost: 45,
      parLevel: 5,
      openingStock: { qty: 3, unit: 'pack' },
    }),
    salt: await add({
      name: 'Salt',
      category: 'spices',
      displayUnit: 'kg',
      unitCost: 20,
      trackStock: false,
    }),
  };
}

export async function seedCoupledMenu(host: Owner, stock: StockSeed): Promise<CoupledMenu> {
  const base = `/api/v1/business/${host.business.id}/menu`;
  const post = <T>(path: string, body: unknown) => host.call<T>('POST', `${base}${path}`, body);
  const mains = (
    await post<{ category: Item }>('/categories', { name: 'Mains', requiresKitchen: true })
  ).category.id;
  const drinks = (
    await post<{ category: Item }>('/categories', { name: 'Drinks', requiresKitchen: false })
  ).category.id;
  const sauces = (
    await post<{ modifierGroup: { id: string; options: { id: string; name: string }[] } }>(
      '/modifier-groups',
      {
        name: 'Dips',
        required: false,
        multiSelect: true,
        options: [
          { name: 'Mint', price: 0, sortOrder: 0 },
          { name: 'Garlic', price: 15, sortOrder: 1 },
        ],
      },
    )
  ).modifierGroup;
  const item = async (body: Record<string, unknown>) =>
    (
      await post<{
        item: Item & {
          modifiers?: {
            sizes?: { id: string; name: string }[];
            addOns?: { id: string; name: string }[];
          };
        };
      }>('/items', body)
    ).item;

  const tikka = await item({
    name: 'Paneer Tikka',
    price: 299,
    categoryId: mains,
    isVegetarian: true,
  });
  const pizza = await item({
    name: 'Margherita',
    price: 399,
    categoryId: mains,
    isVegetarian: true,
    modifiers: {
      sizes: [
        { name: 'Regular', price: 0, sortOrder: 0, isDefault: true },
        { name: 'Large', price: 120, sortOrder: 1 },
      ],
      addOns: [{ name: 'Extra cheese', price: 60, sortOrder: 0 }],
    },
  });
  await host.call('PUT', `${base}/items/${pizza.id}/modifier-groups`, {
    modifierGroupIds: [sauces.id],
  });
  const cokeItem = await item({
    name: 'Coke (can)',
    price: 60,
    categoryId: drinks,
    isVegetarian: true,
  });
  const salad = await item({
    name: 'Kachumber salad',
    price: 149,
    categoryId: mains,
    isVegetarian: true,
  });
  const water = await item({ name: 'Mineral water', price: 20, categoryId: drinks });

  const large = pizza.modifiers?.sizes?.find((s) => s.name === 'Large')!.id ?? '';
  const cheese = pizza.modifiers?.addOns?.find((s) => s.name === 'Extra cheese')!.id ?? '';
  const recipe = (id: string, body: unknown) =>
    host.call('PUT', `${base}/items/${id}/recipe`, body);
  await recipe(tikka.id, {
    base: {
      lines: [
        { inventoryItemId: stock.paneer, qty: 120, unit: 'g' },
        { inventoryItemId: stock.salt, qty: 2, unit: 'g' },
      ],
    },
  });
  await recipe(pizza.id, {
    base: {
      lines: [
        { inventoryItemId: stock.flour, qty: 250, unit: 'g' },
        { inventoryItemId: stock.mozzarella, qty: 80, unit: 'g' },
      ],
    },
    options: [
      { optionId: large, mode: 'scale', scaleFactor: 1.5 },
      {
        optionId: cheese,
        mode: 'add',
        lines: [{ inventoryItemId: stock.mozzarella, qty: 20, unit: 'g' }],
      },
    ],
  });
  await recipe(cokeItem.id, {
    base: { lines: [{ inventoryItemId: stock.coke, qty: 1, unit: 'piece' }] },
  });
  await recipe(salad.id, {
    base: {
      lines: [
        { inventoryItemId: stock.onion, qty: 100, unit: 'g' },
        { inventoryItemId: stock.salt, qty: 1, unit: 'g' },
      ],
    },
  });
  const mint = sauces.options.find((o) => o.name === 'Mint')!.id;
  await host.call('PUT', `${base}/modifier-groups/${sauces.id}/options/${mint}/recipe`, {
    mode: 'add',
    lines: [{ inventoryItemId: stock.onion, qty: 10, unit: 'g' }],
  });
  return {
    mains,
    drinks,
    tikka: tikka.id,
    pizza: pizza.id,
    pizzaLarge: large,
    pizzaCheese: cheese,
    cokeItem: cokeItem.id,
    salad: salad.id,
    water: water.id,
    sauces: sauces.id,
    mint,
  };
}

/** A cafe with stock and a coupled menu. */
export async function inventoryFixture(tag: string, name?: string): Promise<InventoryFixture> {
  const host = await inventoryOwner(tag, name);
  const stock = await seedStock(host);
  const menu = await seedCoupledMenu(host, stock);
  return { host, stock, menu };
}

/** Set an item's on-hand exactly (MANAGER adjust), e.g. to drive auto-86. */
export async function setOnHand(
  host: Owner,
  itemId: string,
  qty: number,
  unit: string,
): Promise<void> {
  await host.call('POST', `/api/v1/business/${host.business.id}/inventory/${itemId}/movements`, {
    kind: 'adjust',
    qty,
    unit,
    reasonCode: 'count_correction',
  });
}

/** A POS order through the API (sells over an out state with `stockOverride`). */
export async function sellOnPos(
  host: Owner,
  lines: {
    menuItemId: string;
    name: string;
    quantity: number;
    basePrice: number;
    modifiers?: unknown;
    stockOverride?: boolean;
  }[],
): Promise<{ id: string; items: { id: string }[] }> {
  const { order } = await host.call<{ order: { id: string; items: { id: string }[] } }>(
    'POST',
    `/api/v1/business/${host.business.id}/orders`,
    { orderType: 'takeaway', items: lines },
  );
  return order;
}

export { member, setFeature };
