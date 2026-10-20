import pg from 'pg';
import { API_URL, BASE_URL } from './support';
import { owner, type Owner } from './catalog-fixtures';
import { accept, orderStatus, orderTotal, payCash } from './orders-fixtures';

/**
 * The customer trackers through the real API (public-display-tracking-brief
 * §5, BE-PUB-07..09): an online takeaway order moved through the kitchen by
 * staff, waitlist spots added by the host, and the two retention edges
 * (an order closed 31 days ago, a spot ended 25 hours ago) written straight
 * to the dev database, the only way to age a row.
 */

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

export interface TrackerStore {
  host: Owner;
  slug: string;
  dosa: string;
}

/** A restaurant taking online takeaway orders, paid at pickup, with one dish. */
export async function trackerStore(tag: string, name: string): Promise<TrackerStore> {
  const host = await owner(tag, name);
  const biz = `/api/v1/business/${host.business.id}`;
  await host.call('PUT', `${biz}/online-ordering/settings`, {
    enabled: true,
    acceptsTakeaway: true,
    acceptsDelivery: false,
    minOrderAmount: 0,
    acceptedPaymentMethods: ['cash'],
    estimatedPrepTime: 20,
    authEnabled: false,
  });
  const cat = await host.call<{ category: { id: string } }>('POST', `${biz}/menu/categories`, {
    name: 'Mains',
    requiresKitchen: true,
  });
  const item = await host.call<{ item: { id: string } }>('POST', `${biz}/menu/items`, {
    name: 'Masala dosa',
    price: 180,
    categoryId: cat.category.id,
    isVegetarian: true,
  });
  return { host, slug: host.business.slug, dosa: item.item.id };
}

export interface TrackedSeed {
  id: string;
  orderNumber: string;
  dailyNumber: number | null;
  trackingToken: string;
}

/** An online takeaway (pay at pickup). The checkout allows one per 5 s per IP. */
export async function onlineTakeaway(seed: TrackerStore): Promise<TrackedSeed> {
  for (let attempt = 0; ; attempt++) {
    const res = await fetch(`${API_URL}/api/v1/order-online/${seed.slug}/checkout`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', origin: BASE_URL },
      body: JSON.stringify({
        customerName: 'Asha Rao',
        customerPhone: `+9198${String(Math.floor(Math.random() * 1e8)).padStart(8, '0')}`,
        paymentMethod: 'cash',
        orderType: 'takeaway',
        items: [{ menuItemId: seed.dosa, name: 'Masala dosa', quantity: 2, basePrice: 180 }],
      }),
    });
    if (res.status === 429 && attempt < 8) {
      await sleep((Number(res.headers.get('retry-after') ?? 5) + 0.5) * 1000);
      continue;
    }
    if (!res.ok) throw new Error(`checkout: ${res.status} ${await res.text()}`);
    const body = (await res.json()) as {
      trackingToken: string;
      order: { id: string; orderNumber: string; dailyNumber: number | null };
    };
    return { ...body.order, trackingToken: body.trackingToken };
  }
}

/** Accept (when it waits for approval), then on to `status` one kitchen step at a time. */
export async function moveTo(
  host: Owner,
  order: TrackedSeed,
  status: 'preparing' | 'ready' | 'completed',
): Promise<void> {
  await accept(host, order.id).catch(() => undefined);
  // Collected = paid at the counter: an unpaid order only closes when it is
  // paid (QA P0-1), so the counter takes the cash first.
  if (status === 'completed') await payCash(host, order.id, await orderTotal(host, order.id));
  const path = ['preparing', 'ready', 'completed'] as const;
  for (const step of path.slice(0, path.indexOf(status) + 1)) {
    await orderStatus(host, order.id, step).catch((e: unknown) => {
      // Already past this step.
      if (step === status) throw e;
    });
  }
}

async function db<T>(fn: (c: pg.Client) => Promise<T>): Promise<T> {
  const client = new pg.Client({
    connectionString: process.env.E2E_DATABASE_URL ?? process.env.DATABASE_URL,
  });
  await client.connect();
  try {
    return await fn(client);
  } finally {
    await client.end();
  }
}

/** Prisma stores UTC in tz-less columns: pass instants, not the DB's now(). */
const utcAgo = (ms: number) => new Date(Date.now() - ms).toISOString().replace('Z', '');

/** BE-PUB-08: the order ended 31 days ago (its completion time). */
export async function closeLongAgo(order: TrackedSeed, days = 31): Promise<void> {
  await db((c) =>
    c.query(`update orders set actual_completion_time = $1 where id = $2`, [
      utcAgo(days * 86_400_000),
      order.id,
    ]),
  );
}

export interface WaitlistSeed {
  id: string;
  trackingToken: string;
}

/** A party on the waitlist (staff add them; the token is on the entry). */
export async function joinWaitlist(
  host: Owner,
  name: string,
  partySize: number,
): Promise<WaitlistSeed> {
  const r = await host.call<{ entry: { id: string; trackingToken: string } }>(
    'POST',
    `/api/v1/business/${host.business.id}/waitlist`,
    { customerName: name, partySize, notes: 'Allergic to nuts' },
  );
  return { id: r.entry.id, trackingToken: r.entry.trackingToken };
}

export async function waitlistAction(
  host: Owner,
  spot: WaitlistSeed,
  action: 'notify' | 'seat' | 'cancel',
): Promise<void> {
  await host.call(
    'PATCH',
    `/api/v1/business/${host.business.id}/waitlist/${spot.id}/${action}`,
    {},
  );
}

/** D11: the spot ended 25 h ago. */
export async function endedLongAgo(spot: WaitlistSeed, hours = 25): Promise<void> {
  await db((c) =>
    c.query(`update waitlist_entries set updated_at = $1 where id = $2`, [
      utcAgo(hours * 3_600_000),
      spot.id,
    ]),
  );
}
