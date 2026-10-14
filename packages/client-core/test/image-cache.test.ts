import { describe, expect, it } from 'vitest';
import { imagePresetTransformation } from '@ocopus/domain';
import {
  IMAGE_CACHE_NAME,
  IMAGE_REF_MAX_AGE_MS,
  cacheableTransformations,
  cachedImageKey,
  floorImageSources,
  imageTail,
  imageTails,
  mayStoreImage,
  menuImageSources,
  needsRevalidation,
  prefetchPlan,
  prefetchSkip,
  unreferencedImages,
} from '../src/media/image-cache';
import {
  createReadTelemetry,
  summariseImages,
} from '../src/read/telemetry';

const CLOUD = 'ocopus-test';
const ORIGINAL = `https://res.cloudinary.com/${CLOUD}/image/upload/v1712345678/catalog-images/abc.jpg`;
const tile = (dpr: 1 | 2 = 1, src = 'v1712345678/catalog-images/abc.jpg') =>
  `https://res.cloudinary.com/${CLOUD}/image/upload/${imagePresetTransformation('tile', dpr)}/${src}`;

describe('image cache rules (READ-05, brief §7.3)', () => {
  it('is one long-lived cache, not per deploy', () => {
    expect(IMAGE_CACHE_NAME).toBe('ocopus-img-v1');
  });

  it('matches our cloud, a preset string, a version and an allowed folder only', () => {
    expect(cachedImageKey(tile(), CLOUD)).toEqual({
      tail: 'v1712345678/catalog-images/abc.jpg',
      transformation: imagePresetTransformation('tile', 1),
    });
    expect(cachedImageKey(tile(2), CLOUD)).not.toBeNull();
    // Another cloud, no cloud configured, an original, a minted variant.
    expect(cachedImageKey(tile(), 'someone-else')).toBeNull();
    expect(cachedImageKey(tile(), '')).toBeNull();
    expect(cachedImageKey(ORIGINAL, CLOUD)).toBeNull();
    expect(
      cachedImageKey(
        `https://res.cloudinary.com/${CLOUD}/image/upload/w_4000,e_sepia/v1/catalog-images/abc.jpg`,
        CLOUD,
      ),
    ).toBeNull();
    // Avatars (staff faces) are never kept, even at a cacheable preset.
    const avatar = `https://res.cloudinary.com/${CLOUD}/image/upload/${imagePresetTransformation('avatar', 1)}/v1/avatars/u.jpg`;
    expect(cachedImageKey(avatar, CLOUD)).toBeNull();
    expect(cachedImageKey(tile(1, 'v1/avatars/u.jpg'), CLOUD)).toBeNull();
    // Unversioned, a query string, another host.
    expect(cachedImageKey(tile(1, 'catalog-images/abc.jpg'), CLOUD)).toBeNull();
    expect(cachedImageKey(`${tile()}?x=1`, CLOUD)).toBeNull();
    expect(cachedImageKey(tile().replace('res.cloudinary.com', 'evil.example'), CLOUD)).toBeNull();
    expect(cacheableTransformations()).not.toContain(imagePresetTransformation('avatar', 1));
  });

  it('stores CORS 200 images under 1 MB only, never opaque ones', () => {
    const ok = { status: 200, type: 'cors', redirected: false, contentType: 'image/avif', contentLength: '9000' };
    expect(mayStoreImage(ok)).toBe(true);
    expect(mayStoreImage({ ...ok, contentLength: null })).toBe(true);
    expect(mayStoreImage({ ...ok, type: 'opaque' })).toBe(false);
    expect(mayStoreImage({ ...ok, status: 404 })).toBe(false);
    expect(mayStoreImage({ ...ok, redirected: true })).toBe(false);
    expect(mayStoreImage({ ...ok, contentType: 'text/html' })).toBe(false);
    expect(mayStoreImage({ ...ok, contentLength: String(2 * 1024 * 1024) })).toBe(false);
  });

  it('revalidates only past max-age (immutable versioned URLs: practically never)', () => {
    const now = Date.parse('2026-10-14T10:00:00Z');
    const h = (date: string, cc: string) => ({ get: (n: string) => (n === 'date' ? date : n === 'cache-control' ? cc : null) });
    const cc = 'private, no-transform, immutable, max-age=2592000';
    expect(needsRevalidation(h('Tue, 13 Oct 2026 10:00:00 GMT', cc), now)).toBe(false);
    expect(needsRevalidation(h('Mon, 01 Sep 2026 10:00:00 GMT', cc), now)).toBe(true);
    expect(needsRevalidation(h('', cc), now)).toBe(false);
  });
});

describe('reference-based pruning (§4.9)', () => {
  const now = 1_800_000_000_000;
  it('keeps every variant of a referenced photo and drops the rest', () => {
    const removed = tile(1, 'v2/catalog-images/old.jpg');
    const cached = [tile(1), tile(2), removed, 'https://res.cloudinary.com/x/image/upload/v1/catalog-images/a.jpg'];
    const sets = [{ ns: 'u1|b1', kind: 'menu' as const, tails: imageTails([ORIGINAL], CLOUD), at: now }];
    expect(unreferencedImages(cached, sets, CLOUD, now)).toEqual([removed, cached[3]]);
  });

  it('judges a folder only once its kind reported: a logo report never prunes menu photos', () => {
    const logo = `https://res.cloudinary.com/${CLOUD}/image/upload/${imagePresetTransformation('logo', 1)}/v1/business-logos/old.png`;
    const sets = [{ ns: 'u1|b1', kind: 'logo' as const, tails: ['v1/business-logos/new.png'], at: now }];
    expect(unreferencedImages([tile(1), logo], sets, CLOUD, now)).toEqual([logo]);
  });

  it('ignores reference sets of namespaces unopened for 30 days', () => {
    const sets = [{ ns: 'u1|b1', kind: 'menu' as const, tails: imageTails([ORIGINAL], CLOUD), at: now - IMAGE_REF_MAX_AGE_MS - 1 }];
    expect(unreferencedImages([tile()], sets, CLOUD, now)).toEqual([tile()]);
  });

  it('reads photo keys from menus and floor plans; never avatars or other clouds', () => {
    expect(menuImageSources({ items: [{ image: ORIGINAL }, { image: null }, {}] })).toEqual([ORIGINAL]);
    expect(floorImageSources({ areas: [{ backgroundImageUrl: 'x' }, {}] })).toEqual(['x']);
    expect(imageTail(ORIGINAL, CLOUD)).toBe('v1712345678/catalog-images/abc.jpg');
    expect(imageTail(ORIGINAL.replace('catalog-images', 'avatars'), CLOUD)).toBeNull();
    expect(imageTail(ORIGINAL, 'other')).toBeNull();
    expect(imageTails([ORIGINAL, ORIGINAL, null], CLOUD)).toHaveLength(1);
  });
});

describe('prefetch (§7.4)', () => {
  it('skips with save-data, on slow or cellular links, while hidden, or when turned off', () => {
    const fast = { effectiveType: '4g', type: 'wifi' };
    expect(prefetchSkip({ enabled: true, connection: fast, visible: true })).toBeNull();
    expect(prefetchSkip({ enabled: false, connection: fast, visible: true })).toBe('off');
    expect(prefetchSkip({ enabled: true, connection: { ...fast, saveData: true }, visible: true })).toBe('save-data');
    expect(prefetchSkip({ enabled: true, connection: { effectiveType: '3g' }, visible: true })).toBe('slow');
    expect(prefetchSkip({ enabled: true, connection: { effectiveType: '4g', type: 'cellular' }, visible: true })).toBe('cellular');
    expect(prefetchSkip({ enabled: true, connection: fast, visible: false })).toBe('hidden');
    expect(prefetchSkip({ enabled: true, connection: null, visible: true })).toBe('unknown-connection');
  });

  it('plans the whole menu at the till preset and DPR, the visible category first, plus the logo', () => {
    const a = ORIGINAL.replace('abc', 'a');
    const b = ORIGINAL.replace('abc', 'b');
    const logo = `https://res.cloudinary.com/${CLOUD}/image/upload/v9/business-logos/l.png`;
    const plan = prefetchPlan({
      items: [
        { image: a, categoryId: 'mains' },
        { image: b, categoryId: 'drinks' },
        { image: null, categoryId: 'drinks' },
        { image: a, categoryId: 'mains' },
      ],
      logo,
      cloud: CLOUD,
      preset: 'tile',
      dpr: 2,
      firstCategory: 'drinks',
    });
    expect(plan).toEqual([
      tile(2, 'v1712345678/catalog-images/b.jpg'),
      tile(2, 'v1712345678/catalog-images/a.jpg'),
      `https://res.cloudinary.com/${CLOUD}/image/upload/${imagePresetTransformation('logo', 2)}/v9/business-logos/l.png`,
    ]);
    expect(prefetchPlan({ items: [{ image: a }], cloud: '', preset: 'tile', dpr: 1 })).toEqual([]);
  });
});

describe('measurement (READ-06)', () => {
  it('summarises our images from Resource Timing: cache hits have no transfer', () => {
    const s = summariseImages(
      [
        { name: tile(), transferSize: 0, encodedBodySize: 9000, initiatorType: 'img' },
        { name: tile(2), transferSize: 9300, encodedBodySize: 9000, initiatorType: 'img' },
        { name: 'https://example.com/a.png', transferSize: 500, encodedBodySize: 400, initiatorType: 'img' },
      ],
      CLOUD,
    );
    expect(s).toEqual({ requests: 2, cacheHits: 1, transferBytes: 9300 });
  });

  it('sends only sampled sessions, closed names, first boot value, read-cache deltas', async () => {
    const sent: unknown[] = [];
    const t = createReadTelemetry({
      shell: 'pwa',
      memory: 'mid',
      sampled: true,
      send: async (b) => void sent.push(b),
    });
    t.setBoot('warm');
    t.boot('boot.pos_menu_visible_ms', 640.4);
    t.boot('boot.pos_menu_visible_ms', 9999);
    t.count('img.requests', 3);
    t.readCache({ restoreHit: 2, restoreMiss: 0, writes: 1, quotaSkip: 0, quotaEvictions: 0, decryptFailures: 0, staleDrops: 0, evicted: 0 });
    await t.flush();
    expect(sent).toEqual([
      {
        shell: 'pwa',
        boot: 'warm',
        memory: 'mid',
        metrics: [
          { name: 'boot.pos_menu_visible_ms', value: 640 },
          { name: 'img.requests', value: 3 },
          { name: 'rc.restore_hit', value: 2 },
          { name: 'rc.writes', value: 1 },
        ],
      },
    ]);
    // Nothing new: nothing sent; deltas only.
    t.readCache({ restoreHit: 2, restoreMiss: 0, writes: 3, quotaSkip: 0, quotaEvictions: 0, decryptFailures: 0, staleDrops: 0, evicted: 0 });
    await t.flush();
    expect((sent[1] as { metrics: unknown[] }).metrics).toEqual([{ name: 'rc.writes', value: 2 }]);
    await t.flush();
    expect(sent).toHaveLength(2);

    const quiet = createReadTelemetry({ shell: 'web', memory: 'low', random: () => 0.5, send: async (b) => void sent.push(b) });
    expect(quiet.sampled).toBe(false);
    quiet.count('img.requests', 1);
    await quiet.flush();
    expect(sent).toHaveLength(2);
  });
});
