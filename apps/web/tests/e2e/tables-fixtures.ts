import type { Browser, Page } from '@playwright/test';
import { setFeature, type Owner } from './catalog-fixtures';
import { createOrder, restaurantOwner } from './orders-fixtures';
import { seedPosMenu } from './pos-fixtures';
import { grantFeatures, passConsent, signIn } from './support';

/**
 * Tables, reservations and waitlist setup through the real API (PRD 05 §12).
 * Tables and reservations are switched on the way Settings does; QR ordering
 * and team are granted directly (`grantFeatures`) because the free plan has
 * no slots left for them. Times are business-time (Asia/Kolkata) relative to now.
 */

const base = (host: Owner) => `/api/v1/business/${host.business.id}`;
type Created = {
  table?: { id: string };
  reservation?: { id: string };
  entry?: { id: string };
  id?: string;
};
const idOf = (r: Created | null, key: 'table' | 'reservation' | 'entry') =>
  (r?.[key] as { id: string } | undefined)?.id ?? (r?.id as string);

/** `YYYY-MM-DD` and `HH:mm` in IST, `minutes` from now (clamped inside today). */
export function istClock(minutes = 0): { date: string; time: string } {
  const now = new Date(Date.now() + 330 * 60_000 + minutes * 60_000);
  const date = now.toISOString().slice(0, 10);
  const today = new Date(Date.now() + 330 * 60_000).toISOString().slice(0, 10);
  if (date !== today) return { date: today, time: minutes > 0 ? '23:45' : '00:15' };
  const m = Math.floor(now.getUTCMinutes() / 15) * 15;
  return {
    date,
    time: `${String(now.getUTCHours()).padStart(2, '0')}:${String(m).padStart(2, '0')}`,
  };
}

export interface TablesScenario {
  host: Owner;
  tables: Record<string, string>;
  reservations: Record<string, string>;
  waitlist: Record<string, string>;
}

export async function tablesOwner(tag: string, name = 'Masala Junction'): Promise<Owner> {
  const host = await restaurantOwner(tag, name);
  await setFeature(host, 'tables', true);
  await setFeature(host, 'reservations', true);
  // QR ordering and team don't fit the free plan's three extra slots next to tables, menu and reservations.
  await grantFeatures(host.business.id, ['qr-ordering', 'team']);
  return host;
}

type Area = { id: string; name: string; layoutVersion: number };

/** The business's floor areas (created on demand). */
export async function floorAreas(host: Owner): Promise<Area[]> {
  const r = await host.call<{ areas: Area[] }>('GET', `${base(host)}/floor-areas`);
  return r.areas;
}

async function ensureArea(host: Owner, name: string): Promise<Area> {
  const existing = (await floorAreas(host)).find((a) => a.name === name);
  if (existing) return existing;
  await host.call('POST', `${base(host)}/floor-areas`, { name, width: 1400, height: 900 });
  return (await floorAreas(host)).find((a) => a.name === name)!;
}

/**
 * A realistic mixed room (research §7): booths along the wall, rounds and
 * rectangles, high-tops by the bar, walls, door, windows, the bar counter,
 * the kitchen pass, a pillar, plants and the restrooms; plus a terrace.
 * Positions are the top-left of the unrotated box (PR #60).
 */
export async function seedFloor(host: Owner): Promise<Record<string, string>> {
  const ground = await ensureArea(host, 'Ground floor');
  const terrace = await ensureArea(host, 'Terrace');
  const rows: [string, number, string, number, number, Area, number?][] = [
    ['B1', 4, 'booth', 60, 90, ground],
    ['B2', 4, 'booth', 60, 300, ground],
    ['B3', 6, 'booth', 60, 510, ground],
    ['T1', 2, 'round', 380, 110, ground],
    ['T2', 4, 'round', 540, 100, ground],
    ['T3', 4, 'square', 720, 100, ground],
    ['T4', 6, 'rectangle', 380, 350, ground],
    ['T5', 8, 'rectangle', 640, 340, ground, 90],
    ['T6', 4, 'square', 400, 600, ground],
    ['T7', 2, 'square', 580, 620, ground],
    ['T8', 8, 'oval', 740, 620, ground],
    ['H1', 2, 'high_top', 1060, 130, ground],
    ['H2', 2, 'high_top', 1060, 260, ground],
    ['H3', 2, 'high_top', 1060, 390, ground],
    ['P1', 4, 'round', 160, 160, terrace],
    ['P2', 4, 'round', 420, 160, terrace],
    ['P3', 6, 'rectangle', 260, 420, terrace],
  ];
  const out: Record<string, string> = {};
  for (const [n, capacity, shape, x, y, area, rotation] of rows) {
    const r = await host.call<Created>('POST', `${base(host)}/tables`, {
      tableNumber: n,
      displayName: n,
      capacity,
      shape,
      areaId: area.id,
      position: { x, y },
      ...(rotation ? { rotation } : {}),
    });
    out[n] = idOf(r, 'table');
  }
  // The room itself, in one layout save.
  const fresh = (await floorAreas(host)).find((a) => a.id === ground.id)!;
  const live = await host.call<{
    areas: {
      id: string;
      tables: {
        id: string;
        position: { x: number; y: number };
        dimensions: { width: number; height: number };
        rotation: number;
        shape: string;
      }[];
    }[];
  }>('GET', `${base(host)}/floor-areas`);
  const tablesHere = live.areas.find((a) => a.id === ground.id)!.tables;
  await host.call('PUT', `${base(host)}/floor-areas/${ground.id}/layout`, {
    expectedVersion: fresh.layoutVersion,
    tables: tablesHere.map((t) => ({
      id: t.id,
      x: t.position.x,
      y: t.position.y,
      width: t.dimensions.width,
      height: t.dimensions.height,
      rotation: t.rotation ?? 0,
      shape: t.shape,
    })),
    fixtures: [
      { kind: 'zone', x: 20, y: 30, width: 280, height: 760, rotation: 0, label: 'BOOTHS' },
      { kind: 'wall', x: 0, y: 0, width: 1400, height: 10, rotation: 0 },
      { kind: 'wall', x: 0, y: 0, width: 10, height: 900, rotation: 0 },
      { kind: 'wall', x: 1390, y: 0, width: 10, height: 900, rotation: 0 },
      { kind: 'wall', x: 0, y: 890, width: 620, height: 10, rotation: 0 },
      { kind: 'wall', x: 760, y: 890, width: 640, height: 10, rotation: 0 },
      { kind: 'door', x: 620, y: 810, width: 90, height: 80, rotation: 0 },
      // The threshold in the wall's gap, below the door's swing.
      { kind: 'entrance', x: 620, y: 880, width: 140, height: 20, rotation: 0, label: 'Entrance' },
      { kind: 'window', x: 380, y: 2, width: 200, height: 6, rotation: 0 },
      { kind: 'window', x: 700, y: 2, width: 200, height: 6, rotation: 0 },
      { kind: 'bar_counter', x: 1200, y: 60, width: 60, height: 420, rotation: 0, label: 'Bar' },
      { kind: 'kitchen_pass', x: 1080, y: 600, width: 260, height: 44, rotation: 0 },
      { kind: 'cashier', x: 1120, y: 720, width: 140, height: 56, rotation: 0 },
      { kind: 'pillar', x: 600, y: 500, width: 36, height: 36, rotation: 0 },
      { kind: 'plant', x: 330, y: 820, width: 44, height: 44, rotation: 0 },
      { kind: 'plant', x: 1300, y: 820, width: 44, height: 44, rotation: 0 },
      {
        kind: 'restroom',
        x: 880,
        y: 780,
        width: 160,
        height: 100,
        rotation: 0,
        label: 'Restrooms',
      },
    ],
  });
  return out;
}

/** Upload a room photo (PNG bytes) from a signed-in page, the way the editor does, and set it on an area. */
export async function setAreaPhoto(
  page: Page,
  host: Owner,
  areaId: string,
  png: Buffer,
  opacity = 0.5,
): Promise<void> {
  const url = await page.evaluate(async (b64) => {
    const bytes = Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
    const form = new FormData();
    form.append('file', new Blob([bytes], { type: 'image/png' }), 'room.png');
    form.append('purpose', 'floor_plan');
    const r = await fetch('/api/v1/uploads/images', {
      method: 'POST',
      body: form,
      credentials: 'include',
    });
    if (!r.ok) throw new Error(`upload ${r.status} ${await r.text()}`);
    return ((await r.json()) as { url: string }).url;
  }, png.toString('base64'));
  await host.call('PATCH', `${base(host)}/floor-areas/${areaId}`, {
    backgroundImageUrl: url,
    backgroundOpacity: opacity,
    backgroundLocked: true,
  });
}

export async function seedTablesScenario(host: Owner): Promise<TablesScenario> {
  const tables = await seedFloor(host);
  const menu = await seedPosMenu(host);
  const order = await createOrder(host, {
    orderType: 'dine_in',
    tableId: tables.T2,
    items: [
      { menuItemId: menu.paneer, name: 'Paneer tikka', quantity: 2, basePrice: 260 },
      { menuItemId: menu.chai, name: 'Masala chai', quantity: 2, basePrice: 40 },
    ],
  });
  void order;
  await host.call('POST', `${base(host)}/tables/${tables.T4}/session/start`, { customerCount: 5 });
  await host.call('PATCH', `${base(host)}/tables/${tables.T7}/status`, {
    status: 'out_of_service',
  });

  const reservations: Record<string, string> = {};
  const book = async (key: string, body: Record<string, unknown>, confirm = true) => {
    const r = await host.call<Created>('POST', `${base(host)}/reservations`, body);
    const id = idOf(r, 'reservation');
    if (confirm) await host.call('POST', `${base(host)}/reservations/${id}/confirm`);
    reservations[key] = id;
  };
  const soon = istClock(40);
  const later = istClock(120);
  const late = istClock(-20);
  await book('priya', {
    customerName: 'Priya Sharma',
    customerPhone: '+919876543210',
    partySize: 4,
    reservationDate: soon.date,
    reservationTime: soon.time,
    tableId: tables.T6,
    notes: 'Window seat, birthday',
  });
  await book('arjun', {
    customerName: 'Arjun Kapoor',
    partySize: 2,
    reservationDate: late.date,
    reservationTime: late.time,
  });
  await book(
    'neha',
    {
      customerName: 'Neha Gupta',
      customerPhone: '+919812345678',
      partySize: 6,
      reservationDate: later.date,
      reservationTime: later.time,
      tableId: tables.T4,
    },
    false,
  );
  const tomorrow = new Date(Date.now() + 330 * 60_000 + 86_400_000).toISOString().slice(0, 10);
  await book('rohan', {
    customerName: 'Rohan Mehta',
    partySize: 2,
    reservationDate: tomorrow,
    reservationTime: '20:00',
  });

  const waitlist: Record<string, string> = {};
  for (const [key, name, party, phone, notes] of [
    ['kapoor', 'Kapoor family', 6, '+919800011122', 'By the window'],
    ['ravi', 'Ravi', 2, null, null],
    ['sana', 'Sana K.', 3, '+919800033344', null],
  ] as const) {
    const r = await host.call<Created>('POST', `${base(host)}/waitlist`, {
      customerName: name,
      partySize: party,
      ...(phone ? { customerPhone: phone } : {}),
      ...(notes ? { notes } : {}),
    });
    waitlist[key] = idOf(r, 'entry');
  }
  await host.call('PATCH', `${base(host)}/waitlist/${waitlist.sana}/notify`);
  return { host, tables, reservations, waitlist };
}

/** One signed-in page per user for a whole file (Better Auth rate-limits sign-ins per IP). */
export function sessions() {
  const pages = new Map<string, Page>();
  return {
    async page(browser: Browser, email: string): Promise<Page> {
      let page = pages.get(email);
      if (page) return page;
      const context = await browser.newContext({ reducedMotion: 'reduce' });
      page = await context.newPage();
      page.setDefaultTimeout(30_000);
      for (let attempt = 0; ; attempt++) {
        try {
          await signIn(page, email);
          break;
        } catch (error) {
          if (attempt >= 8) throw error;
          await page.waitForTimeout(20_000);
        }
      }
      await passConsent(page);
      pages.set(email, page);
      return page;
    },
    async close() {
      for (const p of pages.values()) await p.context().close();
      pages.clear();
    },
  };
}
