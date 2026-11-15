// @vitest-environment jsdom
import axe from 'axe-core';
import { flushSync, mount, tick, unmount } from 'svelte';
import { afterEach, describe, expect, it, vi } from 'vitest';
vi.hoisted(() => {
  const g = globalThis as { ImageData?: unknown };
  g.ImageData ??= class {};
});
vi.mock('$app/environment', () => ({ browser: true, dev: false, building: false, version: 't' }));
vi.mock('$app/navigation', () => ({ goto: vi.fn(), beforeNavigate: vi.fn() }));
vi.mock('$app/state', () => ({
  page: {
    url: new URL('https://app.test/retail/mehta/inventory/purchase-orders/p1/edit'),
    params: {},
    state: {},
    data: { context: { business: { type: 'retail' } } },
  },
}));
import { createQueryClient, createStaffClient, type PurchaseOrder } from '@ocopus/client-core';
import QueryHarness from '$lib/returns/test/QueryHarness.svelte';
import type { InventoryAccess, InventoryPage } from './access';
import PoForm from './PoForm.svelte';
import { groupPoLines, splitVariantLabel } from './po-groups';
import { poMoneyFacts } from './purchasing';

/**
 * CQ-21: the PO form folds a style's sizes and colours into one block with
 * one HSN + GST (V-33), and the order total is shown once, exactly (V-32).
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

const poPage: InventoryPage = {
  businessId: 'b1',
  businessName: 'Mehta Fashions',
  tenant: '/retail/mehta',
  timezone: 'Asia/Kolkata',
  currency: 'INR',
  role: 'BUSINESS_OWNER',
  businessType: 'retail',
};

const variantLine = (id: string, label: string, qty: string) => ({
  id,
  inventoryItemId: `inv-${id}`,
  catalogItemId: 'kurta',
  variantId: `v-${id}`,
  name: label,
  description: label,
  baseUnit: 'pc',
  displayUnit: 'pc',
  quantity: qty,
  unit: 'pc',
  unitPrice: '720',
  hsnCode: '620520',
  gstRate: '5',
});

const draft = {
  id: 'p1',
  supplier: null,
  orderDate: '2026-11-14',
  expectedDate: null,
  notes: null,
  lines: [
    variantLine('a', 'Cotton kurta · M / White', '10'),
    variantLine('b', 'Cotton kurta · L / White', '12'),
    variantLine('c', 'Cotton kurta · XL / White', '6'),
  ],
} as unknown as PurchaseOrder;

async function renderForm() {
  const fetch = vi.fn(async () =>
    json({ items: [], total: 0, suppliers: [] }),
  ) as unknown as typeof globalThis.fetch;
  const client = createStaffClient({ baseUrl: 'https://api.test', fetch });
  const target = document.createElement('main');
  document.body.append(target);
  app = mount(QueryHarness, {
    target,
    props: {
      client: createQueryClient(),
      component: PoForm as never,
      props: {
        page: poPage,
        access: { manage: true, managePurchasing: true, seeCost: true } as InventoryAccess,
        client,
        draft,
      },
    },
  });
  for (let i = 0; i < 10; i++) {
    await new Promise((r) => setTimeout(r, 0));
    flushSync();
  }
  await tick();
  return target;
}

const hsnInputs = (el: HTMLElement) =>
  [...el.querySelectorAll('input')].filter((i) => i.value === '620520');

describe('PO form: a style folds into one block (CQ-21 V-33)', () => {
  it('shows one block with one HSN and GST, sizes closed until asked', async () => {
    const el = await renderForm();
    const blocks = el.querySelectorAll('[data-po-style]');
    expect(blocks).toHaveLength(1);
    const block = blocks[0] as HTMLElement;
    expect(block.textContent).toContain('Cotton kurta');
    expect(block.textContent).toContain('3 sizes and colours');
    // One HSN field for the style, not one per size.
    expect(hsnInputs(el)).toHaveLength(1);
    // Closed: no size rows (no quantity inputs) yet.
    expect(el.querySelector('#po-style-kurta')).toBeNull();
    const toggle = [...block.querySelectorAll('button')].find((b) =>
      /Show sizes \(3\)/.test(b.textContent ?? ''),
    )!;
    expect(toggle.getAttribute('aria-expanded')).toBe('false');

    toggle.click();
    flushSync();
    const rows = el.querySelectorAll('#po-style-kurta > li');
    expect(rows).toHaveLength(3);
    expect([...rows].map((r) => r.textContent)).toEqual([
      expect.stringContaining('M / White'),
      expect.stringContaining('L / White'),
      expect.stringContaining('XL / White'),
    ]);
    // Still one HSN field: the size rows don't repeat it.
    expect(hsnInputs(el)).toHaveLength(1);
    expect(toggle.getAttribute('aria-expanded')).toBe('true');
  });

  it('is axe clean, open and closed', async () => {
    const el = await renderForm();
    const run = async () =>
      (await axe.run(el, { rules: { region: { enabled: false } } })).violations.map((v) => v.id);
    expect(await run()).toEqual([]);
    const toggle = [...el.querySelectorAll('[data-po-style] button')].find((b) =>
      /Show sizes/.test(b.textContent ?? ''),
    ) as HTMLElement;
    toggle.click();
    flushSync();
    expect(await run()).toEqual([]);
  });
});

describe('groupPoLines', () => {
  const l = (key: string, catalogItemId: string | null, label: string) => ({
    key,
    item: { name: label },
    ...(catalogItemId ? { variant: { catalogItemId, variantId: key, label } } : {}),
    hsn: '',
    gst: '',
  });

  it('folds two or more variant lines of one product; keeps first-seen order', () => {
    const entries = groupPoLines([
      l('1', 'kurta', 'Kurta · M / Red'),
      l('2', null, 'Thread'),
      l('3', 'kurta', 'Kurta · L / Red'),
      l('4', 'saree', 'Saree · Free / Blue'),
    ]);
    expect(entries.map((e) => (e.kind === 'style' ? `style:${e.name}` : e.line.key))).toEqual([
      'style:Kurta',
      '2',
      '4',
    ]);
    const style = entries[0]!;
    expect(style.kind === 'style' && style.items.map((x) => [x.index, x.variantLabel])).toEqual([
      [0, 'M / Red'],
      [2, 'L / Red'],
    ]);
  });

  it('splits only at the last " · "', () => {
    expect(splitVariantLabel('Kurta · Festive · M / Red')).toEqual({
      name: 'Kurta · Festive',
      variant: 'M / Red',
    });
    expect(splitVariantLabel('Plain')).toEqual({ name: 'Plain', variant: 'Plain' });
  });
});

describe('PO total shown once (CQ-21 V-32)', () => {
  it('is the exact amount, with no compact twin', () => {
    const facts = poMoneyFacts(
      {
        totalAmount: '57361.50',
        taxableAmount: '54630.00',
        supplyType: 'intra',
        cgstAmount: '1365.75',
        sgstAmount: '1365.75',
        igstAmount: '0',
        supplier: { taxId: null },
        lines: [{ gstRate: '5' }],
        receipts: [],
        receivedValue: null,
      } as unknown as PurchaseOrder,
      'INR',
    );
    expect(facts).toHaveLength(1);
    expect(facts[0]).toMatchObject({ id: 'total', value: '₹57,361.50' });
    expect(facts[0]).not.toHaveProperty('exact');
    expect(facts[0]!.sub).toContain('₹54,630.00');
  });
});
