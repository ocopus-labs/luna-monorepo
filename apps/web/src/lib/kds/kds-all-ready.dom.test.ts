// @vitest-environment jsdom
import axe from 'axe-core';
import { flushSync, mount, tick, unmount } from 'svelte';
import { afterEach, describe, expect, it, vi } from 'vitest';
vi.hoisted(() => {
  const g = globalThis as { ImageData?: unknown; matchMedia?: unknown };
  g.ImageData ??= class {};
  g.matchMedia ??= () => ({
    matches: false,
    addEventListener: () => {},
    removeEventListener: () => {},
  });
});
const h = vi.hoisted(() => ({ client: null as unknown, search: '' }));
vi.mock('$lib/session/staff', () => ({ browserStaffClient: () => h.client }));
vi.mock('$env/dynamic/public', () => ({ env: {} }));
vi.mock('$app/environment', () => ({ browser: true, dev: false, building: false, version: 't' }));
vi.mock('$app/navigation', () => ({ goto: vi.fn(), beforeNavigate: vi.fn() }));
vi.mock('$app/state', () => ({
  page: {
    get url() {
      return new URL(`https://app.test/cafe/brew/orders/kitchen${h.search}`);
    },
    params: {},
    state: {},
    data: { context: { business: { type: 'cafe' } } },
  },
}));
vi.mock('$lib/orders/live.svelte', () => ({
  useOrdersLive: () => ({ poll: () => false, indicator: 'live', state: {} }),
}));
vi.mock('$lib/display/kiosk.svelte', () => ({
  useWakeLock: () => {},
  useKioskReload: () => {},
}));
import { createQueryClient, createStaffClient } from '@ocopus/client-core';
import QueryHarness from '$lib/returns/test/QueryHarness.svelte';
import type { KdsAccess } from '$lib/orders/access';
import KitchenDisplay from './KitchenDisplay.svelte';

/**
 * CQ-27 (CE-9): on the whole kitchen board a ticket that is cooking has one
 * "All ready" action: every line not yet ready moves to ready in one
 * bulk-status request (the same per-line move a tap makes), then Complete.
 */

let app: Record<string, unknown> | null = null;
afterEach(() => {
  if (app) unmount(app);
  app = null;
  h.search = '';
  document.body.innerHTML = '';
});

const json = (body: unknown) =>
  new Response(JSON.stringify(body), {
    status: 200,
    headers: { 'content-type': 'application/json' },
  });

const order = (lines: { id: string; status: string; name: string }[]) => ({
  id: 'o1',
  orderNumber: 'ORD-1',
  dailyNumber: 7,
  status: 'preparing',
  paymentStatus: 'pending',
  orderType: 'takeaway',
  orderSource: 'pos',
  currency: 'INR',
  balanceDue: '400',
  pricing: { subtotal: 400, discountAmount: 0, taxAmount: 0, total: 400 },
  items: lines.map((l) => ({ ...l, quantity: 1, totalPrice: 100 })),
  auditTrail: [],
  createdAt: new Date().toISOString(),
});

const access: KdsAccess = {
  view: true,
  reason: null,
  act: true,
  complete: true,
  reprintKot: false,
  canEnableFeature: false,
};

async function render(lines: { id: string; status: string; name: string }[]) {
  const patches: { path: string; body: unknown }[] = [];
  const fetch = vi.fn(async (req: Request) => {
    const path = new URL(req.url).pathname;
    if (req.method === 'PATCH') {
      patches.push({ path, body: await req.json() });
      return json({ message: 'ok', order: order(lines.map((l) => ({ ...l, status: 'ready' }))) });
    }
    if (path.endsWith('/orders/active')) return json({ orders: [order(lines)], total: 1 });
    if (path.endsWith('/kitchen-stations')) return json([]);
    return json({});
  }) as unknown as typeof globalThis.fetch;
  h.client = createStaffClient({ baseUrl: 'https://api.test', fetch });
  const target = document.createElement('main');
  document.body.append(target);
  app = mount(QueryHarness, {
    target,
    props: {
      client: createQueryClient(),
      component: KitchenDisplay as never,
      props: {
        businessId: 'b1',
        businessName: 'Brew',
        tenant: '/cafe/brew',
        timezone: 'Asia/Kolkata',
        access,
        nav: { groups: [], bottom: [] },
      },
    },
  });
  flushSync();
  await vi.waitFor(() => expect(target.textContent).toMatch(/Cappuccino/));
  return { target, patches };
}

const button = (el: Element, name: RegExp) =>
  [...el.querySelectorAll('button')].find((b) => name.test(b.textContent ?? ''));

// The whole board mounts (live room, offline, hub stubs): slow on a cold run.
describe('KDS All ready (CE-9)', { timeout: 30_000 }, () => {
  it('a cooking ticket on the whole board offers All ready, one bulk move for its lines', async () => {
    const { target, patches } = await render([
      { id: 'i1', status: 'preparing', name: 'Cappuccino' },
      { id: 'i2', status: 'preparing', name: 'Latte' },
      { id: 'i3', status: 'ready', name: 'Croissant' },
    ]);
    const all = button(target, /^\s*All ready\s*$/);
    expect(all).toBeDefined();
    expect(button(target, /^\s*Complete\s*$/)).toBeUndefined();
    all!.click();
    await vi.waitFor(() => expect(patches).toHaveLength(1));
    expect(patches[0]!.path).toBe('/api/v1/business/b1/orders/o1/items/bulk-status');
    expect(patches[0]!.body).toEqual({ itemIds: ['i1', 'i2'], status: 'ready' });
    await tick();

    const result = await axe.run(target, {
      rules: { 'color-contrast': { enabled: false }, region: { enabled: false } },
    });
    expect(
      result.violations.filter((v) => v.impact === 'serious' || v.impact === 'critical'),
    ).toEqual([]);
  });

  it('lines still waiting: Start comes first; all ready: Complete', async () => {
    let r = await render([
      { id: 'i1', status: 'pending', name: 'Cappuccino' },
      { id: 'i2', status: 'preparing', name: 'Latte' },
    ]);
    expect(button(r.target, /All ready/)).toBeUndefined();
    expect(button(r.target, /Start/)).toBeDefined();
    unmount(app!);
    app = null;
    document.body.innerHTML = '';
    r = await render([
      { id: 'i1', status: 'ready', name: 'Cappuccino' },
      { id: 'i2', status: 'ready', name: 'Latte' },
    ]);
    expect(button(r.target, /All ready/)).toBeUndefined();
    expect(button(r.target, /^\s*Complete\s*$/)).toBeDefined();
  });
});
