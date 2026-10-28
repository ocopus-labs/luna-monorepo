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
import { createQueryClient, createStaffClient, type OutletBrandItem } from '@ocopus/client-core';
import QueryHarness from '$lib/returns/test/QueryHarness.svelte';
import type { CatalogPage } from './access';
import BrandItemOverrides from './BrandItemOverrides.svelte';
import BrandOverridesHarness from './test/BrandOverridesHarness.svelte';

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
      component: BrandItemOverrides as never,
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

/** The shared FormFooter's Save (the last button of the footer). */
const saveButton = (t: HTMLElement) =>
  t.querySelector<HTMLButtonElement>('[data-slot="form-footer"] button:last-of-type')!;

describe('BrandItemOverrides', () => {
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
    const { target, sent } = render(
      item(),
      () =>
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
    saveButton(target).click();
    await settle();
    expect(sent).toHaveLength(1);
    expect(sent[0]!.method).toBe('PUT');
    expect(sent[0]!.path.endsWith('business/b1/catalog/overrides/item/i1')).toBe(true);
    expect(sent[0]!.body).toEqual({ price: 1500 });
    expect(target.querySelector('[role="alert"]')?.textContent).toContain(
      'Kurta: your brand allows ₹900.00 to ₹1,100.00.',
    );
  });

  /** The panel with a replaceable `item` (a refetch) and a scripted API. */
  function live(i: OutletBrandItem, replies: Array<() => Response>) {
    const sent: Array<{ path: string; body: unknown }> = [];
    const fetch = vi.fn(async (req: Request) => {
      const text = await req.text();
      sent.push({ path: new URL(req.url).pathname, body: text ? JSON.parse(text) : null });
      return (replies.shift() ?? ok)();
    }) as unknown as typeof globalThis.fetch;
    holder.client = createStaffClient({ baseUrl: 'https://api.test', fetch });
    const target = document.createElement('main');
    document.body.appendChild(target);
    let set: (item: OutletBrandItem) => void = () => undefined;
    app = mount(BrandOverridesHarness, {
      target,
      props: {
        client: createQueryClient(),
        catalog,
        initial: i,
        expose: (s: (item: OutletBrandItem) => void) => {
          set = s;
        },
      },
    });
    flushSync();
    const field = (id: string) => target.querySelector<HTMLInputElement>(`[data-testid="${id}"]`)!;
    return {
      target,
      sent,
      field,
      replace: (next: OutletBrandItem) => {
        set(next);
        flushSync();
      },
      save: async () => {
        saveButton(target).click();
        await settle();
      },
    };
  }

  const refused = () =>
    new Response(
      JSON.stringify({
        statusCode: 400,
        code: 'CATALOG_PRICE_OUT_OF_BAND',
        message: 'out',
        details: { brandPrice: '1000', bandPct: '10', min: '900', max: '1100' },
      }),
      { status: 400, headers: { 'content-type': 'application/json' } },
    );
  const alertText = (t: HTMLElement) => t.querySelector('[role="alert"]')?.textContent ?? '';

  it('after a save the stored value comes back; a later refusal stays through another refetch', async () => {
    const p = live(item(), [ok, refused]);
    typeInto(p.field('brand-price'), '1050');
    await p.save();
    expect(p.sent).toHaveLength(1);
    // The refetch: the stored override.
    p.replace(item({ price: '1050' }));
    expect(p.field('brand-price').value).toContain('1050');
    typeInto(p.field('brand-price'), '1500');
    await p.save();
    expect(p.sent).toHaveLength(2);
    expect(alertText(p.target)).toContain('Kurta: your brand allows ₹900.00 to ₹1,100.00.');
    // A refetch landing after the refusal (same values, a new object):
    // the refusal and the typed value stay.
    p.replace(item({ price: '1050' }));
    expect(alertText(p.target)).toContain('your brand allows ₹900.00 to ₹1,100.00');
    expect(p.field('brand-price').value).toContain('1500');
  });

  it('a partial save keeps the refused size as typed and the refusal on screen', async () => {
    const p = live(item(), [ok, refused]);
    typeInto(p.field('brand-price'), '1050');
    const size = p.target.querySelector<HTMLInputElement>('[data-brand-size] input')!;
    typeInto(size, '1500');
    await p.save();
    expect(p.sent.map((x) => x.body)).toEqual([{ price: 1050 }, { price: 1500 }]);
    // The refetch after the item saved.
    p.replace(item({ price: '1050' }));
    expect(p.field('brand-price').value).toContain('1050');
    expect(p.target.querySelector<HTMLInputElement>('[data-brand-size] input')!.value).toContain(
      '1500',
    );
    expect(alertText(p.target)).toContain('M: your brand allows ₹900.00 to ₹1,100.00.');
  });

  it('the same item again leaves typed values alone', () => {
    const i = item();
    const p = live(i, []);
    typeInto(p.field('brand-price'), '1075');
    p.replace(i);
    expect(p.field('brand-price').value).toContain('1075');
  });
});
