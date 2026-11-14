// @vitest-environment jsdom
import axe from 'axe-core';
import { flushSync, mount, unmount } from 'svelte';
import { afterEach, describe, expect, it } from 'vitest';
import TaxSlabHint from './TaxSlabHint.svelte';

/**
 * CQ-6A (V-6): the product page said 5% while the till charged 18%. The tax
 * field now names the apparel slab, and warns (PD-11) when a GST-inclusive
 * price sits in (₹2,625, ₹2,950], where the higher rate applies by design.
 */

let app: Record<string, unknown> | null = null;
afterEach(() => {
  if (app) unmount(app);
  app = null;
  document.body.innerHTML = '';
});

const NOW = new Date('2026-11-14T06:00:00.000Z');

function open(
  props: Partial<{ hsn: string; regime: string | null; price: string; pricesIncludeTax: boolean }>,
) {
  app = mount(TaxSlabHint, {
    target: document.body,
    props: {
      hsn: '620442',
      regime: 'gst_india',
      price: '2799',
      pricesIncludeTax: true,
      now: NOW,
      ...props,
    },
  });
  flushSync();
}

const slab = () => document.querySelector('[data-tax-slab]')?.textContent?.trim() ?? null;
const band = () => document.querySelector('[data-tax-slab-band]')?.textContent?.trim() ?? null;

describe('TaxSlabHint', () => {
  it('names the slab for an apparel HSN', () => {
    open({ price: '999' });
    expect(slab()).toContain('5% up to ₹2,500 a piece, 18% above');
    expect(band()).toBeNull();
  });

  it('warns when a GST-inclusive price sits in the ₹2,625–₹2,950 band', async () => {
    open({ price: '2,799' });
    expect(band()).toContain('At ₹2,799 including GST this piece is charged 18%');
    expect(band()).toContain('between ₹2,625 and ₹2,950');
    const result = await axe.run(document.body, { rules: { region: { enabled: false } } });
    expect(result.violations).toEqual([]);
  });

  it('no warning at the band edges, or when prices exclude GST', () => {
    for (const price of ['2625', '2951']) {
      open({ price });
      expect(band()).toBeNull();
      unmount(app!);
      app = null;
    }
    open({ price: '2799', pricesIncludeTax: false });
    expect(slab()).not.toBeNull();
    expect(band()).toBeNull();
  });

  it('nothing for an HSN with no slab, no HSN, or tax off', () => {
    for (const props of [{ hsn: '2106' }, { hsn: '' }, { regime: null }]) {
      open(props);
      expect(document.body.textContent?.trim()).toBe('');
      unmount(app!);
      app = null;
    }
  });
});
