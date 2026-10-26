// @vitest-environment jsdom
import axe from 'axe-core';
import { flushSync, mount, tick, unmount } from 'svelte';
import { afterEach, describe, expect, it, vi } from 'vitest';
vi.hoisted(() => {
  const g = globalThis as { ImageData?: unknown };
  g.ImageData ??= class {};
});
const holder = vi.hoisted(() => ({ client: null as unknown }));
vi.mock('$lib/session/staff', () => ({ browserStaffClient: () => holder.client }));
import {
  createQueryClient,
  createStaffClient,
  type OutletBrandItem,
} from '@ocopus/client-core';
import QueryHarness from '$lib/returns/test/QueryHarness.svelte';
import type { CatalogPage } from './access';
import BrandItemPanel from './BrandItemPanel.svelte';

/**
 * RX-40 outlet side of a brand item: the "Brand item" chip, brand fields
 * read-only, the band the brand allows, a locked price that can't be typed,
 * only changed fields sent, the server's band refusal shown with the range,
 * and no axe violations.
 */

let app: Record<string, unknown> | null = null;
afterEach(() => {
  if (app) unmount(app);
  app = null;
  document.body.innerHTML = '';
});

const catalog = {
  businessId: 'b1',
  businessName: 'Pune',
  businessType: 'retail',
  tenant: '/retail/pune',
  base: '/retail/pune/menu',
  currency: 'INR',
  access: { editItems: true } as CatalogPage['access'],
  stock: null,
} as CatalogPage;

const item = (over: Partial<OutletBrandItem> = {}): OutletBrandItem => ({
  id: 'i1',
  name: 'Kurta',
  brandPrice: '1000',
  mrp: '1200',
  price: null,
  isAvailable: null,
  hidden: false,
  band: { min: '900', max: '1100' },
  sku: 'KUR-1',
  barcode: null,
  policy: { pricePolicy: 'band', priceBandPct: '10.00', lockedFields: ['sku', 'barcode'] },
  variants: [
    {
      id: 'v1',
      brandPrice: '1000',
      mrp: '1200',
      price: null,
      isAvailable: null,
      hidden: false,
      band: { min: '900', max: '1100' },
      values: { size: 'M' },
      sku: 'KUR-1-M',
      barcode: null,
    },
  ],
  ...over,
});

function render(i: OutletBrandItem, reply: (path: string) => Response = () => ok()) {
  const sent: Array<{ method: string; path: string; body: unknown }> = [];
  const fetch = vi.fn(async (req: Request) => {
    const path = new URL(req.url).pathname;
    const text = await req.text();
    sent.push({ method: req.method, path, body: text ? JSON.parse(text) : null });
    return reply(path);
  }) as unknown as typeof globalThis.fetch;
  holder.client = createStaffClient({ baseUrl: 'https://api.test', fetch });
  const target = document.createElement('main');
  document.body.appendChild(target);
  app = mount(QueryHarness, {
    target,
    props: {
      client: createQueryClient(),
      component: BrandItemPanel as never,
      props: { catalog, item: i, brandName: 'Kurta Co', canEdit: true },
    },
  });
  flushSync();
  return { target, sent };
}

const ok = () =>
  new Response(JSON.stringify({ message: 'Override saved', revision: 5 }), {
    headers: { 'content-type': 'application/json' },
  });

async function settle() {
  for (let n = 0; n < 6; n++) {
    await tick();
    await new Promise((r) => setTimeout(r, 0));
  }
}

function typeInto(input: HTMLInputElement, value: string) {
  input.value = value;
  input.dispatchEvent(new Event('input', { bubbles: true }));
  input.dispatchEvent(new Event('change', { bubbles: true }));
  flushSync();
}

describe('BrandItemPanel', () => {
  it('shows the chip, the brand fields and the band, with no axe violations', async () => {
    const { target } = render(item());
    expect(target.querySelector('[data-brand-chip]')?.textContent).toContain('Brand item');
    expect(target.textContent).toContain('KUR-1');
    expect(target.textContent).toContain('Your brand allows ₹900.00 to ₹1,100.00.');
    const result = await axe.run(target, { rules: { 'color-contrast': { enabled: false } } });
    expect(result.violations.map((v) => `${v.id}: ${v.help}`)).toEqual([]);
  });

  it('locks the price when the brand locks it', () => {
    const { target } = render(
      item({ band: null, policy: { pricePolicy: 'locked', priceBandPct: null, lockedFields: [] } }),
    );
    const price = target.querySelector<HTMLInputElement>('[data-testid="brand-price"]');
    expect(price?.disabled).toBe(true);
    expect(target.textContent).toContain('Your brand sets this price');
  });

  it('sends only the changed price and reports a band refusal with the range', async () => {
    const { target, sent } = render(item(), () =>
      new Response(
        JSON.stringify({
          statusCode: 400,
          code: 'CATALOG_PRICE_OUT_OF_BAND',
          message: 'out',
          details: { brandPrice: '1000', bandPct: '10', min: '900', max: '1100' },
        }),
        { status: 400, headers: { 'content-type': 'application/json' } },
      ),
    );
    const price = target.querySelector<HTMLInputElement>('[data-testid="brand-price"]')!;
    typeInto(price, '1500');
    expect(target.textContent).toContain('A price is outside your brand’s range');
    target.querySelector<HTMLButtonElement>('[data-testid="brand-save"]')!.click();
    await settle();
    expect(sent).toHaveLength(1);
    expect(sent[0]!.method).toBe('PUT');
    expect(sent[0]!.path.endsWith('business/b1/catalog/overrides/item/i1')).toBe(true);
    expect(sent[0]!.body).toEqual({ price: 1500 });
    expect(target.querySelector('[role="alert"]')?.textContent).toContain(
      'Kurta: your brand allows ₹900.00 to ₹1,100.00.',
    );
  });
});
