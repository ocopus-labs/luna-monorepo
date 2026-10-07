import { owner, setFeature, type Owner } from './catalog-fixtures';

/**
 * POS test setup through the real API (PRD 03 release criteria): a cafe
 * with a small menu that exercises every modifier path the till sends:
 * an item size, an item add-on, a removal, and a linked library group
 * with a rule (required, pick 1–2); plus a sold-out item, an instant drink
 * with a barcode, and two tables.
 */

export interface PosMenuSeed {
  dosa: string;
  chai: string;
  soda: string;
  paneer: string;
  coffee: string;
  coldCoffee: string;
  chutneys: string;
}

interface Created<K extends string> {
  [key: string]: unknown;
  item?: { id: string };
  category?: { id: string };
  modifierGroup?: { id: string };
  table?: { id: string };
  id?: string;
  _?: K;
}

const idOf = (r: Created<string>, key: 'item' | 'category' | 'modifierGroup' | 'table') =>
  (r[key] as { id: string } | undefined)?.id ?? (r.id as string);

export async function posOwner(tag: string, name = 'QA Till Cafe'): Promise<Owner> {
  return owner(tag, name);
}

export async function seedPosMenu(host: Owner): Promise<PosMenuSeed> {
  const base = `/api/v1/business/${host.business.id}/menu`;
  const post = (path: string, body: unknown) => host.call<Created<string>>('POST', `${base}${path}`, body);

  const mains = idOf(await post('/categories', { name: 'Mains', requiresKitchen: true }), 'category');
  const drinks = idOf(await post('/categories', { name: 'Drinks', requiresKitchen: false }), 'category');
  const chutneys = idOf(
    await post('/modifier-groups', {
      name: 'Chutneys',
      required: true,
      multiSelect: true,
      minSelections: 1,
      maxSelections: 2,
      options: [
        { name: 'Mint', price: 0, sortOrder: 0 },
        { name: 'Tamarind', price: 10, sortOrder: 1 },
        { name: 'Garlic', price: 15, sortOrder: 2 },
      ],
    }),
    'modifierGroup',
  );
  const dosa = idOf(
    await post('/items', {
      name: 'Masala dosa',
      price: 120,
      categoryId: mains,
      isVegetarian: true,
      modifiers: {
        sizes: [
          { name: 'Regular', price: 0, sortOrder: 0, isDefault: true },
          { name: 'Large', price: 40, sortOrder: 1 },
        ],
        addOns: [{ name: 'Ghee roast', price: 25, sortOrder: 0 }],
        removals: ['onion'],
      },
    }),
    'item',
  );
  await host.call('PUT', `${base}/items/${dosa}/modifier-groups`, { modifierGroupIds: [chutneys] });
  const paneer = idOf(
    await post('/items', { name: 'Paneer tikka', price: 260, categoryId: mains, isVegetarian: true }),
    'item',
  );
  const chai = idOf(
    await post('/items', { name: 'Masala chai', price: 40, categoryId: drinks, isVegetarian: true }),
    'item',
  );
  const soda = idOf(
    await post('/items', {
      name: 'Lime soda',
      price: 90,
      categoryId: drinks,
      isVegetarian: true,
      barcode: `89${Date.now().toString().slice(-8)}`,
    }),
    'item',
  );
  const coffee = idOf(
    await post('/items', {
      name: 'Filter coffee',
      price: 50,
      categoryId: drinks,
      isVegetarian: true,
      isAvailable: false,
    }),
    'item',
  );
  // A simple item: short single-pick choices, chosen on the tile itself.
  const temperature = idOf(
    await post('/modifier-groups', {
      name: 'Temperature',
      required: true,
      multiSelect: false,
      options: [
        { name: 'Hot', price: 0, sortOrder: 0 },
        { name: 'Iced', price: 0, sortOrder: 1 },
      ],
    }),
    'modifierGroup',
  );
  const coldCoffee = idOf(
    await post('/items', {
      name: 'Cold coffee',
      price: 110,
      categoryId: drinks,
      isVegetarian: true,
      modifiers: {
        sizes: [
          { name: 'S', price: 0, sortOrder: 0, isDefault: true },
          { name: 'M', price: 20, sortOrder: 1 },
          { name: 'L', price: 40, sortOrder: 2 },
        ],
      },
    }),
    'item',
  );
  await host.call('PUT', `${base}/items/${coldCoffee}/modifier-groups`, {
    modifierGroupIds: [temperature],
  });
  return { dosa, chai, soda, paneer, coffee, coldCoffee, chutneys };
}

export async function seedTables(host: Owner): Promise<{ id: string; name: string }[]> {
  await setFeature(host, 'tables', true);
  const out: { id: string; name: string }[] = [];
  for (const [n, section] of [
    ['T1', 'Inside'],
    ['T2', 'Inside'],
    ['P1', 'Patio'],
  ] as const) {
    const r = await host.call<Created<string>>('POST', `/api/v1/business/${host.business.id}/tables`, {
      tableNumber: n,
      displayName: `Table ${n}`,
      capacity: 4,
      position: { x: 0, y: 0, section },
    });
    out.push({ id: idOf(r, 'table'), name: `Table ${n}` });
  }
  return out;
}

/** The server's order (with payments), for money assertions. */
export async function serverOrder(
  host: Owner,
  orderNumber: string,
): Promise<{
  pricing: { total: number };
  balanceDue: string;
  paymentStatus: string;
  items: { name: string; modifiers?: { addOns?: { id: string; name: string }[]; size?: { name: string } } }[];
  payments: { method: string; amount: string; idempotencyKey?: string }[];
}> {
  const r = await host.call<{ order: never }>(
    'GET',
    `/api/v1/business/${host.business.id}/orders/by-number/${encodeURIComponent(orderNumber)}`,
  );
  return (r as { order?: never }).order ?? (r as never);
}

/** A dine-in order seated at a table through the API (an occupied table, an open order). */
export async function seatOrder(
  host: Owner,
  tableId: string,
  items: { menuItemId: string; name: string; quantity: number; basePrice: number }[],
): Promise<{ id: string; orderNumber: string }> {
  const r = await host.call<{ order: { id: string; orderNumber: string } }>(
    'POST',
    `/api/v1/business/${host.business.id}/orders`,
    { orderType: 'dine_in', tableId, items, idempotencyKey: `seed-${crypto.randomUUID()}` },
  );
  return r.order;
}
