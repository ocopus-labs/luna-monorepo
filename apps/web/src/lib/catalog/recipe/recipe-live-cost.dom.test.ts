// @vitest-environment jsdom
import axe from 'axe-core';
import { flushSync, mount, tick, unmount } from 'svelte';
import { afterEach, describe, expect, it, vi } from 'vitest';
vi.hoisted(() => {
  const g = globalThis as { ImageData?: unknown };
  g.ImageData ??= class {};
});
const h = vi.hoisted(() => ({ client: null as unknown }));
vi.mock('$lib/session/staff', () => ({ browserStaffClient: () => h.client }));
vi.mock('$app/environment', () => ({ browser: true, dev: false, building: false, version: 't' }));
vi.mock('$app/navigation', () => ({ goto: vi.fn(), beforeNavigate: vi.fn() }));
vi.mock('$app/state', () => ({
  page: {
    url: new URL('https://app.test/cafe/brew/menu/items/i1/edit'),
    params: {},
    state: {},
    data: { context: { business: { type: 'cafe' } } },
  },
}));
import { createQueryClient, createStaffClient, type CatalogItem } from '@ocopus/client-core';
import QueryHarness from '$lib/returns/test/QueryHarness.svelte';
import type { CatalogPage } from '../access';
import RecipeEditor from './RecipeEditor.svelte';

/**
 * CQ-27 (CE-11): a café owner links Milk to a Cappuccino. The picked
 * ingredient shows once (the search box clears), and the food cost follows
 * the quantity as it is typed instead of reading ₹0 until saved.
 */

let app: Record<string, unknown> | null = null;
afterEach(() => {
  if (app) unmount(app);
  app = null;
  document.body.innerHTML = '';
});

const json = (body: unknown) =>
  new Response(JSON.stringify(body), {
    status: 200,
    headers: { 'content-type': 'application/json' },
  });

const milk = {
  id: 'milk',
  name: 'Milk',
  sku: null,
  barcode: null,
  barcodeFormat: null,
  category: 'dairy',
  kind: 'raw',
  baseUnit: 'ml',
  displayUnit: 'l',
  units: [],
  stockBase: '20000.000',
  parBase: '0.000',
  status: 'in_stock',
  yieldPct: '100.00',
  tolerancePct: null,
  toleranceAbsBase: null,
  trackStock: true,
  gatesAvailability: false,
  restockOnReturn: false,
  trackExpiry: false,
  expiryDate: null,
  isActive: true,
  lastCountedAt: null,
  coverState: 'none',
  dailyUsageBase: null,
  daysLeft: null,
  avgCostBase: '0.060000',
  createdAt: '2026-11-01T00:00:00.000Z',
  updatedAt: '2026-11-01T00:00:00.000Z',
};

const catalog = {
  businessId: 'b1',
  businessName: 'Brew',
  businessType: 'cafe',
  tenant: '/cafe/brew',
  base: '/cafe/brew/menu',
  currency: 'INR',
  access: { editItems: true },
  stock: { editRecipes: true, seeCost: true },
} as unknown as CatalogPage;

const item = {
  id: 'i1',
  name: 'Cappuccino',
  price: '120',
  modifiers: { sizes: [], addOns: [], spiceLevels: [], removals: [] },
} as unknown as CatalogItem;

async function render() {
  const fetch = vi.fn(async (req: Request) => {
    const path = new URL(req.url).pathname;
    if (path.endsWith('/menu/items/i1/recipe')) {
      return json({
        menuItemId: 'i1',
        base: null,
        options: [],
        stopWhenOut: true,
        needsReview: false,
        costing: {
          price: '120.00',
          foodCost: '0.00',
          foodCostPct: '0.0',
          margin: '120.00',
          targetPct: 30,
          high: false,
          source: 'none',
          options: [],
        },
      });
    }
    if (path.endsWith('/inventory')) return json({ items: [milk], total: 1 });
    return json({});
  }) as unknown as typeof globalThis.fetch;
  h.client = createStaffClient({ baseUrl: 'https://api.test', fetch });
  const target = document.createElement('main');
  document.body.append(target);
  app = mount(QueryHarness, {
    target,
    props: {
      client: createQueryClient(),
      component: RecipeEditor as never,
      props: { catalog, item },
    },
  });
  flushSync();
  await vi.waitFor(() => expect(target.querySelector('[role="combobox"]')).not.toBeNull());
  return target;
}

function typeInto(input: HTMLInputElement, value: string) {
  input.focus();
  input.value = value;
  input.dispatchEvent(new Event('input', { bubbles: true }));
  flushSync();
}
const key = (input: HTMLElement, k: string) => {
  input.dispatchEvent(new KeyboardEvent('keydown', { key: k, bubbles: true }));
  flushSync();
};

const text = (el: Element) => el.textContent?.replace(/\s+/g, ' ') ?? '';

describe('RecipeEditor live food cost (CE-11)', () => {
  it('adds Milk once and costs it as the quantity is typed, before saving', async () => {
    const el = await render();
    const search = el.querySelector<HTMLInputElement>('[role="combobox"]')!;
    key(search, 'm'); // any key opens the list, as a keyboard user's first letter does
    typeInto(search, 'Mil');
    await vi.waitFor(() => expect(document.querySelector('[role="option"]')).not.toBeNull());
    key(search, 'ArrowDown');
    await vi.waitFor(() => expect(document.querySelector('[data-highlighted]')).not.toBeNull());
    key(search, 'Enter');
    await tick();

    // The row names Milk; the search box below it is empty again (not a second "Milk").
    await vi.waitFor(() => expect(search.value).toBe(''));
    const qty = el.querySelector<HTMLInputElement>('input[inputmode="decimal"]')!;
    expect(qty).not.toBeNull();

    typeInto(qty, '150');
    await tick();
    // 150 ml × ₹0.06 = ₹9.00, 7.5 % of ₹120, margin ₹111.
    await vi.waitFor(() => expect(text(el)).toMatch(/₹9\.00/));
    expect(text(el)).toMatch(/7\.5/);
    expect(text(el)).toMatch(/₹111\.00/);
    expect(text(el)).not.toMatch(/Save to update the cost/);

    const result = await axe.run(el, {
      rules: { 'color-contrast': { enabled: false }, region: { enabled: false } },
    });
    expect(
      result.violations.filter((v) => v.impact === 'serious' || v.impact === 'critical'),
    ).toEqual([]);
  });
});
