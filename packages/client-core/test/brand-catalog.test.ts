import { describe, expect, it } from 'vitest';
import {
  brandCatalogKeys,
  brandOverrideKeys,
  brandPriceLocked,
  createStaffClient,
  fetchBrandCatalog,
  generateBrandVariants,
  outsideBand,
  publishBrandToOutlet,
  readClassOf,
  setBrandOverride,
} from '../src';

/**
 * RX-40 brand catalog client: the HQ catalog read (404 = none yet), publish
 * one outlet per call, the generator never asking HQ for stock, outlet
 * overrides sending exactly what changed, and the band hint.
 */

function recordingClient(body: unknown, status = 200) {
  const seen: Array<{ url: URL; method: string; body: unknown }> = [];
  const client = createStaffClient({
    baseUrl: 'https://api.test',
    fetch: (async (req: Request) => {
      const text = await req.text();
      seen.push({ url: new URL(req.url), method: req.method, body: text ? JSON.parse(text) : null });
      return new Response(JSON.stringify(body), {
        status,
        headers: { 'content-type': 'application/json' },
      });
    }) as unknown as typeof fetch,
  });
  return { client, seen };
}

describe('brand catalog (HQ)', () => {
  it('parses the brand menu: policy, categories, items sorted by name', async () => {
    const { client } = recordingClient({
      catalog: {
        id: 'c1',
        franchiseId: 'f1',
        currency: 'INR',
        pricePolicy: 'band',
        priceBandPct: '10.00',
        lockedFields: ['sku'],
      },
      menu: {
        categories: [{ id: 'k1', name: 'Kurtas', sortOrder: 0 }],
        items: [
          { id: 'b', name: 'Shirt', price: 500, categoryId: 'k1' },
          { id: 'a', name: 'Kurta', price: 1000, categoryId: 'k1', mrp: 1200 },
        ],
      },
    });
    const out = await fetchBrandCatalog(client, 'f1');
    expect(out?.catalog).toEqual({
      id: 'c1',
      currency: 'INR',
      pricePolicy: 'band',
      priceBandPct: '10.00',
      lockedFields: ['sku'],
    });
    expect(out?.categories.map((c) => c.name)).toEqual(['Kurtas']);
    expect(out?.items.map((i) => i.id)).toEqual(['a', 'b']);
  });

  it('reads a 404 as "no brand catalog yet"', async () => {
    const { client } = recordingClient({ message: 'none' }, 404);
    expect(await fetchBrandCatalog(client, 'f1')).toBeNull();
  });

  it('publishes one outlet per call and returns its row', async () => {
    const row = {
      businessId: 'b1',
      name: 'Pune',
      status: 'published',
      reason: null,
      revision: 7,
      stockLinked: 3,
      stockNote: null,
    };
    const { client, seen } = recordingClient({ outlets: [row] });
    expect(await publishBrandToOutlet(client, 'f1', 'b1')).toEqual(row);
    expect(seen[0]!.method).toBe('POST');
    expect(seen[0]!.url.pathname).toBe('/api/v1/franchise/f1/catalog/publish');
    expect(seen[0]!.body).toEqual({ businessIds: ['b1'] });
  });

  it('never sends stockLink to the HQ generator', async () => {
    const { client, seen } = recordingClient({ item: { id: 'i1', name: 'K' }, addedIds: ['v1'] });
    const out = await generateBrandVariants(client, 'f1', 'i1', {
      axes: [{ key: 'size', label: 'Size', values: ['M'] }],
      stockLink: true,
    } as never);
    expect(seen[0]!.body).not.toHaveProperty('stockLink');
    expect(out.addedIds).toEqual(['v1']);
  });

  it('keeps HQ catalog keys class C (never persisted)', () => {
    expect(readClassOf(brandCatalogKeys.all('f1'))).toBe('C');
    expect(readClassOf(brandCatalogKeys.publish('f1'))).toBe('C');
  });
});

describe('outlet brand overrides', () => {
  it('sends only the fields that change, null clearing the price', async () => {
    const { client, seen } = recordingClient({ message: 'ok', revision: 4 });
    await setBrandOverride(client, 'b1', 'variant', 'v1', { price: '949.50' });
    await setBrandOverride(client, 'b1', 'item', 'i1', { price: null, isAvailable: false });
    expect(seen[0]!.url.pathname).toBe('/api/v1/business/b1/catalog/overrides/variant/v1');
    expect(seen[0]!.method).toBe('PUT');
    expect(seen[0]!.body).toEqual({ price: 949.5 });
    expect(seen[1]!.body).toEqual({ price: null, isAvailable: false });
  });

  it('keys sit under the business catalog key (catalog writes refresh them)', () => {
    expect(brandOverrideKeys.item('b1', 'i1').slice(0, 3)).toEqual(['biz', 'b1', 'catalog']);
  });

  it('says when a price leaves the inclusive band', () => {
    const band = { min: '900', max: '1100' };
    expect(outsideBand('900', band)).toBe(false);
    expect(outsideBand('1100.00', band)).toBe(false);
    expect(outsideBand('1100.01', band)).toBe(true);
    expect(outsideBand('899.9999', band)).toBe(true);
    expect(outsideBand('', band)).toBe(false);
    expect(outsideBand('5000', null)).toBe(false);
  });

  it('knows a locked price', () => {
    expect(brandPriceLocked({ pricePolicy: 'locked', lockedFields: [] })).toBe(true);
    expect(brandPriceLocked({ pricePolicy: 'band', lockedFields: ['price'] })).toBe(true);
    expect(brandPriceLocked({ pricePolicy: 'free', lockedFields: ['sku'] })).toBe(false);
  });
});

describe('refusedBand', () => {
  it('reads the band from a CATALOG_PRICE_OUT_OF_BAND refusal only', async () => {
    const { ApiError } = await import('@ocopus/contract');
    const { refusedBand } = await import('../src');
    expect(
      refusedBand(
        new ApiError({
          status: 400,
          message: 'x',
          code: 'CATALOG_PRICE_OUT_OF_BAND',
          details: { brandPrice: '1000', bandPct: '10', min: '900', max: '1100' },
        }),
      ),
    ).toEqual({ min: '900', max: '1100' });
    expect(refusedBand(new ApiError({ status: 400, message: 'x', code: 'OTHER' }))).toBeNull();
    expect(refusedBand(new Error('x'))).toBeNull();
  });
});
