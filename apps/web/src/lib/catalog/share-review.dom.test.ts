// @vitest-environment jsdom
import axe from 'axe-core';
import { flushSync, mount, unmount } from 'svelte';
import { afterEach, describe, expect, it, vi } from 'vitest';
// client-core's root pulls the ESC/POS encoder, which wants a canvas global.
vi.hoisted(() => {
  const g = globalThis as { ImageData?: unknown };
  g.ImageData ??= class {};
});
import type { ShareExclusion, ShareView } from '@ocopus/client-core';
import ShareReview from './ShareReview.svelte';
import { isExcluded, toggleExclusion } from './share';

/**
 * ML-5 "Share with all locations": the review says what the server's
 * preview decided: the brand items it makes, every location item it links
 * (price kept or moved, GST, sizes), the locations left alone and what
 * refuses it; a location's match can be left out; no axe violations.
 */

let app: Record<string, unknown> | null = null;
afterEach(() => {
  if (app) unmount(app);
  app = null;
  document.body.innerHTML = '';
});

const link = (over: Partial<ShareView['links'][number]> = {}): ShareView['links'][number] => ({
  businessId: 'a',
  outletName: 'Mehta Fashions',
  localItemId: 'x',
  localName: 'Cotton kurta',
  brandItemId: 'y',
  brandItemName: 'Cotton kurta',
  matchedBy: 'source',
  codes: [],
  priceBefore: '999',
  priceAfter: '999',
  priceKept: false,
  priceRefused: false,
  taxChanges: false,
  mrpChanges: false,
  taxBefore: '6211||5',
  taxAfter: '6211||5',
  mrpBefore: null,
  mrpAfter: null,
  optionsKept: 0,
  libraryChanges: [],
  libraryRecipesKept: [],
  optionsDropped: [],
  recipesMoved: 2,
  libraryRecipesCopied: 0,
  variantsAdded: 0,
  variantsDropped: 0,
  droppedVariants: [],
  groupsLeft: [],
  groupsDropped: [],
  groupsAdded: [],
  openOrders: 0,
  ...over,
});

const VIEW: ShareView = {
  ok: true,
  brandCatalog: { exists: false, currency: 'INR' },
  items: [
    {
      sourceItemId: 'x',
      brandItemId: 'y',
      name: 'Cotton kurta',
      categoryName: 'Kurtas',
      newCategory: true,
      variants: 3,
      styleCode: 'MFFK01',
      codes: ['MFFK01-M'],
      price: '999',
      available: true,
      taxCode: '6211',
      taxCategory: null,
      taxRate: '5',
      mrp: '1299',
      sizePrices: [
        { label: 'M', price: '999' },
        { label: 'L', price: '1100' },
      ],
      optionPrices: [{ label: 'Gift wrap', price: '50' }],
    },
  ],
  links: [
    link(),
    link({
      businessId: 'b',
      outletName: 'Mehta Fashions 2',
      localItemId: 's',
      matchedBy: 'code',
      priceBefore: '949',
      priceAfter: '949',
      priceKept: true,
      taxChanges: true,
      taxBefore: '6204||12',
      taxAfter: '6211||5',
      mrpChanges: true,
      mrpBefore: '1199',
      mrpAfter: '1299',
      libraryChanges: [
        {
          optionId: 'bg-shot',
          name: 'Extra pocket',
          before: '25',
          after: '35',
          availabilityChanges: false,
        },
      ],
      libraryRecipesCopied: 1,
      optionsKept: 1,
      optionsDropped: ['Name tag'],
      variantsAdded: 1,
      variantsDropped: 1,
      droppedVariants: [{ label: 'XL', price: '1099' }],
      openOrders: 2,
    }),
  ],
  totalLinks: 2,
  summary: {
    links: 2,
    outlets: 2,
    priceKept: 1,
    priceRefused: 0,
    taxChanges: 1,
    mrpChanges: 1,
    optionsDropped: 1,
    libraryChanges: 1,
    variantsDropped: 1,
    openOrders: 2,
    newAt: 1,
  },
  planHash: 'a'.repeat(64),
  outlets: [
    { businessId: 'a', name: 'Mehta Fashions', status: 'linked', reason: null, links: 1 },
    { businessId: 'b', name: 'Mehta Fashions 2', status: 'linked', reason: null, links: 1 },
    {
      businessId: 'f',
      name: 'Franchise Pune',
      status: 'skipped',
      reason: 'console_access',
      links: 0,
    },
    {
      businessId: 'c',
      name: 'Mehta Thane',
      status: 'new_item',
      reason: null,
      links: 0,
    },
  ],
  blockers: [],
  remaining: 0,
};

function render(props: Record<string, unknown>): HTMLElement {
  const target = document.createElement('main');
  document.body.appendChild(target);
  app = mount(ShareReview, { target, props: props as never });
  flushSync();
  return target;
}

async function noAxeViolations(root: HTMLElement) {
  const result = await axe.run(root, { rules: { 'color-contrast': { enabled: false } } });
  expect(result.violations.map((v) => `${v.id}: ${v.help}`)).toEqual([]);
}

describe('ShareReview', () => {
  it('lists the new brand item, both links with their price and the skipped franchisee', async () => {
    const root = render({ view: VIEW, onToggle: () => {} });
    const text = root.textContent ?? '';
    expect(text).toContain('Kurtas (new category)');
    expect(text).toContain('3 sizes');
    expect(text).toContain('This starts the brand catalogue in INR.');
    expect(text).toContain('Same SKU or barcode');
    expect(text).toContain('Keeps its own price');
    expect(text).toContain('1 new sizes here');
    expect(text).toContain('Franchise Pune: the franchisee runs its own catalogue');
    // Review H4 / M2 / M3 / C2 / L1 / H2: whole-plan counts and every change named.
    expect(text).toContain('2 items linked · 1 keep their price · 0 price changes · 1 GST changes');
    // N3: GST and MRP from → to; N1: the shared add-on's price is reported.
    expect(text).toContain('GST changes from HSN 6204, 12% to HSN 6211, 5%');
    expect(text).toMatch(/MRP changes from .*1,199.* to .*1,299/);
    expect(text).toMatch(/not at this item’s old price: Extra pocket .*25.* → .*35/);
    expect(text).toContain('1 add-on stock recipes copied');
    expect(text).toContain('1 option prices kept');
    expect(text).toContain('no longer sold here: Name tag');
    expect(text).toMatch(/Sizes the brand item doesn’t have are removed: XL \(.*1,099/);
    expect(text).toContain('2 open orders have it');
    expect(text).toContain('Goes on sale as a new item at');
    expect(text).toContain('Mehta Thane');
    expect(text).toMatch(/Cotton kurta at .*999.00, HSN 6211, 5%, MRP .*1,299/);
    // R3-2: the copy's sizes and options at their prices.
    expect(text).toMatch(/Sizes: M .*999.00 · L .*1,100.00/);
    expect(text).toMatch(/Options: Gift wrap .*50.00/);
    // The source item can't be left out; the sibling can.
    expect(root.querySelectorAll('[role="checkbox"]')).toHaveLength(1);
    await noAxeViolations(root);
  });

  it('says what refuses it and which price moves under the policy', async () => {
    const root = render({
      view: {
        ...VIEW,
        ok: false,
        links: [link({ priceRefused: true, priceBefore: '949', priceAfter: '999' })],
        blockers: [
          { code: 'code_held_elsewhere', message: '"Kurta" at Franchise Pune has the same code.' },
        ],
      },
    });
    const text = root.textContent ?? '';
    expect(text).toContain('This can’t be shared yet');
    expect(text).toContain('"Kurta" at Franchise Pune has the same code.');
    expect(text).toMatch(/Price changes from .*949.* to .*999/);
    expect(root.querySelectorAll('[role="checkbox"]')).toHaveLength(0);
    await noAxeViolations(root);
  });

  it('leaves a location’s match out and back in', () => {
    let exclude: ShareExclusion[] = [];
    const root = render({
      view: VIEW,
      exclude,
      onToggle: (e: ShareExclusion) => (exclude = toggleExclusion(exclude, e)),
    });
    const box = root.querySelector<HTMLElement>('[role="checkbox"]')!;
    expect(box.getAttribute('aria-label')).toBe('Link Cotton kurta at Mehta Fashions 2');
    box.click();
    flushSync();
    expect(isExcluded(exclude, { businessId: 'b', itemId: 's' })).toBe(true);
    expect(toggleExclusion(exclude, { businessId: 'b', itemId: 's' })).toEqual([]);
  });
});
