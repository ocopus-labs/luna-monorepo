import { expect, type Page } from '@playwright/test';
import { apiSession, consent, type Owner } from '../e2e/catalog-fixtures';
import { createVerifiedUser, passConsent, settle, signIn } from '../e2e/support';

/**
 * E2E-1 golden flows (foundations-plan §6): setup for the per-vertical happy
 * paths through the REAL API. Only setup goes through here (a verified owner,
 * a business of the vertical's type, its catalog); the flow under test is
 * driven in the browser by the specs, and every money figure is checked
 * against the server afterwards.
 *
 * Run them with `tools/golden/run-golden.sh web` (builds and starts the API
 * and the web app on their own ports over pos_test), or against servers you
 * already started: `E2E_BASE_URL=… E2E_API_URL=… E2E_DATABASE_URL=…
 * pnpm --filter web test:golden`.
 */

export type Vertical = 'restaurant' | 'salon' | 'retail';

const OPEN_ALL_WEEK = Object.fromEntries(
  ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'].map((day) => [
    day,
    { open: '00:00', close: '23:59', isClosed: false },
  ]),
);

/** A verified, consented owner with a fresh business of `type`. */
export async function goldenOwner(tag: string, type: Vertical, name: string): Promise<Owner> {
  const user = await createVerifiedUser(tag);
  const call = await apiSession(user.email);
  await consent(call);
  const created = await call<
    { business?: { id: string; slug: string; type: string } } & {
      id?: string;
      slug?: string;
      type?: string;
    }
  >('POST', '/api/v1/business', {
    name,
    type,
    address: { country: 'IN', city: 'Pune', state: 'MH' },
    contact: { phone: '+919800000000' },
    settings: { timezone: 'Asia/Kolkata', currency: 'INR', businessHours: OPEN_ALL_WEEK },
  });
  const b = (created.business ?? created) as { id: string; slug: string; type: string };
  return {
    ...user,
    call,
    business: { id: b.id, slug: b.slug, type: b.type, name, base: `/${b.type}/${b.slug}` },
  };
}

interface Created {
  item?: { id: string };
  category?: { id: string };
  id?: string;
}
const idOf = (r: Created, key: 'item' | 'category') => r[key]?.id ?? (r.id as string);

/** Catalog rows through the menu API (dishes, services or retail products). */
export async function seedCatalog(
  host: Owner,
  category: { name: string; requiresKitchen?: boolean },
  items: {
    name: string;
    price: number;
    durationMinutes?: number;
    taxCode?: string;
    customTaxRate?: number;
    /** RX-19: the item's own barcode (a retail style). */
    barcode?: string;
  }[],
): Promise<Record<string, string>> {
  const base = `/api/v1/business/${host.business.id}/menu`;
  const categoryId = idOf(
    await host.call<Created>('POST', `${base}/categories`, category),
    'category',
  );
  const ids: Record<string, string> = {};
  for (const item of items) {
    ids[item.name] = idOf(
      await host.call<Created>('POST', `${base}/items`, { ...item, categoryId }),
      'item',
    );
  }
  return ids;
}

/** Sign in through the real login page (waits out Better Auth's per-IP limit). */
export async function signInAs(page: Page, email: string): Promise<void> {
  for (let attempt = 0; ; attempt++) {
    try {
      await signIn(page, email);
      break;
    } catch (error) {
      if (attempt >= 4) throw error;
      await page.waitForTimeout(15_000);
    }
  }
  await passConsent(page);
}

/** Go to a tenant page and let it settle (rate-limit state included). */
export async function openPage(page: Page, host: Owner, path: string): Promise<void> {
  await page.goto(`${host.business.base}${path}`);
  await page.waitForLoadState('networkidle', { timeout: 15_000 }).catch(() => {});
  await settle(page);
}

export interface ServerOrder {
  id: string;
  orderNumber: string;
  paymentStatus: string;
  status: string;
  balanceDue?: string | number;
  pricing: { total: number };
  items: { name: string; basePrice?: number; unitPrice?: number }[];
  payments?: { method: string; amount: string | number }[];
}

export async function serverOrder(host: Owner, orderId: string): Promise<ServerOrder> {
  const r = await host.call<{ order?: ServerOrder } & Partial<ServerOrder>>(
    'GET',
    `/api/v1/business/${host.business.id}/orders/${orderId}`,
  );
  return (r.order ?? r) as ServerOrder;
}

/** Every browser console error and page error, for a "quiet console" check. */
export function watchConsole(page: Page): string[] {
  const problems: string[] = [];
  page.on('console', (m) => {
    const text = m.text();
    if (/Failed to load resource: the server responded with a status of (4\d\d|500)/.test(text))
      return;
    if (m.type() === 'error') problems.push(`${m.type()}: ${text}`);
  });
  page.on('pageerror', (e) => problems.push(`pageerror: ${e.message}`));
  return problems;
}

export const rupees = (s: string): number => Number(s.replace(/[^\d.]/g, ''));

export { expect };
