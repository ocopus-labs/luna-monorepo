// @vitest-environment jsdom
import axe from 'axe-core';
import { flushSync, mount, tick, unmount } from 'svelte';
import { afterEach, describe, expect, it, vi } from 'vitest';
vi.hoisted(() => {
  const g = globalThis as { ImageData?: unknown };
  g.ImageData ??= class {};
});
const h = vi.hoisted(() => ({ client: null as unknown, type: 'restaurant' }));
vi.mock('$lib/session/staff', () => ({ browserStaffClient: () => h.client }));
vi.mock('$app/navigation', () => ({
  goto: vi.fn(),
  beforeNavigate: vi.fn(),
}));
vi.mock('$app/state', () => ({
  page: {
    url: new URL('https://app.test/restaurant/spice/menu/items/i1/edit'),
    params: {},
    state: {},
    get data() {
      return { context: { business: { type: h.type } } };
    },
  },
}));
import {
  createQueryClient,
  createStaffClient,
  emptyItemDraft,
  itemDraft,
  type CatalogItem,
} from '@ocopus/client-core';
import { menuItemDraftSchema, type MenuItemDraft } from '@ocopus/validation';
import QueryHarness from '$lib/returns/test/QueryHarness.svelte';
import type { CatalogAccess, CatalogPage } from './access';
import { DraftForm } from './form.svelte';
import { brandCatalogHost } from './host';
import ItemEditor from './ItemEditor.svelte';

/**
 * CQ-17b: the item editor speaks the business's language. A dish has no
 * sizes × colours grid (or its EAN-13 generator) unless it already has
 * variants; the price hint follows whether prices include GST; a brand
 * item says each outlet's own GST rate applies.
 */

let app: Record<string, unknown> | null = null;
afterEach(() => {
  if (app) unmount(app);
  app = null;
  document.body.innerHTML = '';
});

const page = (type: string): CatalogPage => ({
  businessId: 'b1',
  businessName: 'Spice',
  businessType: type,
  tenant: `/${type}/spice`,
  base: `/${type}/spice/menu`,
  currency: 'INR',
  access: { editItems: true } as CatalogAccess,
  stock: null,
});

const dish = (over: Partial<CatalogItem> = {}): CatalogItem => ({
  id: 'i1',
  name: 'Butter chicken',
  description: null,
  price: '380',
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

const variant = {
  id: 'v1',
  values: { size: 'Half' },
  label: 'Half',
  sku: null,
  barcode: null,
  barcodeFormat: null,
  price: null,
  mrp: null,
  isAvailable: true,
  sortOrder: 0,
} as unknown as CatalogItem['variants'][number];

interface Opts {
  type?: string;
  item?: CatalogItem | null;
  pricesIncludeTax?: boolean | null;
  brand?: boolean;
  taxRegime?: string | null;
}

async function render({
  type = 'restaurant',
  item = dish(),
  pricesIncludeTax,
  brand,
  taxRegime,
}: Opts) {
  h.type = type;
  const fetch = vi.fn(
    async () =>
      new Response(JSON.stringify({ items: [], total: 0 }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      }),
  ) as unknown as typeof globalThis.fetch;
  h.client = createStaffClient({ baseUrl: 'https://api.test', fetch });
  const queryClient = createQueryClient();
  const catalog = brand ? { ...page(type), businessType: undefined } : page(type);
  const form = item
    ? new DraftForm<MenuItemDraft>(itemDraft(item), menuItemDraftSchema({ itemId: item.id }))
    : new DraftForm<MenuItemDraft>(emptyItemDraft('c1'), menuItemDraftSchema());
  const props: Record<string, unknown> = {
    catalog,
    form,
    item,
    categories: [{ id: 'c1', name: 'Mains', description: null, isActive: true, sortOrder: 0 }],
    modifierGroups: null,
    defaultTaxRate: brand ? null : 5,
    ...(pricesIncludeTax !== undefined && { pricesIncludeTax }),
    ...(taxRegime !== undefined && { taxRegime }),
    ...(brand && {
      host: brandCatalogHost(h.client as never, queryClient, {
        id: 'fr1',
        slug: 'trendz',
        currency: 'INR',
      }),
    }),
  };
  const target = document.createElement('main');
  document.body.append(target);
  app = mount(QueryHarness, {
    target,
    props: { client: queryClient, component: ItemEditor as never, props },
  });
  flushSync();
  await tick();
  return target;
}

const text = (el: Element) => el.textContent?.replace(/\s+/g, ' ') ?? '';
const priceHint = (el: Element) =>
  text(
    el.querySelector('[data-field="price"]')!.querySelector('[data-slot="field-description"]') ??
      el.querySelector('[data-field="price"]')!,
  );

describe('ItemEditor words by vertical (CQ-17b)', () => {
  it('a dish without variants has no sizes × colours grid or EAN-13 generator', async () => {
    const el = await render({ type: 'restaurant' });
    expect(el.querySelector('#item-variants')).toBeNull();
    expect(text(el)).not.toMatch(/EAN-13/);
  });

  it('a dish that already has variants keeps them on screen (nothing hidden)', async () => {
    const el = await render({
      type: 'restaurant',
      item: dish({ variantAxes: [{ key: 'size', label: 'Size' }] as never, variants: [variant] }),
    });
    expect(el.querySelector('#item-variants')).not.toBeNull();
  });

  it('a shop item shows the variants section', async () => {
    const el = await render({ type: 'retail', item: dish({ name: 'Kurta' }) });
    expect(el.querySelector('#item-variants')).not.toBeNull();
  });

  it('prices that include GST say so; exclusive prices say before tax', async () => {
    let el = await render({ pricesIncludeTax: true });
    expect(priceHint(el)).toMatch(/Includes GST/);
    expect(priceHint(el)).not.toMatch(/Before tax/);
    unmount(app!);
    app = null;
    document.body.innerHTML = '';
    el = await render({ pricesIncludeTax: false });
    expect(priceHint(el)).toMatch(/Before tax/);
  });

  it('tax off (unknown convention) claims neither', async () => {
    const el = await render({ pricesIncludeTax: null });
    expect(priceHint(el)).not.toMatch(/Before tax|Includes GST/);
  });

  it('a brand item says each outlet’s own GST rate applies, never "No GST yet"', async () => {
    const el = await render({ type: 'retail', brand: true, pricesIncludeTax: true, item: dish() });
    expect(text(el)).toMatch(/Each outlet’s own GST rate applies/);
    expect(text(el)).not.toMatch(/No GST yet/);
    expect(priceHint(el)).toMatch(/Includes GST/);
  });

  it('a brand with no outlet yet says the first outlet decides', async () => {
    const el = await render({ type: 'retail', brand: true, pricesIncludeTax: null, item: dish() });
    expect(priceHint(el)).toMatch(/first outlet/);
  });

  // CQ-18: GST 2.0 removed 12% and 28%; a saved one stays as stored, flagged.
  it('an item saved at a retired GST rate keeps it and is flagged for review', async () => {
    const el = await render({
      type: 'retail',
      taxRegime: 'gst_india',
      item: dish({ name: 'Kurta', customTaxRate: 12 }),
    });
    const field = el.querySelector('[data-field="customTaxRate"]')!;
    expect((field.querySelector('input') as HTMLInputElement).value).toBe('12');
    const note = field.querySelector('[data-testid="gst-rate-retired"]');
    expect(note?.textContent).toMatch(/12% is no longer a GST rate/);
  });

  it('a current GST rate, or none, shows the usual hint', async () => {
    for (const customTaxRate of [18, null]) {
      const el = await render({
        type: 'retail',
        taxRegime: 'gst_india',
        item: dish({ name: 'Kurta', customTaxRate }),
      });
      expect(el.querySelector('[data-testid="gst-rate-retired"]')).toBeNull();
      unmount(app!);
      app = null;
      document.body.innerHTML = '';
    }
  });

  it('has no axe violations (restaurant dish)', async () => {
    const el = await render({ type: 'restaurant' });
    const result = await axe.run(el, { rules: { region: { enabled: false } } });
    expect(result.violations.map((v) => v.id)).toEqual([]);
  });
});
