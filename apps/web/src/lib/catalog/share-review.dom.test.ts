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
  recipesMoved: 2,
  variantsAdded: 0,
  variantsDropped: 0,
  groupsLeft: [],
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
      variantsAdded: 1,
    }),
  ],
  totalLinks: 2,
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
    expect(text).toContain('GST and HSN become the brand item’s');
    expect(text).toContain('1 new sizes here');
    expect(text).toContain('Franchise Pune: the franchisee runs its own catalogue');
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
