// @vitest-environment jsdom
import { flushSync, mount, tick, unmount } from 'svelte';
import { afterEach, describe, expect, it, vi } from 'vitest';
vi.hoisted(() => {
  const g = globalThis as { ImageData?: unknown };
  g.ImageData ??= class {};
});
const h = vi.hoisted(() => ({
  client: null as unknown,
  url: new URL('https://app.test/'),
  state: {} as Record<string, unknown>,
  goto: null as unknown as ReturnType<typeof import('vitest').vi.fn>,
}));
vi.mock('$lib/session/staff', () => ({ browserStaffClient: () => h.client }));
vi.mock('$lib/env', () => ({
  publicEnv: () => ({ PUBLIC_APP_NAME: 'Luna', PUBLIC_API_BASE: '' }),
}));
vi.mock('$app/navigation', async () => {
  const { vi: v } = await import('vitest');
  h.goto = v.fn(async () => {});
  return { goto: h.goto, beforeNavigate: v.fn() };
});
vi.mock('$app/state', () => ({
  page: {
    get url() {
      return h.url;
    },
    params: {},
    get state() {
      return h.state;
    },
    get data() {
      return { context: { business: { type: 'retail' } } };
    },
  },
}));
import {
  brandCatalogKeys,
  createQueryClient,
  createStaffClient,
  emptyItemDraft,
  type BrandCatalog,
  type BrandSummary,
  type CatalogItem,
} from '@ocopus/client-core';
import { menuItemDraftSchema, type MenuItemDraft } from '@ocopus/validation';
import QueryHarness from '$lib/returns/test/QueryHarness.svelte';
import BrandItemEditorPage from '$lib/hq/BrandItemEditorPage.svelte';
import type { CatalogAccess, CatalogPage } from './access';
import { DraftForm } from './form.svelte';
import { brandCatalogHost } from './host';
import ItemEditor from './ItemEditor.svelte';

/**
 * F-13: what a new item's save couldn't finish reaches the item's page in
 * history state, never the query string. A crafted
 * `…/items/i1?variants=<anything>` link shows nothing; the editor's own
 * navigation still shows the notice, on the brand page as on the outlet's.
 */

let app: Record<string, unknown> | null = null;
afterEach(() => {
  if (app) unmount(app);
  app = null;
  document.body.innerHTML = '';
  h.url = new URL('https://app.test/');
  h.state = {};
});

const kurta = (over: Partial<CatalogItem> = {}): CatalogItem => ({
  id: 'i1',
  name: 'Kurta',
  description: null,
  price: '1200',
  image: null,
  categoryId: 'c1',
  isAvailable: true,
  isVegetarian: false,
  isVegan: false,
  isGlutenFree: false,
  isCombo: false,
  comboComponents: [],
  preparationTime: null,
  requiresKitchen: null,
  sortOrder: 0,
  modifiers: { sizes: [], addOns: [], spiceLevels: [], removals: [] },
  modifierGroupIds: [],
  taxCode: null,
  taxCategory: null,
  customTaxRate: null,
  barcode: null,
  barcodeFormat: null,
  foodCost: null,
  mrp: null,
  sku: null,
  variantAxes: [],
  variants: [],
  updatedAt: null,
  version: 1,
  ...over,
});

const brand: BrandSummary = {
  id: 'fr1',
  name: 'Trendz',
  slug: 'trendz',
  status: 'active',
  logo: null,
  incomplete: false,
  role: 'franchise_owner',
  outlets: 2,
  ownerId: 'u1',
};

const categories = [{ id: 'c1', name: 'Ethnic', description: null, isActive: true, sortOrder: 0 }];

function newClient() {
  const fetch = vi.fn(
    async () =>
      new Response(JSON.stringify({ items: [], total: 0 }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      }),
  ) as unknown as typeof globalThis.fetch;
  h.client = createStaffClient({ baseUrl: 'https://api.test', fetch });
}

async function renderBrandPage() {
  newClient();
  const queryClient = createQueryClient();
  const loaded: BrandCatalog = {
    catalog: {
      id: 'cat1',
      currency: 'INR',
      pricePolicy: 'free',
      priceBandPct: null,
      lockedFields: [],
    },
    pricesIncludeTax: true,
    categories: categories as unknown as BrandCatalog['categories'],
    items: [kurta()],
  };
  queryClient.setQueryData(brandCatalogKeys.all('fr1'), loaded);
  const target = document.createElement('main');
  document.body.append(target);
  app = mount(QueryHarness, {
    target,
    props: {
      client: queryClient,
      component: BrandItemEditorPage as never,
      props: {
        brand,
        coverage: { covered: 2, grace: 0, uncovered: 0, writable: true },
        itemId: 'i1',
      },
    },
  });
  flushSync();
  await tick();
  return target;
}

const text = (el: Element) => el.textContent?.replace(/\s+/g, ' ') ?? '';
const CRAFTED = 'Your account is locked. Call +91 99999 00000 to unlock it.';

describe('item page notices (F-13)', () => {
  it('a crafted ?variants= / ?recipe= / ?dropped= link shows no alert on the brand item page', async () => {
    h.url = new URL(
      `https://app.test/franchise/trendz/catalog/items/i1?variants=${encodeURIComponent(CRAFTED)}` +
        `&recipe=${encodeURIComponent(CRAFTED)}&dropped=${encodeURIComponent(CRAFTED)}`,
    );
    const el = await renderBrandPage();
    expect(text(el)).toContain('Kurta');
    expect(text(el)).not.toContain('locked');
    expect(el.querySelector('[role="alert"]')).toBeNull();
  });

  it('the editor’s own notice (history state) shows on the brand item page', async () => {
    h.url = new URL('https://app.test/franchise/trendz/catalog/items/i1');
    h.state = {
      editorNotices: {
        dropped: ['SKU'],
        recipeUnsaved: null,
        variantsUnsaved: 'The SKU pattern gives MFFK01 to both Red / S and Red / M.',
      },
    };
    const el = await renderBrandPage();
    expect(text(el)).toContain('The SKU pattern gives MFFK01 to both Red / S and Red / M.');
    expect(text(el)).toMatch(/SKU/);
  });

  it('a new item whose save dropped a field moves to a clean URL with the notice in state', async () => {
    newClient();
    const queryClient = createQueryClient();
    const host = {
      ...brandCatalogHost(h.client as never, queryClient, {
        id: 'fr1',
        slug: 'trendz',
        currency: 'INR',
      }),
      // The server kept the item but not its gluten-free flag.
      createItem: vi.fn(async () => kurta({ id: 'new1', name: 'Dal', isGlutenFree: false })),
      settle: vi.fn(async () => {}),
    };
    const form = new DraftForm<MenuItemDraft>(
      { ...emptyItemDraft('c1'), name: 'Dal', price: '120', isGlutenFree: true },
      menuItemDraftSchema(),
    );
    const catalog: CatalogPage = {
      businessId: '',
      businessName: 'Trendz',
      tenant: '/franchise/trendz',
      base: '/franchise/trendz/catalog',
      currency: 'INR',
      access: { editItems: true } as CatalogAccess,
      stock: null,
    };
    const target = document.createElement('main');
    document.body.append(target);
    app = mount(QueryHarness, {
      target,
      props: {
        client: queryClient,
        component: ItemEditor as never,
        props: {
          catalog,
          form,
          item: null,
          host,
          categories,
          modifierGroups: null,
          defaultTaxRate: null,
          pricesIncludeTax: true,
        },
      },
    });
    flushSync();
    await tick();
    target
      .querySelector('form')!
      .dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
    await vi.waitFor(() => expect(h.goto).toHaveBeenCalled());
    const [href, opts] = h.goto.mock.calls.at(-1)! as [string, Record<string, unknown>];
    expect(href).toBe('/franchise/trendz/catalog/items/new1');
    expect(href).not.toContain('?');
    expect(opts).toMatchObject({
      replaceState: true,
      state: {
        editorNotices: { dropped: ['gluten-free'], recipeUnsaved: null, variantsUnsaved: null },
      },
    });
  });
});
