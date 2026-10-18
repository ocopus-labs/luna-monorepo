import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { Page } from '@playwright/test';
import { storeOwner, type StoreSeed } from './store-fixtures';

/**
 * Guest page customization (GC2) fixtures through the real API: restaurants
 * whose Guest pages settings exercise every part of the guest rendering,
 * and a cover photo served from the repo so no test touches Cloudinary.
 *
 *   E2E_CLOUD_NAME  the API's CLOUDINARY_CLOUD_NAME (a cover must be on our
 *                   cloud to be saved); the browser's requests to it are
 *                   answered by `routeCover`, never sent.
 */

const here = dirname(fileURLToPath(import.meta.url));
const PHOTOS = join(here, '..', '..', '..', 'marketing', 'public', 'photos');
const COVER_SMALL = readFileSync(join(PHOTOS, 'home-service-800.webp'));
const COVER_LARGE = readFileSync(join(PHOTOS, 'home-service-1600.webp'));

export const CLOUD = process.env.E2E_CLOUD_NAME ?? '';

export function coverUrl(businessId: string): string {
  return `https://res.cloudinary.com/${CLOUD}/image/upload/v1760000000/storefront-covers/${businessId}/terrace.webp`;
}

export interface CoverRequests {
  /** Every cover URL the page asked for. */
  urls: string[];
}

/**
 * Answer our cloud's cover URLs from the repo's photos: the 720 px crop gets
 * the 800 px file, larger crops and the original the 1600 px one. With
 * `strictMiss`, every transformed URL is refused (401), as Cloudinary strict
 * transformations do before the presets are allow-listed.
 */
export async function routeCover(page: Page, opts: { strictMiss?: boolean; delayMs?: number } = {}): Promise<CoverRequests> {
  const seen: CoverRequests = { urls: [] };
  await page.route('https://res.cloudinary.com/**', async (route) => {
    const url = route.request().url();
    seen.urls.push(url);
    const transformed = /\/image\/upload\/(?!v\d)/.test(url);
    if (opts.strictMiss && transformed) return route.fulfill({ status: 401, body: '' });
    if (opts.delayMs) await new Promise((r) => setTimeout(r, opts.delayMs));
    const small = /w_720\//.test(url);
    return route.fulfill({
      body: small ? COVER_SMALL : COVER_LARGE,
      contentType: 'image/webp',
      headers: { 'access-control-allow-origin': '*', 'cache-control': 'public, max-age=31536000' },
    });
  });
  return seen;
}

export const HOURS = {
  Monday: { open: '11:00', close: '23:00', isClosed: false },
  Tuesday: { open: '11:00', close: '23:00', isClosed: false },
  Wednesday: { open: '11:00', close: '23:00', isClosed: false },
  Thursday: { open: '11:00', close: '23:00', isClosed: false },
  Friday: { open: '11:00', close: '23:30', isClosed: false },
  Saturday: { open: '09:00', close: '23:30', isClosed: false },
  Sunday: { open: '09:00', close: '22:00', isClosed: false },
};

/** The business's own identity data the About sheet reuses (edited in Business details and Hours). */
export async function identity(seed: StoreSeed): Promise<void> {
  const biz = `/api/v1/business/${seed.host.business.id}`;
  await seed.host.call('PATCH', biz, {
    description: 'Home-style North Indian kitchen since 2009.',
    address: {
      street: '14 Koregaon Park Road',
      city: 'Pune',
      state: 'Maharashtra',
      country: 'India',
      postalCode: '411001',
      lat: 18.5362,
      lng: 73.8939,
    },
    contact: { phone: '+91 98765 43210', email: 'hello@rasoihouse.in', website: 'https://rasoihouse.in' },
  });
  await seed.host.call('PATCH', `${biz}/settings`, { businessHours: HOURS });
}

export async function saveStorefront(seed: StoreSeed, body: Record<string, unknown>): Promise<void> {
  const biz = `/api/v1/business/${seed.host.business.id}`;
  const current = await seed.host.call<{ version: number }>('GET', `${biz}/storefront/settings`);
  await seed.host.call('PUT', `${biz}/storefront/settings`, { ...body, expectedVersion: current.version });
}

export type ThemedSeed = StoreSeed;

/**
 * "Rasoi House": everything on. Burnt-orange accent, the serif heading font,
 * a cover, a dated announcement on both surfaces, about, every contact field
 * shown, four social links, two extra links and three featured dishes.
 */
export async function rasoiHouse(tag: string): Promise<ThemedSeed> {
  const seed = await storeOwner(tag, 'Rasoi House');
  await identity(seed);
  await saveStorefront(seed, {
    theme: { basePalette: null, accent: '#c2410c', mode: 'auto', font: 'serif' },
    cover: { url: coverUrl(seed.host.business.id), alt: 'The dining room on a busy evening' },
    announcement: {
      text: 'Live music this Friday from 8 pm. Book ahead for the terrace.',
      link: 'https://rasoihouse.in/events',
      startsAt: null,
      endsAt: null,
      surfaces: ['online', 'table'],
    },
    about:
      'A family kitchen in Koregaon Park. Slow-cooked dals, tandoor breads from the clay oven, and biryani sealed the old way.',
    contactVisibility: { phone: true, email: true, address: true, map: true, hours: true },
    social: {
      instagram: '@rasoihouse',
      facebook: 'facebook.com/rasoihouse',
      whatsapp: '9876543210',
      googleReviews: 'https://g.page/r/rasoihouse',
    },
    links: [
      { label: 'Full menu (PDF)', url: 'https://rasoihouse.in/menu.pdf', kind: 'menu' },
      { label: 'Book a table', url: 'https://rasoihouse.in/book', kind: 'booking' },
    ],
    featured: { title: null, itemIds: [seed.items.biryani, seed.items.paneer, seed.items.dosa] },
  });
  return seed;
}

/** "Saffron Lane": a strong yellow accent, forced dark, the rounded font, no cover. */
export async function saffronLane(tag: string): Promise<ThemedSeed> {
  const seed = await storeOwner(tag, 'Saffron Lane');
  await saveStorefront(seed, {
    theme: { basePalette: null, accent: '#ffd400', mode: 'dark', font: 'rounded' },
    announcement: {
      text: 'Kitchen closes at 10:30 pm tonight.',
      link: null,
      startsAt: null,
      endsAt: null,
      surfaces: ['table'],
    },
    social: { instagram: '@saffronlane', youtube: 'youtube.com/@saffronlane' },
    featured: { title: 'Try these first', itemIds: [seed.items.latte, seed.items.cake] },
  });
  return seed;
}

/** "Kokum Cafe": a near-white accent, forced light, the geometric font, a cover also on the QR page, no Surprise me. */
export async function kokumCafe(tag: string): Promise<ThemedSeed> {
  const seed = await storeOwner(tag, 'Kokum Cafe');
  await saveStorefront(seed, {
    theme: { basePalette: 'graphite', accent: '#f5f5f5', mode: 'light', font: 'geometric' },
    cover: { url: coverUrl(seed.host.business.id), alt: '' },
    surfaces: {
      online: { cover: true, featured: false, quickActions: false },
      table: { cover: true, featured: true, quickActions: true },
    },
  });
  return seed;
}
