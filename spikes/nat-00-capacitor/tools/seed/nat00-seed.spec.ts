/**
 * NAT-00 local seed (copied into apps/web/tests/e2e by tools/seed-local.mjs,
 * run, then removed). Creates a restaurant owner on a LOCAL test stack (never
 * the hosted preview) with the orders scenario (accepted kitchen orders, KDS
 * on via the Pro plan) and a long menu for the POS scroll test.
 */
import { writeFileSync } from 'node:fs';
import { test } from '@playwright/test';
import { restaurantOwner, seedOrdersScenario } from './orders-fixtures';
import { PASSWORD } from './support';

test('nat00: seed a local spike business', async () => {
  test.setTimeout(900_000);
  const host = await restaurantOwner('nat00', 'NAT-00 Spike Kitchen');
  const s = await seedOrdersScenario(host);
  const base = `/api/v1/business/${host.business.id}/menu`;
  const { category } = await host.call<{ category: { id: string } }>('POST', `${base}/categories`, {
    name: 'Snacks',
    requiresKitchen: true,
  });
  const names = ['Samosa', 'Vada pav', 'Pav bhaji', 'Dhokla', 'Kachori', 'Bhel puri', 'Pani puri', 'Aloo tikki'];
  for (let i = 0; i < 64; i++) {
    await host.call('POST', `${base}/items`, {
      name: `${names[i % names.length]} ${Math.floor(i / names.length) + 1}`,
      price: 40 + i * 5,
      categoryId: category.id,
      isVegetarian: true,
    });
    if (i % 10 === 9) await new Promise((r) => setTimeout(r, 1200)); // dev API per-second limit
  }
  const out = {
    email: host.email,
    password: PASSWORD,
    base: host.business.base,
    pos: `${host.business.base}/pos`,
    kds: `${host.business.base}/kitchen-display/orders`,
    kdsOn: s.kdsOn,
  };
  writeFileSync(process.env.NAT00_SEED_OUT ?? 'nat00-seed.json', JSON.stringify(out, null, 2));
  console.log('NAT00_SEED', JSON.stringify(out));
});
