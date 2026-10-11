import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { Page } from '@playwright/test';
import { owner, setFeature, type Owner } from './catalog-fixtures';
import { grantFeatures } from './support';

/**
 * Online ordering and QR fixtures through the real API (PRD 06 release
 * criteria): a restaurant with online ordering (takeaway + delivery, cash and
 * Pay online accepted, on its own fake test-mode Razorpay keys), QR self-ordering, a menu with photos, sizes, add-ons, a
 * linked group, a sold-out item, and two tables.
 *
 * Photos: the item images point at `https://food.qa.example/…`, which
 * `routeFood(page)` serves from `tests/assets/food` (Unsplash photos), so no
 * test depends on the network.
 */

const here = dirname(fileURLToPath(import.meta.url));
const FOOD = join(here, '..', 'assets', 'food');
export const FOOD_HOST = 'https://food.qa.example';

export async function routeFood(page: Page): Promise<void> {
  await page.route(`${FOOD_HOST}/**`, (route) => {
    const name = new URL(route.request().url()).pathname.replace(/^\//, '');
    try {
      return route.fulfill({ body: readFileSync(join(FOOD, name)), contentType: 'image/jpeg' });
    } catch {
      return route.fulfill({ status: 404 });
    }
  });
  // Map tiles: a quiet grey tile, so tests don't hit OpenStreetMap.
  await page.route('https://tile.openstreetmap.org/**', (route) =>
    route.fulfill({
      contentType: 'image/svg+xml',
      body: '<svg xmlns="http://www.w3.org/2000/svg" width="256" height="256"><rect width="256" height="256" fill="#e8e8e6"/><path d="M0 128h256M128 0v256" stroke="#fff" stroke-width="6"/></svg>',
    }),
  );
}

/** A made-up test-mode key id: the shape Razorpay keys have, never a real account. */
export const FAKE_RAZORPAY_KEY_ID = 'rzp_test_e2eFakeKey0001';

/**
 * The fake Razorpay for the storefront: the server's Razorpay order and
 * verify routes, and Razorpay's checkout script, are answered in the browser,
 * so no request ever reaches Razorpay. Returns how many verifies were sent.
 */
export async function stubRazorpay(page: Page): Promise<{ verified: () => number }> {
  let verified = 0;
  await page.route('**/order-online/*/create-razorpay-order', (route) =>
    route.fulfill({ json: { orderId: 'order_qa_1', amount: 21000, currency: 'INR' } }),
  );
  await page.route('**/order-online/*/verify-razorpay-payment', (route) => {
    verified += 1;
    return route.fulfill({ json: { paymentStatus: 'paid', refundRequired: false, balanceDue: 0 } });
  });
  await page.route('https://checkout.razorpay.com/**', (route) =>
    route.fulfill({
      contentType: 'application/javascript',
      body: `window.Razorpay = function (o) { this.on = function () {}; this.open = function () {
        setTimeout(function () { o.handler({ razorpay_order_id: o.order_id, razorpay_payment_id: 'pay_qa_1', razorpay_signature: 'sig' }); }, 50);
      }; };`,
    }),
  );
  return { verified: () => verified };
}

export interface StoreSeed {
  host: Owner;
  slug: string;
  items: Record<string, string>;
  tables: { id: string; tableNumber: string }[];
}

interface Created {
  [key: string]: unknown;
  item?: { id: string };
  category?: { id: string };
  modifierGroup?: { id: string };
  table?: { id: string };
  id?: string;
}

const idOf = (r: Created, key: 'item' | 'category' | 'modifierGroup' | 'table') =>
  (r[key] as { id: string } | undefined)?.id ?? (r.id as string);

export async function storeOwner(tag: string, name = 'The Kitchen'): Promise<StoreSeed> {
  const host = await owner(tag, name);
  const biz = `/api/v1/business/${host.business.id}`;
  // The business's own Razorpay keys (no platform fallback, BE-RZP-20), so
  // 'online' passes the payments-readiness check and Pay online is offered.
  // Fake test-mode keys: nothing calls Razorpay. Saving keys makes no gateway
  // call, and the browser stubs the Razorpay order, checkout and verify
  // (`stubRazorpay`).
  await host.call('PUT', `${biz}/payment-credentials/razorpay`, {
    enabled: true,
    mode: 'test',
    keyId: FAKE_RAZORPAY_KEY_ID,
    secretKey: 'e2e_fake_razorpay_secret',
    webhookSecret: 'e2e_fake_razorpay_webhook_secret',
  });
  await host.call('PUT', `${biz}/online-ordering/settings`, {
    enabled: true,
    acceptsTakeaway: true,
    acceptsDelivery: true,
    minOrderAmount: 0,
    acceptedPaymentMethods: ['cash', 'online'],
    estimatedPrepTime: 25,
    authEnabled: false,
  });
  await host.call('PUT', `${biz}/ordering/settings`, { selfOrderEnabled: true });
  // Tables through Settings (it fits the free plan); QR ordering directly,
  // past the free plan's extra-feature slots.
  await setFeature(host, 'tables', true);
  await grantFeatures(host.business.id, ['qr-ordering']);

  const post = (path: string, body: unknown) => host.call<Created>('POST', `${biz}/menu${path}`, body);
  const img = (n: string) => `${FOOD_HOST}/${n}.jpg`;
  const cat = async (name: string) => idOf(await post('/categories', { name, requiresKitchen: true }), 'category');
  const bowls = await cat('Bowls');
  const mains = await cat('Mains');
  const coffee = await cat('Coffee');
  const desserts = await cat('Desserts');

  const sauces = idOf(
    await post('/modifier-groups', {
      name: 'Dressing',
      required: true,
      multiSelect: false,
      options: [
        { name: 'Lemon herb', price: 0, sortOrder: 0 },
        { name: 'Tahini', price: 20, sortOrder: 1 },
      ],
    }),
    'modifierGroup',
  );

  const item = async (body: Record<string, unknown>) => idOf(await post('/items', body), 'item');
  const items: Record<string, string> = {
    quinoa: await item({
      name: 'Quinoa power bowl',
      description: 'Quinoa, roasted peppers, chickpeas, avocado, greens and pumpkin seeds.',
      price: 320,
      categoryId: bowls,
      isVegetarian: true,
      image: img('bowl'),
      modifiers: {
        sizes: [
          { name: 'Regular', price: 0, sortOrder: 0, isDefault: true },
          { name: 'Large', price: 80, sortOrder: 1 },
        ],
        addOns: [{ name: 'Paneer cubes', price: 60, sortOrder: 0 }],
        removals: ['onion'],
      },
    }),
    salad: await item({
      name: 'Asparagus salad',
      description: 'Grilled asparagus, rocket, cherry tomatoes, parmesan.',
      price: 280,
      categoryId: bowls,
      isVegetarian: true,
      image: img('salad'),
    }),
    paneer: await item({
      name: 'Paneer tikka',
      description: 'Charred cottage cheese, mint chutney, pickled onions.',
      price: 290,
      categoryId: mains,
      isVegetarian: true,
      image: img('paneer'),
    }),
    biryani: await item({
      name: 'Chicken dum biryani',
      description: 'Basmati, slow-cooked chicken, saffron, fried onions, raita.',
      price: 360,
      categoryId: mains,
      isVegetarian: false,
      image: img('biryani'),
    }),
    dosa: await item({
      name: 'Masala dosa',
      description: 'Crisp rice crêpe, potato masala, sambar and three chutneys.',
      price: 180,
      categoryId: mains,
      isVegetarian: true,
      image: img('dosa'),
    }),
    noodles: await item({
      name: 'Hakka noodles',
      price: 220,
      categoryId: mains,
      isVegetarian: true,
      image: img('noodles'),
      isAvailable: false,
    }),
    latte: await item({
      name: 'Cafe latte',
      price: 160,
      categoryId: coffee,
      isVegetarian: true,
      image: img('coffee'),
    }),
    chai: await item({ name: 'Masala chai', price: 60, categoryId: coffee, isVegetarian: true, image: img('chai') }),
    cake: await item({
      name: 'Chocolate fudge cake',
      price: 210,
      categoryId: desserts,
      isVegetarian: true,
      image: img('cake'),
    }),
  };
  await host.call('PUT', `${biz}/menu/items/${items.salad}/modifier-groups`, { modifierGroupIds: [sauces] });

  const tables: StoreSeed['tables'] = [];
  for (const n of ['12', '14']) {
    const r = await host.call<Created>('POST', `${biz}/tables`, {
      tableNumber: n,
      displayName: `Table ${n}`,
      capacity: 4,
      position: { x: 0, y: 0, section: 'Inside' },
    });
    tables.push({ id: idOf(r, 'table'), tableNumber: n });
  }
  return { host, slug: host.business.slug, items, tables };
}

/** Seat a table through the staff tables flow (the QR seated gate, BE-OO-25). */
export async function seatTable(seed: StoreSeed, tableId: string): Promise<void> {
  const biz = `/api/v1/business/${seed.host.business.id}`;
  await seed.host
    .call('POST', `${biz}/tables/${tableId}/session/start`, { partySize: 2 })
    .catch((e) => console.warn('seat table:', String(e)));
}

/** The seeded table at `i` (throws if the seed is short). */
export function tableAt(seed: StoreSeed, i = 0): { id: string; tableNumber: string } {
  const t = seed.tables[i];
  if (!t) throw new Error(`no seeded table ${i}`);
  return t;
}
