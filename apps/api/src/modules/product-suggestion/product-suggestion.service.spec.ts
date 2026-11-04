import { HttpException, Logger, NotFoundException } from '@nestjs/common';
import type { ConfigService } from '@nestjs/config';
import type { Cache } from 'cache-manager';
import type { MediaService } from 'src/modules/media';
import {
  LOOKUPS_PER_HOUR,
  ProductSuggestionService,
  SUGGESTION_CACHE_TTL_MS,
} from './product-suggestion.service';

const NUTELLA = '3017620422003';
const MAGGI = '8901058851298';

const offProduct = (over: Record<string, unknown> = {}) => ({
  code: NUTELLA,
  status: 1,
  product: {
    product_name: 'Nutella',
    product_name_en: 'Nutella',
    brands: 'Nutella, Ferrero',
    quantity: '400 g e',
    categories_tags: [
      'en:breakfasts',
      'en:spreads',
      'en:sweet-spreads',
      'en:Hazelnutx',
      'fr:nutella',
    ],
    image_front_url:
      'https://images.openfoodfacts.org/images/products/301/762/042/2003/front_en.879.400.jpg',
    ...over,
  },
});

const json = (body: unknown, status = 200) =>
  ({
    ok: status >= 200 && status < 300,
    status,
    headers: new Headers(),
    json: () => Promise.resolve(body),
  }) as unknown as Response;
const notFound = () =>
  json({ status: 0, status_verbose: 'product not found' }, 404);

function setup(env: Record<string, string> = {}) {
  const store = new Map<string, unknown>();
  const cache = {
    get: jest.fn((k: string) => Promise.resolve(store.get(k))),
    set: jest.fn((k: string, v: unknown) => {
      store.set(k, v);
      return Promise.resolve();
    }),
  };
  const hits = new Map<string, number>();
  const storage = {
    increment: jest.fn((key: string, _ttl: number, limit: number) => {
      const n = (hits.get(key) ?? 0) + 1;
      hits.set(key, n);
      return Promise.resolve({
        totalHits: n,
        timeToExpire: 3600,
        isBlocked: n > limit,
        timeToBlockExpire: n > limit ? 1200 : 0,
      });
    }),
  };
  const config = {
    get: jest.fn(
      (k: string) =>
        ({ SUPPORT_EMAIL: 'help@luna.test', APP_VERSION: '2.3', ...env })[k],
    ),
  };
  const media = {
    uploadImage: jest.fn().mockResolvedValue({
      url: 'https://res.cloudinary.com/demo/image/upload/v1/catalog-images/x.webp',
    }),
  };
  const service = new ProductSuggestionService(
    config as unknown as ConfigService,
    cache as unknown as Cache,
    storage,
    media as unknown as MediaService,
  );
  return { service, cache, storage, media, store };
}

describe('ProductSuggestionService', () => {
  let fetchMock: jest.SpiedFunction<typeof fetch>;
  let logs: string[];

  beforeEach(() => {
    fetchMock = jest.spyOn(global, 'fetch');
    logs = [];
    for (const level of ['log', 'warn', 'error', 'debug'] as const) {
      jest
        .spyOn(Logger.prototype, level)
        .mockImplementation(
          (msg: unknown) =>
            void logs.push(typeof msg === 'string' ? msg : JSON.stringify(msg)),
        );
    }
  });
  afterEach(() => jest.restoreAllMocks());

  it('a hit at Open Food Facts: mapped, credited, cached 7 days', async () => {
    const { service, cache } = setup();
    fetchMock.mockResolvedValueOnce(json(offProduct()));

    const s = await service.suggest({ businessId: 'biz-1', code: NUTELLA });

    expect(s).toMatchObject({
      source: 'open_food_facts',
      sourceName: 'Open Food Facts',
      name: 'Nutella',
      brand: 'Nutella, Ferrero',
      quantity: '400 g e',
      netQuantity: { value: '400', unit: 'g', text: '400 g' },
      categoryHint: 'Sweet spreads',
      categoryTerms: ['Sweet spreads', 'Spreads', 'Breakfasts'],
      imageUrl: expect.stringContaining(
        'https://images.openfoodfacts.org/',
      ) as string,
      credit: {
        text: 'Open Food Facts contributors',
        license: 'CC BY-SA',
        url: `https://world.openfoodfacts.org/product/${NUTELLA}`,
      },
    });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe(
      `https://world.openfoodfacts.org/api/v2/product/${NUTELLA}?fields=product_name,product_name_en,product_name_hi,brands,quantity,categories_tags,image_front_url,image_url`,
    );
    expect((init.headers as Record<string, string>)['User-Agent']).toBe(
      'Luna/2.3 (help@luna.test)',
    );
    expect(cache.set).toHaveBeenCalledWith(
      `product-suggestion:v2:${NUTELLA}`,
      { s },
      SUGGESTION_CACHE_TTL_MS,
    );
  });

  it('only the barcode leaves: no business id, no cookie or auth header', async () => {
    const { service } = setup();
    fetchMock.mockResolvedValueOnce(json(offProduct()));
    await service.suggest({ businessId: 'biz-secret-id', code: NUTELLA });
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).not.toContain('biz-secret-id');
    expect(Object.keys(init.headers as object).sort()).toEqual([
      'Accept',
      'User-Agent',
    ]);
  });

  it('a miss everywhere: all three asked, "not found" cached', async () => {
    const { service, cache } = setup();
    fetchMock.mockImplementation(() => Promise.resolve(notFound()));

    expect(
      await service.suggest({ businessId: 'biz-1', code: MAGGI }),
    ).toBeNull();
    const hosts = fetchMock.mock.calls.map(([u]) => new URL(u as string).host);
    expect(hosts).toEqual([
      'world.openfoodfacts.org',
      'world.openbeautyfacts.org',
      'world.openproductsfacts.org',
    ]);
    expect(cache.set).toHaveBeenCalledWith(
      `product-suggestion:v2:${MAGGI}`,
      { s: null },
      SUGGESTION_CACHE_TTL_MS,
    );
  });

  it('falls back to the next source and credits it', async () => {
    const { service } = setup();
    fetchMock.mockResolvedValueOnce(notFound()).mockResolvedValueOnce(
      json(
        offProduct({
          product_name_en: 'Rose face wash',
          image_front_url: 'https://images.openbeautyfacts.org/images/x.jpg',
        }),
      ),
    );
    const s = await service.suggest({ businessId: 'biz-1', code: NUTELLA });
    expect(s?.source).toBe('open_beauty_facts');
    expect(s?.name).toBe('Rose face wash');
    expect(s?.credit.text).toBe('Open Beauty Facts contributors');
    expect(s?.imageUrl).toBe('https://images.openbeautyfacts.org/images/x.jpg');
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('a timeout or error skips that source; the miss is not cached', async () => {
    const { service, cache } = setup();
    fetchMock
      .mockRejectedValueOnce(
        Object.assign(new Error('timeout'), { name: 'TimeoutError' }),
      )
      .mockResolvedValueOnce(json({}, 503))
      .mockResolvedValueOnce(notFound());
    expect(
      await service.suggest({ businessId: 'biz-1', code: NUTELLA }),
    ).toBeNull();
    expect(fetchMock).toHaveBeenCalledTimes(3);
    expect(cache.set).not.toHaveBeenCalled();
  });

  it('gives each source at most 3 s', async () => {
    const { service } = setup();
    const timeout = jest.spyOn(AbortSignal, 'timeout');
    fetchMock.mockImplementation(() => Promise.resolve(notFound()));
    await service.suggest({ businessId: 'biz-1', code: NUTELLA });
    for (const [ms] of timeout.mock.calls) expect(ms).toBeLessThanOrEqual(3000);
  });

  it('stops asking once the 5 s budget is spent', async () => {
    const { service } = setup();
    let now = 1_000_000;
    jest.spyOn(Date, 'now').mockImplementation(() => now);
    fetchMock.mockImplementation(() => {
      now += 3000; // each source takes its whole 3 s
      return Promise.resolve(notFound());
    });
    expect(
      await service.suggest({ businessId: 'biz-1', code: NUTELLA }),
    ).toBeNull();
    // 0 s → 3 s → 6 s: the third source would start past the budget.
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('a cache hit (found or not) calls nobody and spends no lookup', async () => {
    const { service, storage, store } = setup();
    store.set(`product-suggestion:v2:${MAGGI}`, { s: null });
    expect(
      await service.suggest({ businessId: 'biz-1', code: MAGGI }),
    ).toBeNull();
    fetchMock.mockResolvedValueOnce(json(offProduct()));
    const first = await service.suggest({ businessId: 'biz-1', code: NUTELLA });
    const again = await service.suggest({ businessId: 'biz-2', code: NUTELLA });
    expect(again).toEqual(first);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(storage.increment).toHaveBeenCalledTimes(1);
  });

  it(`limits a business to ${LOOKUPS_PER_HOUR} outbound lookups an hour (429)`, async () => {
    const { service, storage } = setup();
    fetchMock.mockImplementation(() => Promise.resolve(json({}, 503)));
    for (let i = 0; i < LOOKUPS_PER_HOUR; i++) {
      await service.suggest({ businessId: 'biz-1', code: NUTELLA });
    }
    await expect(
      service.suggest({ businessId: 'biz-1', code: NUTELLA }),
    ).rejects.toMatchObject({
      status: 429,
      response: { code: 'RATE_LIMITED' },
    });
    // Another business has its own budget.
    await expect(
      service.suggest({ businessId: 'biz-2', code: NUTELLA }),
    ).resolves.toBeNull();
    expect(storage.increment).toHaveBeenCalledWith(
      'product-suggestion:biz:biz-1',
      3_600_000,
      LOOKUPS_PER_HOUR,
      3_600_000,
      'product-suggestion',
    );
    const err = await service
      .suggest({ businessId: 'biz-1', code: NUTELLA })
      .catch((e: unknown) => e);
    expect(err).toBeInstanceOf(HttpException);
  });

  it.each([
    ['an EAN-13 in-store code', '2000000000008'],
    ['a UPC-A random-weight code', '212345678900'],
    ['a UPC-A in-store code', '412345678908'],
    ['a wrong check digit', '3017620422004'],
    ['letters', 'SKU-123'],
    ['too short', '1234567'],
    ['an EAN-8 restricted code', '20123451'],
    ['a coupon', '9812345678901'],
  ])('never looks up %s', async (_label, code) => {
    const { service, storage } = setup();
    expect(
      await service.suggest({ businessId: 'biz-1', code: code }),
    ).toBeNull();
    expect(fetchMock).not.toHaveBeenCalled();
    expect(storage.increment).not.toHaveBeenCalled();
  });

  it('PRODUCT_LOOKUP_OFF=1 turns it off', async () => {
    const { service, cache } = setup({ PRODUCT_LOOKUP_OFF: '1' });
    expect(
      await service.suggest({ businessId: 'biz-1', code: NUTELLA }),
    ).toBeNull();
    expect(fetchMock).not.toHaveBeenCalled();
    expect(cache.get).not.toHaveBeenCalled();
  });

  it('drops a photo that is not on the source image host', async () => {
    const { service } = setup();
    fetchMock.mockResolvedValueOnce(
      json(
        offProduct({
          image_front_url: 'https://evil.example/x.jpg',
          image_url: 'http://images.openfoodfacts.org/x.jpg',
        }),
      ),
    );
    expect(
      (await service.suggest({ businessId: 'biz-1', code: NUTELLA }))?.imageUrl,
    ).toBeNull();
  });

  it('logs the source, outcome and time only: no business, code or person', async () => {
    const { service } = setup();
    fetchMock.mockResolvedValueOnce(json(offProduct()));
    await service.suggest({ businessId: 'biz-secret-id', code: NUTELLA });
    expect(logs).toEqual([
      expect.stringMatching(
        /^product lookup source=open_food_facts outcome=hit ms=\d+$/,
      ),
    ]);
    const all = logs.join('\n');
    for (const leak of [
      'biz-secret-id',
      NUTELLA,
      'help@luna.test',
      'Nutella',
    ]) {
      expect(all).not.toContain(leak);
    }
  });

  describe('copyPhoto', () => {
    it('copies the cached suggestion photo through the catalog upload', async () => {
      const { service, media } = setup();
      const bytes = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3]);
      fetchMock
        .mockResolvedValueOnce(json(offProduct()))
        .mockResolvedValueOnce({
          ok: true,
          status: 200,
          headers: new Headers({ 'content-length': String(bytes.length) }),
          arrayBuffer: () => Promise.resolve(bytes),
        } as unknown as Response);

      const out = await service.copyPhoto({
        businessId: 'biz-1',
        code: NUTELLA,
      });

      expect(out).toEqual({
        url: 'https://res.cloudinary.com/demo/image/upload/v1/catalog-images/x.webp',
        credit: 'Open Food Facts contributors, CC BY-SA',
      });
      expect(fetchMock.mock.calls[1]?.[0]).toMatch(
        /^https:\/\/images\.openfoodfacts\.org\//,
      );
      expect(media.uploadImage).toHaveBeenCalledWith(
        { buffer: bytes, size: bytes.length },
        'catalog',
      );
    });

    it('retries the photo once after a network error', async () => {
      const { service, media } = setup();
      const bytes = Buffer.from([0xff, 0xd8, 0xff, 0xe0]);
      fetchMock
        .mockResolvedValueOnce(json(offProduct()))
        .mockRejectedValueOnce(new Error('socket hang up'))
        .mockResolvedValueOnce({
          ok: true,
          status: 200,
          headers: new Headers(),
          arrayBuffer: () => Promise.resolve(bytes),
        } as unknown as Response);
      await expect(
        service.copyPhoto({ businessId: 'biz-1', code: NUTELLA }),
      ).resolves.toMatchObject({
        credit: 'Open Food Facts contributors, CC BY-SA',
      });
      expect(media.uploadImage).toHaveBeenCalledTimes(1);
    });

    it('refuses a cached photo URL that is not on a source image host', async () => {
      const { service, store, media } = setup();
      store.set(`product-suggestion:v2:${NUTELLA}`, {
        s: {
          imageUrl: 'https://169.254.169.254/latest',
          credit: { text: 'x', license: 'y' },
        },
      });
      await expect(
        service.copyPhoto({ businessId: 'biz-1', code: NUTELLA }),
      ).rejects.toBeInstanceOf(NotFoundException);
      expect(fetchMock).not.toHaveBeenCalled();
      expect(media.uploadImage).not.toHaveBeenCalled();
    });

    it('a photo copy counts against the business budget, even from the cache', async () => {
      const { service, storage } = setup();
      fetchMock.mockResolvedValueOnce(json(offProduct()));
      await service.suggest({ businessId: 'biz-2', code: NUTELLA }); // looked up: 1
      fetchMock.mockResolvedValueOnce({
        ok: true,
        status: 200,
        headers: new Headers(),
        arrayBuffer: () => Promise.resolve(Buffer.from([0xff, 0xd8, 0xff])),
      } as unknown as Response);
      await service.copyPhoto({ businessId: 'biz-2', code: NUTELLA }); // cache hit + copy: 2
      expect(storage.increment).toHaveBeenCalledTimes(2);
      expect(storage.increment).toHaveBeenLastCalledWith(
        'product-suggestion:biz:biz-2',
        3_600_000,
        LOOKUPS_PER_HOUR,
        3_600_000,
        'product-suggestion',
      );
    });

    it('404 when there is no suggested photo', async () => {
      const { service } = setup();
      fetchMock.mockImplementation(() => Promise.resolve(notFound()));
      await expect(
        service.copyPhoto({ businessId: 'biz-1', code: NUTELLA }),
      ).rejects.toBeInstanceOf(NotFoundException);
    });

    it('refuses a photo over 5 MB', async () => {
      const { service, media } = setup();
      fetchMock
        .mockResolvedValueOnce(json(offProduct()))
        .mockResolvedValueOnce({
          ok: true,
          status: 200,
          headers: new Headers({ 'content-length': String(6 * 1024 * 1024) }),
          arrayBuffer: () => Promise.resolve(Buffer.alloc(1)),
        } as unknown as Response);
      await expect(
        service.copyPhoto({ businessId: 'biz-1', code: NUTELLA }),
      ).rejects.toBeInstanceOf(NotFoundException);
      expect(media.uploadImage).not.toHaveBeenCalled();
    });
  });
});
