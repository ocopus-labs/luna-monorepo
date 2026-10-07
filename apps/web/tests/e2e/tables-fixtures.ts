import type { Browser, Page } from '@playwright/test';
import { setFeature, type Owner } from './catalog-fixtures';
import { createOrder, restaurantOwner } from './orders-fixtures';
import { seedPosMenu } from './pos-fixtures';
import { passConsent, signIn } from './support';

/**
 * Tables, reservations and waitlist setup through the real API (PRD 05 §12).
 * Features are switched on the way Settings does; nothing touches the
 * database directly. Times are business-time (Asia/Kolkata) relative to now.
 */

const base = (host: Owner) => `/api/v1/business/${host.business.id}`;
type Created = { table?: { id: string }; reservation?: { id: string }; entry?: { id: string }; id?: string };
const idOf = (r: Created | null, key: 'table' | 'reservation' | 'entry') => (r?.[key] as { id: string } | undefined)?.id ?? (r?.id as string);

/** `YYYY-MM-DD` and `HH:mm` in IST, `minutes` from now (clamped inside today). */
export function istClock(minutes = 0): { date: string; time: string } {
  const now = new Date(Date.now() + 330 * 60_000 + minutes * 60_000);
  const date = now.toISOString().slice(0, 10);
  const today = new Date(Date.now() + 330 * 60_000).toISOString().slice(0, 10);
  if (date !== today) return { date: today, time: minutes > 0 ? '23:45' : '00:15' };
  const m = Math.floor(now.getUTCMinutes() / 15) * 15;
  return { date, time: `${String(now.getUTCHours()).padStart(2, '0')}:${String(m).padStart(2, '0')}` };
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
  await setFeature(host, 'qr-ordering', true).catch(() => {});
  return host;
}

/** A small mixed floor in two areas, with a seated order, a walk-in, a booking and an out-of-service table. */
export async function seedFloor(host: Owner): Promise<Record<string, string>> {
  const rows: [string, number, string, number, number, string, { width: number; height: number }?][] = [
    ['T1', 2, 'round', 160, 160, 'Ground floor'],
    ['T2', 4, 'round', 360, 170, 'Ground floor'],
    ['T3', 4, 'square', 560, 170, 'Ground floor'],
    ['T4', 6, 'rectangle', 820, 180, 'Ground floor', { width: 190, height: 75 }],
    ['T5', 8, 'rectangle', 360, 460, 'Ground floor', { width: 250, height: 80 }],
    ['T6', 4, 'square', 700, 470, 'Ground floor'],
    ['T7', 2, 'square', 960, 470, 'Ground floor'],
    ['T8', 8, 'oval', 600, 660, 'Ground floor'],
    ['P1', 4, 'round', 220, 220, 'Terrace'],
    ['P2', 4, 'round', 480, 220, 'Terrace'],
    ['P3', 6, 'rectangle', 360, 480, 'Terrace', { width: 190, height: 75 }],
  ];
  const out: Record<string, string> = {};
  for (const [n, capacity, shape, x, y, section, dims] of rows) {
    const r = await host.call<Created>('POST', `${base(host)}/tables`, {
      tableNumber: n,
      displayName: n,
      capacity,
      shape,
      position: { x, y, section },
      ...(dims ? { dimensions: dims } : {}),
    });
    out[n] = idOf(r, 'table');
  }
  return out;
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
  await host.call('PATCH', `${base(host)}/tables/${tables.T7}/status`, { status: 'out_of_service' });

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
  await book('priya', { customerName: 'Priya Sharma', customerPhone: '+919876543210', partySize: 4, reservationDate: soon.date, reservationTime: soon.time, tableId: tables.T6, notes: 'Window seat, birthday' });
  await book('arjun', { customerName: 'Arjun Kapoor', partySize: 2, reservationDate: late.date, reservationTime: late.time });
  await book('neha', { customerName: 'Neha Gupta', customerPhone: '+919812345678', partySize: 6, reservationDate: later.date, reservationTime: later.time, tableId: tables.T4 }, false);
  const tomorrow = new Date(Date.now() + 330 * 60_000 + 86_400_000).toISOString().slice(0, 10);
  await book('rohan', { customerName: 'Rohan Mehta', partySize: 2, reservationDate: tomorrow, reservationTime: '20:00' });

  const waitlist: Record<string, string> = {};
  for (const [key, name, party, phone, notes] of [
    ['kapoor', 'Kapoor family', 6, '+919800011122', 'By the window'],
    ['ravi', 'Ravi', 2, null, null],
    ['sana', 'Sana K.', 3, '+919800033344', null],
  ] as const) {
    const r = await host.call<Created>('POST', `${base(host)}/waitlist`, { customerName: name, partySize: party, ...(phone ? { customerPhone: phone } : {}), ...(notes ? { notes } : {}) });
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
