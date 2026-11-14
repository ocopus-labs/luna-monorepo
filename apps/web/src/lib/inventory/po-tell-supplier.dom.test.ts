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
    url: new URL('https://app.test/restaurant/spice/inventory/purchase-orders/new'),
    params: {},
    state: {},
    data: { context: { business: { type: 'restaurant' } } },
  },
}));
import { createQueryClient, createStaffClient } from '@ocopus/client-core';
import QueryHarness from '$lib/returns/test/QueryHarness.svelte';
import type { InventoryAccess, InventoryPage } from './access';
import PoForm from './PoForm.svelte';
import TellSupplier from './TellSupplier.svelte';

/**
 * CQ-17b (RE-7): "Add by size and colour" only when the catalogue has
 * variants, and after a PO is marked sent the "Tell the supplier" step
 * offers WhatsApp, the PDF and email, saying nothing has reached them yet.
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
  businessName: 'Spice',
  tenant: '/restaurant/spice',
  timezone: 'Asia/Kolkata',
  currency: 'INR',
  role: 'BUSINESS_OWNER',
  businessType: 'restaurant',
};

async function renderForm(variantCount: number) {
  const fetch = vi.fn(async (req: Request) => {
    const path = new URL(req.url).pathname;
    if (path.endsWith('/purchase-orders/catalog/items')) {
      return json({
        items: [
          { id: 'p1', name: 'Kurta', styleCode: null, sku: null, hsnCode: null, variantCount },
        ],
      });
    }
    return json({ items: [], total: 0, suppliers: [] });
  }) as unknown as typeof globalThis.fetch;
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
      },
    },
  });
  // Let the catalogue query answer and the latch run.
  for (let i = 0; i < 10; i++) {
    await new Promise((r) => setTimeout(r, 0));
    flushSync();
  }
  await tick();
  return target;
}

describe('PO form: size and colour grid (CQ-17b)', () => {
  it('is hidden when no product has variants (a restaurant)', async () => {
    const el = await renderForm(0);
    expect(el.querySelector('[data-po-variant-grid]')).toBeNull();
    expect(el.textContent).not.toMatch(/size and colour/i);
  });

  it('shows once the catalogue has a product with variants', async () => {
    const el = await renderForm(6);
    expect(el.querySelector('[data-po-variant-grid]')).not.toBeNull();
  });
});

function renderTell(over: Partial<Record<string, unknown>> = {}) {
  const calls: string[] = [];
  const target = document.createElement('main');
  document.body.append(target);
  app = mount(TellSupplier, {
    target,
    props: {
      number: 'PO-0007',
      supplier: 'Fresh Farms',
      canShare: true,
      canEmail: true,
      onWhatsApp: () => calls.push('whatsapp'),
      onPdf: () => calls.push('pdf'),
      onEmail: () => calls.push('email'),
      onDone: () => calls.push('done'),
      ...over,
    },
  });
  flushSync();
  return { target, calls };
}

describe('Tell the supplier (CQ-17b)', () => {
  it('says the supplier has not been told and offers each way to reach them', () => {
    const { target, calls } = renderTell();
    expect(target.textContent).toMatch(/Tell the supplier/);
    expect(target.textContent).toMatch(
      /PO-0007 is marked as sent, but Fresh Farms hasn’t been told/,
    );
    for (const k of ['whatsapp', 'pdf', 'email', 'done']) {
      (target.querySelector(`[data-tell="${k}"]`) as HTMLElement).click();
    }
    expect(calls).toEqual(['whatsapp', 'pdf', 'email', 'done']);
  });

  it('offers only what the person may do', () => {
    const { target } = renderTell({ canShare: false, supplier: null });
    expect(target.querySelector('[data-tell="whatsapp"]')).toBeNull();
    expect(target.querySelector('[data-tell="pdf"]')).toBeNull();
    expect(target.querySelector('[data-tell="email"]')).not.toBeNull();
    expect(target.textContent).toMatch(/nobody has been told yet/);
  });

  it('has no axe violations', async () => {
    const { target } = renderTell();
    const result = await axe.run(target, { rules: { region: { enabled: false } } });
    expect(result.violations.map((v) => v.id)).toEqual([]);
  });
});
