import { STORAGE_KEYS, browserStorage, readStored } from '@ocopus/client-core';
import { isAppMode, type AppMode } from '@ocopus/domain/browser';
import { preloadCode } from '$app/navigation';
import { MODE_PATHS } from '$lib/device/mode';
import { IS_SPA } from '$lib/platform';
import { tenantBase } from '$lib/tenant/paths';

/**
 * The app's cold start (APK cold start, docs/benchmarks/2026-10-20-apk-cold-start.md).
 *
 * The app opens at `/`, which sends it to `/start`, which reads the session
 * and the business before it knows where to go (NAT-04), and only then does
 * the router start loading that screen's code: about 300 files for the till.
 * On a Counter POS device the answer is nearly always the till, so its code
 * starts loading as soon as the app does, from what this device saved, while
 * `/start` asks the server. A wrong guess (a role that can't sell any more)
 * only loads code nothing runs; `/start` still decides.
 *
 * The redirect also made the session layout run twice in a row (its reads for
 * `/start`, then again for the screen it sends to). `/start` hands its result
 * to that next run (`holdForBoot` / `takeFromBoot`), once, within a few
 * seconds.
 */

interface SavedBusiness {
  readonly slug: string;
  readonly type: string;
}

interface SavedProfile {
  readonly mode?: unknown;
  readonly business?: Partial<SavedBusiness> | null;
  readonly lastBusiness?: Partial<SavedBusiness> | null;
}

function savedBusiness(b: Partial<SavedBusiness> | null | undefined): SavedBusiness | null {
  return b && typeof b.slug === 'string' && typeof b.type === 'string'
    ? { slug: b.slug, type: b.type }
    : null;
}

/**
 * Where this device will most likely open: a shared device's business in its
 * mode, else the personal profile's last business in its mode. Null when it
 * has no mode or no business saved (the picker or the list decides then).
 */
export function predictLanding(
  shared: SavedProfile | null,
  personal: SavedProfile | null,
): string | null {
  const sharedBusiness = savedBusiness(shared?.business);
  if (shared && sharedBusiness && isAppMode(shared.mode)) {
    return `${tenantBase(sharedBusiness.type, sharedBusiness.slug)}${MODE_PATHS[shared.mode as AppMode]}`;
  }
  const lastBusiness = savedBusiness(personal?.lastBusiness);
  if (personal && lastBusiness && isAppMode(personal.mode)) {
    return `${tenantBase(lastBusiness.type, lastBusiness.slug)}${MODE_PATHS[personal.mode as AppMode]}`;
  }
  return null;
}

let preloaded = false;

/** The app builds only, once per page: start loading the likely first screen's code. */
export function preloadLanding(load: (href: string) => Promise<void> = preloadCode): void {
  if (!IS_SPA || preloaded) return;
  preloaded = true;
  try {
    const storage = browserStorage();
    const href = predictLanding(
      readStored<SavedProfile>(storage, STORAGE_KEYS.deviceShared),
      readStored<SavedProfile>(storage, STORAGE_KEYS.devicePersonal),
    );
    if (href) void load(href).catch(() => undefined);
  } catch {
    // A guess only: the router loads the screen anyway.
  }
}

const held = new Map<string, { value: unknown; until: number }>();

/** Keep a load's result for the very next load that asks for it (the app builds only). */
export function holdForBoot(key: string, value: unknown, ms = 5_000, now = Date.now()): void {
  if (!IS_SPA) return;
  held.set(key, { value, until: now + ms });
}

/** The held result, once: it is gone after this call, and after its few seconds. */
export function takeFromBoot<T>(key: string, now = Date.now()): T | undefined {
  const entry = held.get(key);
  held.delete(key);
  if (!entry || entry.until < now) return undefined;
  return entry.value as T;
}
