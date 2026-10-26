// @vitest-environment jsdom
import axe from 'axe-core';
import { flushSync, mount, unmount, type Component } from 'svelte';
import { afterEach, describe, expect, it, vi } from 'vitest';
// client-core's root pulls the ESC/POS encoder, which wants a canvas global.
vi.hoisted(() => {
  const g = globalThis as { ImageData?: unknown };
  g.ImageData ??= class {};
});
import type { CatalogItem, SchemeView } from '@ocopus/client-core';
import OfferReportView from './OfferReportView.svelte';
import TargetPicker from './TargetPicker.svelte';
import {
  appliesToText,
  itemOptions,
  labelOptions,
  picksOf,
  targetOf,
  variantLabel,
} from './targets';

/**
 * RX-22: the scheme pickers (items, styles, variants, categories), the
 * offers report's table, and the target helpers both editors share. No axe
 * violations.
 */

let app: Record<string, unknown> | null = null;
afterEach(() => {
  if (app) unmount(app);
  app = null;
  document.body.innerHTML = '';
});

function render<P extends Record<string, unknown>>(C: Component<P>, props: P): HTMLElement {
  const target = document.createElement('main');
  document.body.appendChild(target);
  app = mount(C, { target, props });
  flushSync();
  return target;
}

async function noAxeViolations(root: HTMLElement) {
  const result = await axe.run(root, { rules: { 'color-contrast': { enabled: false } } });
  expect(result.violations.map((v) => `${v.id}: ${v.help}`)).toEqual([]);
}

const jacket = {
  id: 'i-jkt',
  name: 'Denim jacket',
  styleCode: 'DJ-24',
  sku: null,
  variantAxes: [
    { key: 'size', label: 'Size' },
    { key: 'colour', label: 'Colour' },
  ],
  variants: [
    { id: 'v-m', values: { colour: 'Indigo', size: 'M' }, sku: 'DJ-IND-M' },
    { id: 'v-l', values: { colour: 'Indigo', size: 'L' }, sku: null },
  ],
} as unknown as CatalogItem;

describe('targets', () => {
  it('lists a style, then its variants named by the axes in order', () => {
    expect(variantLabel(jacket, { colour: 'Indigo', size: 'M' })).toBe('Denim jacket · M / Indigo');
    const opts = itemOptions([jacket]);
    expect(opts.map((o) => [o.key, o.label, o.hint])).toEqual([
      ['item:i-jkt', 'Denim jacket', 'DJ-24 · Style · 2 variants'],
      ['variant:v-m', 'Denim jacket · M / Indigo', 'DJ-IND-M'],
      ['variant:v-l', 'Denim jacket · L / Indigo', undefined],
    ]);
  });

  it('round-trips a target through the editor’s scope and picks', () => {
    const t = { menuItemIds: ['i-1'], variantIds: ['v-1'] };
    const { scope, picks } = picksOf(t);
    expect(scope).toBe('items');
    expect(targetOf(scope, picks)).toEqual(t);
    expect(picksOf({ categoryIds: ['c-1'] })).toEqual({
      scope: 'categories',
      picks: ['category:c-1'],
    });
    expect(picksOf(null)).toEqual({ scope: 'all', picks: [] });
    // Only the scope's kind is sent.
    expect(targetOf('categories', ['category:c-1', 'item:i-1'])).toEqual({ categoryIds: ['c-1'] });
    expect(targetOf('all', ['item:i-1'])).toEqual({});
  });

  it('words what a scheme applies to from the server’s names, then the loaded catalog', () => {
    const p = {
      target: { menuItemIds: ['i-1', 'i-2', 'i-3', 'i-4'], variantIds: ['v-9'] },
      targetLabels: [
        { kind: 'item', id: 'i-1', name: 'Tee' },
        { kind: 'item', id: 'i-2', name: 'Kurta' },
      ],
    } as unknown as SchemeView;
    const names = new Map([
      ['item:i-3', 'Shirt'],
      ['item:i-4', 'Jeans'],
      ['variant:v-9', 'Jeans · 32'],
    ]);
    expect(appliesToText(p, names)).toBe('Tee, Kurta, Shirt and 2 more');
    expect(appliesToText({ target: null } as unknown as SchemeView, names)).toBe('Everything');
    expect(labelOptions(p.targetLabels).map((o) => o.key)).toEqual(['item:i-1', 'item:i-2']);
  });
});

describe('TargetPicker', () => {
  it('lists the picks by name (a gone one says so) with a named remove button each', async () => {
    const root = render(TargetPicker as unknown as Component<Record<string, unknown>>, {
      picks: ['item:i-jkt', 'variant:v-m', 'variant:v-gone'],
      options: itemOptions([jacket]),
      label: 'Add an item, style or size',
      listLabel: 'Chosen items, styles and sizes',
      placeholder: 'Search',
    });
    const rows = [...root.querySelectorAll('[data-target-pick]')].map((r) =>
      r.textContent?.replace(/\s+/g, ' ').trim(),
    );
    expect(rows).toEqual([
      'Denim jacket DJ-24 · Style · 2 variants',
      'Denim jacket · M / Indigo DJ-IND-M',
      'No longer in the catalog',
    ]);
    const remove = [...root.querySelectorAll('button')].filter((b) =>
      b.getAttribute('aria-label')?.startsWith('Remove'),
    );
    expect(remove.map((b) => b.getAttribute('aria-label'))).toEqual([
      'Remove Denim jacket',
      'Remove Denim jacket · M / Indigo',
      'Remove No longer in the catalog',
    ]);
    remove[0]!.click();
    flushSync();
    expect(root.querySelectorAll('[data-target-pick]')).toHaveLength(2);
    expect(root.querySelector('input')).not.toBeNull();
    await noAxeViolations(root);
  });

  it('shows its error linked to the field, and a calm failure (with retry) when the catalog didn’t load', async () => {
    const root = render(TargetPicker as unknown as Component<Record<string, unknown>>, {
      picks: [],
      options: [],
      label: 'Add a category',
      listLabel: 'Chosen categories',
      placeholder: 'Search',
      error: 'Choose at least one category.',
    });
    const err = [...root.querySelectorAll('[id]')].find(
      (e) => e.textContent?.trim() === 'Choose at least one category.',
    );
    expect(err).toBeDefined();
    expect(root.querySelector('input')?.getAttribute('aria-describedby')).toContain(err!.id);
    await noAxeViolations(root);
    unmount(app!);
    app = null;
    const onRetry = vi.fn();
    const failed = render(TargetPicker as unknown as Component<Record<string, unknown>>, {
      picks: [],
      options: [],
      label: 'Add a category',
      listLabel: 'Chosen categories',
      placeholder: 'Search',
      status: 'error',
      onRetry,
    });
    expect(failed.textContent).toContain('Couldn’t load the catalog');
    expect(failed.querySelector('input')).toBeNull();
    [...failed.querySelectorAll('button')].find((b) => b.textContent?.includes('Retry'))!.click();
    expect(onRetry).toHaveBeenCalledTimes(1);
  });

  it('removing a pick moves focus to the next one', async () => {
    const root = render(TargetPicker as unknown as Component<Record<string, unknown>>, {
      picks: ['item:i-jkt', 'variant:v-m'],
      options: itemOptions([jacket]),
      label: 'Add an item, style or size',
      listLabel: 'Chosen items, styles and sizes',
      placeholder: 'Search',
    });
    const first = root.querySelector<HTMLButtonElement>('[data-target-pick] button')!;
    first.focus();
    first.click();
    await new Promise((r) => setTimeout(r, 0));
    flushSync();
    expect(document.activeElement?.getAttribute('aria-label')).toBe(
      'Remove Denim jacket · M / Indigo',
    );
  });
});

describe('OfferReportView', () => {
  const currencies = [
    {
      currency: 'INR',
      discount: 2496,
      rows: [
        {
          promotionId: 'p-b1g1',
          name: 'Jacket B1G1',
          scope: 'brand' as const,
          bills: 4,
          units: 8,
          discount: 2396,
          sales: 2396,
          outlets: [
            { businessId: 'b-1', name: 'Andheri', bills: 3, units: 6, discount: 1797, sales: 1797 },
            { businessId: 'b-2', name: 'Bandra', bills: 1, units: 2, discount: 599, sales: 599 },
          ],
        },
        {
          promotionId: 'p-own',
          name: 'Own 10%',
          scope: 'outlet' as const,
          bills: 1,
          units: 1,
          discount: 100,
          sales: 900,
        },
      ],
    },
  ];

  it('a row per scheme with its figures; HQ gets each outlet under it and marks outlets’ own', async () => {
    const root = render(OfferReportView as unknown as Component<Record<string, unknown>>, {
      money: true,
      currencies,
      mark: 'outlet',
    });
    expect(
      [...root.querySelectorAll('th[scope="col"], thead th')].map((t) => t.textContent?.trim()),
    ).toEqual(['Offer', 'Bills', 'Units', 'Discount', 'Sales']);
    const b1g1 = root.querySelector('[data-offer-row="p-b1g1"]')!;
    expect(b1g1.querySelector('[data-offer-discount]')?.textContent).toContain('2,396');
    expect(root.querySelectorAll('[data-offer-outlet]')).toHaveLength(2);
    expect(root.querySelector('[data-offer-row="p-own"]')?.textContent).toContain('Outlet’s own');
    expect(root.textContent).toContain('2,496');
    await noAxeViolations(root);
  });

  it('without revenue visibility only counts show', async () => {
    const hidden = currencies.map((c) => ({
      ...c,
      discount: null,
      rows: c.rows.map((r) => ({ ...r, discount: null, sales: null })),
    }));
    const root = render(OfferReportView as unknown as Component<Record<string, unknown>>, {
      money: false,
      currencies: hidden,
      mark: 'brand',
    });
    expect(root.querySelector('[data-offer-discount]')).toBeNull();
    expect(root.textContent).not.toContain('Discount');
    expect(root.querySelector('[data-offer-row="p-b1g1"]')?.textContent).toContain('Brand');
    await noAxeViolations(root);
  });
});

describe('PromotionSheet', () => {
  it('saves with no day ticked (every day) and sends what the picker chose', async () => {
    const { default: PromotionSheet } = await import('./PromotionSheet.svelte');
    const onSubmit = vi.fn(async () => {});
    render(PromotionSheet as unknown as Component<Record<string, unknown>>, {
      open: true,
      promotion: {
        id: 'p-1',
        name: 'Tee B1G1',
        kind: 'buy_x_get_y',
        buyQty: 1,
        getQty: 1,
        target: { menuItemIds: ['i-jkt'] },
        targetLabels: [{ kind: 'item', id: 'i-jkt', name: 'Denim jacket' }],
        scope: 'outlet',
        editable: true,
        active: true,
        version: 1,
        updatedAt: '2026-10-26T00:00:00.000Z',
      },
      currency: 'INR',
      categories: [],
      items: [],
      onSubmit,
      onSaved: () => {},
    });
    await new Promise((r) => setTimeout(r, 0));
    flushSync();
    // The pick is named from the server's label (not in the loaded page).
    expect(document.body.textContent).toContain('Denim jacket');
    const form = document.body.querySelector('form')!;
    form.requestSubmit();
    await new Promise((r) => setTimeout(r, 0));
    flushSync();
    expect(onSubmit).toHaveBeenCalledTimes(1);
    const [body] = onSubmit.mock.calls[0] as unknown as [Record<string, unknown>];
    expect(body).toMatchObject({
      name: 'Tee B1G1',
      kind: 'buy_x_get_y',
      days: [],
      target: { menuItemIds: ['i-jkt'] },
    });
  });
});
