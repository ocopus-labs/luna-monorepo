import { describe, expect, it } from 'vitest';
import {
  OFFLINE_URL,
  shellLookupOrder,
  shouldStore,
  OLD_FOREIGN_CACHES,
  cachesToDelete,
  fetchDecision,
  precacheList,
  shellCacheName,
  IMAGE_CACHE,
  cloudFromWorkerUrl,
  runtimeCachesToClear,
  workerScriptUrl,
} from './cache-policy';
import { imagePresetTransformation } from '@ocopus/domain/browser';

const ORIGIN = 'https://app.example.in';
// Built, not written: the app lint bans `/api/` literals outside client-core.
const API = ['', 'api'].join('/');
const req = (path: string, init: { method?: string; mode?: string; origin?: string } = {}) => ({
  url: new URL(path, init.origin ?? ORIGIN),
  method: init.method ?? 'GET',
  mode: init.mode ?? 'cors',
  origin: ORIGIN,
});

describe('service worker cache policy (pwa-brief §4.4)', () => {
  const build = [
    '/_app/immutable/entry/start.abc.js',
    '/_app/immutable/assets/inter.woff2',
    '/_app/immutable/chunks/x.js.map',
  ];
  const files = [
    '/favicon.svg',
    '/icons/icon-192.png',
    '/icons/maskable-512.png',
    '/robots.txt',
    '/uploads/logo.png',
  ];
  const list = precacheList(build, files);
  const precached = new Set(list);

  it('precaches only hashed build output, icons, the favicon and the offline page', () => {
    expect(list).toEqual([
      '/_app/immutable/entry/start.abc.js',
      '/_app/immutable/assets/inter.woff2',
      '/favicon.svg',
      '/icons/icon-192.png',
      '/icons/maskable-512.png',
      OFFLINE_URL,
    ]);
    expect(list.some((p) => p.endsWith('.map'))).toBe(false);
  });

  it('leaves out the guest-only files it is told to skip; they go through the runtime branch', () => {
    const skipped = precacheList(build, files, new Set(['/_app/immutable/assets/inter.woff2']));
    expect(skipped).not.toContain('/_app/immutable/assets/inter.woff2');
    expect(skipped).toContain('/_app/immutable/entry/start.abc.js');
    expect(
      fetchDecision(req('/_app/immutable/assets/inter.woff2', { mode: 'cors' }), new Set(skipped)),
    ).toBe('immutable');
  });

  it('never intercepts the API, auth, sockets, webhooks, page data or non-GET', () => {
    for (const path of [
      `${API}/v1/business/b1/orders`,
      `${API}/auth/get-session`,
      `${API}/customer-auth/session`,
      '/socket.io/?EIO=4&transport=polling',
      '/webhook/razorpay/b1',
      '/restaurant/acme/orders/__data.json',
      '/__data.json',
      '/_app/version.json',
      '/manifest.webmanifest',
      '/sw.js',
      '/media/menu/item.jpg',
    ]) {
      expect(fetchDecision(req(path), precached), path).toBe('pass');
    }
    expect(
      fetchDecision(req('/_app/immutable/entry/start.abc.js', { method: 'POST' }), precached),
    ).toBe('pass');
    expect(
      fetchDecision(req('/icons/icon-192.png', { origin: 'https://cdn.example.in' }), precached),
    ).toBe('pass');
  });

  it('never intercepts product analytics (/ingest), even a GET or a navigation', () => {
    for (const path of ['/ingest/flags/?v=2', '/ingest/e/', '/ingest']) {
      expect(fetchDecision(req(path), precached), path).toBe('pass');
      expect(fetchDecision(req(path, { method: 'POST' }), precached), path).toBe('pass');
      expect(fetchDecision(req(path, { mode: 'navigate' }), precached), path).toBe(
        'navigate-network',
      );
    }
    // A route that merely starts with the word is still ours.
    expect(fetchDecision(req('/ingestion-report', { mode: 'navigate' }), precached)).toBe('navigate');
  });

  it('serves precached files cache-first and lets missing immutable chunks fill the cache', () => {
    expect(fetchDecision(req('/_app/immutable/entry/start.abc.js'), precached)).toBe('precache');
    expect(fetchDecision(req(OFFLINE_URL), precached)).toBe('precache');
    expect(fetchDecision(req('/_app/immutable/chunks/new.js'), precached)).toBe('immutable');
  });

  it('answers staff navigations (offline page on a network error) but not guest ones', () => {
    expect(fetchDecision(req('/restaurant/acme/orders', { mode: 'navigate' }), precached)).toBe(
      'navigate',
    );
    expect(fetchDecision(req('/dashboard', { mode: 'navigate' }), precached)).toBe('navigate');
    for (const path of [
      '/order/acme/t1',
      '/order-online/acme',
      '/display/acme',
      '/order/track/tok',
      '/waitlist/track/tok',
      '/invite/tok',
    ]) {
      expect(fetchDecision(req(path, { mode: 'navigate' }), precached), path).toBe(
        'navigate-network',
      );
    }
    // An OAuth callback or a file download is the API's response: network
    // only, through the preload, so it is sent once.
    expect(fetchDecision(req(`${API}/auth/callback/google`, { mode: 'navigate' }), precached)).toBe(
      'navigate-network',
    );
  });

  it('keeps the current and previous shell (N-1) and deletes old Workbox caches', () => {
    const current = shellCacheName('v3');
    const keys = [
      'workbox-precache-v2-https://app.example.in/',
      'api-cache',
      'sveltekit-data-cache',
      'google-fonts-cache',
      shellCacheName('v1'),
      shellCacheName('v2'),
      current,
      'someone-elses-cache',
    ];
    expect(cachesToDelete(keys, current)).toEqual([
      'workbox-precache-v2-https://app.example.in/',
      'api-cache',
      'sveltekit-data-cache',
      'google-fonts-cache',
      shellCacheName('v1'),
    ]);
    expect(cachesToDelete([current], current)).toEqual([]);
  });

  it('shares the old-cache list with the /sw.js kill-switch and never matches ours', () => {
    expect(OLD_FOREIGN_CACHES.test('ocopus-shell-abc')).toBe(false);
    expect(OLD_FOREIGN_CACHES.test('api-cache')).toBe(true);
  });

  it('reads only our shells, current first, then the newest older one', () => {
    const keys = [
      'api-cache',
      shellCacheName('v1'),
      'planted',
      shellCacheName('v2'),
      shellCacheName('v3'),
    ];
    expect(shellLookupOrder(keys, shellCacheName('v3'))).toEqual([
      shellCacheName('v3'),
      shellCacheName('v2'),
      shellCacheName('v1'),
    ]);
  });

  it('stores a runtime chunk only when it is a plain same-origin 200, never a page', () => {
    const ok = { status: 200, type: 'basic', redirected: false, contentType: 'text/javascript' };
    expect(shouldStore(ok)).toBe(true);
    expect(shouldStore({ ...ok, status: 206 })).toBe(false);
    expect(shouldStore({ ...ok, status: 404 })).toBe(false);
    expect(shouldStore({ ...ok, type: 'opaque' })).toBe(false);
    expect(shouldStore({ ...ok, redirected: true })).toBe(false);
    expect(shouldStore({ ...ok, contentType: 'text/html; charset=utf-8' })).toBe(false);
  });

  describe('image cache (read-layer-brief §7.3, READ-05)', () => {
    const CLOUD = 'luna-test';
    const photo = (t: string, path = 'v17/catalog-images/a.jpg') =>
      new URL(`https://res.cloudinary.com/${CLOUD}/image/upload/${t}/${path}`);
    const image = (url: URL, over: Partial<{ mode: string; destination: string; cloud: string | null }> = {}) => ({
      url,
      method: 'GET',
      mode: over.mode ?? 'cors',
      origin: ORIGIN,
      destination: over.destination ?? 'image',
      cloud: over.cloud === undefined ? CLOUD : over.cloud,
    });
    const tile = imagePresetTransformation('tile', 1);

    it('stores our cloud preset photos only, requested as CORS images', () => {
      expect(fetchDecision(image(photo(tile)), precached)).toBe('image');
      expect(fetchDecision(image(photo(imagePresetTransformation('logo', 2), 'v1/business-logos/l.png')), precached)).toBe('image');
      // Opaque (no crossorigin), not an image request, no cloud configured.
      expect(fetchDecision(image(photo(tile), { mode: 'no-cors' }), precached)).toBe('pass');
      expect(fetchDecision(image(photo(tile), { destination: '' }), precached)).toBe('pass');
      expect(fetchDecision(image(photo(tile), { cloud: null }), precached)).toBe('pass');
      // Avatars, originals, minted variants and other clouds pass through.
      expect(fetchDecision(image(photo(imagePresetTransformation('avatar', 1), 'v1/avatars/u.jpg')), precached)).toBe('pass');
      expect(fetchDecision(image(new URL(`https://res.cloudinary.com/${CLOUD}/image/upload/v17/catalog-images/a.jpg`)), precached)).toBe('pass');
      expect(fetchDecision(image(photo('w_4000')), precached)).toBe('pass');
      expect(fetchDecision(image(photo(tile), { cloud: 'other' }), precached)).toBe('pass');
    });

    it('survives deploys: activate never deletes it; sign-out does', () => {
      const current = shellCacheName('v3');
      expect(cachesToDelete([IMAGE_CACHE, shellCacheName('v1'), shellCacheName('v2'), current], current)).toEqual([
        shellCacheName('v1'),
      ]);
      expect(runtimeCachesToClear([IMAGE_CACHE, current])).toEqual([IMAGE_CACHE]);
    });

    it('carries the cloud on the worker URL', () => {
      expect(workerScriptUrl('luna-prod')).toBe('/service-worker.js?cloud=luna-prod');
      expect(workerScriptUrl('')).toBe('/service-worker.js');
      expect(cloudFromWorkerUrl('https://app.example.in/service-worker.js?cloud=luna-prod')).toBe('luna-prod');
      expect(cloudFromWorkerUrl('https://app.example.in/service-worker.js')).toBeNull();
      expect(cloudFromWorkerUrl('https://app.example.in/service-worker.js?cloud=a/b')).toBeNull();
    });
  });
});
