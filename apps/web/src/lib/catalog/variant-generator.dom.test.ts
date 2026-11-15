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
import { createQueryClient, createStaffClient, type CatalogItem } from '@ocopus/client-core';
import QueryHarness from '$lib/returns/test/QueryHarness.svelte';
import type { CatalogAccess, CatalogPage } from './access';
import { brandCatalogHost } from './host';
import VariantGenerator from './VariantGenerator.svelte';

/**
 * CQ-29 (VE-13): the SKU pattern hint names a token for every axis with a
 * name (values typed or not) with a one-line example, and the generator
 * previews SKUs that would clash (two combinations, or a code another
 * product of the catalog has) before a round trip.
 */

let app: Record<string, unknown> | null = null;
afterEach(() => {
  if (app) unmount(app);
  app = null;
  document.body.innerHTML = '';
});

const catalog: CatalogPage = {
  businessId: 'fr1',
  businessName: 'Mehta Fashions',
  businessType: 'retail',
  tenant: '/franchise/mehta',
  base: '/franchise/mehta/catalog',
  currency: 'INR',
  access: { editItems: true } as CatalogAccess,
  stock: null,
};

const kurti = (over: Partial<CatalogItem> = {}): CatalogItem =>
  ({
    id: 'k1',
    name: 'Festive kurti',
    price: '1899',
    categoryId: 'c1',
    styleCode: 'MFFK01',
    sku: null,
    barcode: null,
    variantAxes: [],
    variants: [],
    version: 1,
    ...over,
  }) as unknown as CatalogItem;

async function render(known: readonly CatalogItem[] = []) {
  const fetch = vi.fn(
    async () =>
      new Response('{}', { status: 200, headers: { 'content-type': 'application/json' } }),
  ) as unknown as typeof globalThis.fetch;
  h.client = createStaffClient({ baseUrl: 'https://api.test', fetch });
  const queryClient = createQueryClient();
  const host = brandCatalogHost(
    h.client as never,
    queryClient,
    { id: 'fr1', slug: 'mehta', currency: 'INR' },
    () => known,
  );
  const target = document.createElement('main');
  document.body.append(target);
  app = mount(QueryHarness, {
    target,
    props: {
      client: queryClient,
      component: VariantGenerator as never,
      props: { catalog, item: kurti(), host },
    },
  });
  flushSync();
  await tick();
  return target;
}

const text = (el: Element | null) => el?.textContent?.replace(/\s+/g, ' ').trim() ?? '';
const labelled = (el: Element, name: string) => {
  const label = [...el.querySelectorAll('label')].find((l) => text(l) === name);
  if (!label) throw new Error(`no label "${name}"`);
  return el.querySelector<HTMLInputElement>(`#${CSS.escape(label.htmlFor)}`)!;
};
function type(input: HTMLInputElement, value: string) {
  input.value = value;
  input.dispatchEvent(new Event('input', { bubbles: true }));
  flushSync();
}

describe('VariantGenerator tokens and SKU preview (CQ-29)', () => {
  it('lists a token for every named axis before any value is typed, with an example', async () => {
    const el = await render();
    expect(text(el)).toContain('Tokens: {style}, {colour}, {size}.');
    expect(text(el.querySelector('[data-sku-pattern-example]'))).toBe(
      'Example: {style}-{colour}-{size} gives each Colour × Size its own SKU.',
    );
    expect(el.querySelector('[data-sku-clashes]')).toBeNull();
  });

  it('previews two variants sharing a SKU (the VE-13 pattern) and a SKU another product has', async () => {
    const el = await render([
      kurti({ id: 'other', name: 'Kurti copy', styleCode: null, sku: 'MFFK01-GREEN' } as never),
    ]);
    type(labelled(el, 'Values of Colour'), 'Red, Green');
    type(labelled(el, 'Values of Size'), 'S, M');
    type(labelled(el, 'SKU pattern'), '{style}');
    expect(text(el.querySelector('[data-sku-clashes]'))).toBe(
      'MFFK01 would go to both Red / S and Red / M. Add the missing token to the pattern.',
    );
    type(labelled(el, 'SKU pattern'), '{style}-{colour}');
    expect(text(el.querySelector('[data-sku-clashes]'))).toContain(
      'MFFK01-RED would go to both Red / S and Red / M.',
    );
    expect(text(el.querySelector('[data-sku-clashes]'))).toContain(
      'MFFK01-GREEN is already on Kurti copy.',
    );
    type(labelled(el, 'SKU pattern'), '{style}-{colour}-{size}');
    expect(el.querySelector('[data-sku-clashes]')).toBeNull();
  });

  it('has no axe violations with a clash showing', async () => {
    const el = await render();
    type(labelled(el, 'Values of Colour'), 'Red');
    type(labelled(el, 'Values of Size'), 'S, M');
    type(labelled(el, 'SKU pattern'), '{style}');
    expect(el.querySelector('[data-sku-clashes]')).not.toBeNull();
    const result = await axe.run(el, { rules: { region: { enabled: false } } });
    expect(result.violations.map((v) => v.id)).toEqual([]);
  });
});
