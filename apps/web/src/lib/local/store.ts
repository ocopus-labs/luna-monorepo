import {
  ReadCache,
  READ_CACHE_VERSION,
  broadcastReadChannel,
  createMemoryAdapter,
  createNativeSqlAdapter,
  detectRuntime,
  lazyAdapter,
  openLocalStore,
  readNamespaceOwner,
  reconcileBusinessNamespace,
  vaultCipherProvider,
  wipeAllUsers,
  wipeBusiness,
  wipeUser,
  withWebLock,
  type IdbAdapter,
  type LocalStoreHandle,
  type NamespaceOwner,
  type ReadCipherProvider,
  type StorageAdapter,
} from '@ocopus/client-core';
import { browser } from '$app/environment';
import { IS_SPA } from '$lib/platform';

/**
 * This tab's local store and read cache (read-layer-brief §4.5–§4.7, OFF-01).
 *
 * The adapter follows the shell (A3): the Windows app's SQLCipher store
 * (`ocopus-store`, Rust commands), the Android app's SQLCipher store
 * (`@ocopus/capacitor-store`), IndexedDB in a browser, memory on the server
 * and wherever none of those opens. The native shells never fall back to the
 * WebView's IndexedDB, which the OS may clear or reset across updates (Tauri
 * brief finding 7): a failed native store is memory only.
 *
 * Values are sealed with a per-user non-extractable AES-GCM key on IndexedDB;
 * the SQLCipher stores encrypt the whole database instead (§9.3).
 */
let handle: Promise<LocalStoreHandle> | null = null;

async function openNative(kind: 'tauri' | 'capacitor-android'): Promise<LocalStoreHandle> {
  try {
    const bridge =
      kind === 'tauri'
        ? (await import('$lib/native/tauri')).storeBridge()
        : (await import('$lib/native/capacitor-store')).storeBridge();
    const store = createNativeSqlAdapter(bridge, {
      kind: kind === 'tauri' ? 'tauri-sqlite' : 'capacitor-sqlite',
    });
    await store.open();
    return { store, degraded: false };
  } catch {
    return { store: createMemoryAdapter(), degraded: true };
  }
}

function local(): Promise<LocalStoreHandle> | null {
  if (!browser) return null;
  if (!handle) {
    const runtime = IS_SPA ? detectRuntime() : 'web';
    handle =
      runtime === 'tauri' || runtime === 'capacitor-android'
        ? openNative(runtime)
        : openLocalStore();
  }
  return handle;
}

/** The value cipher: AES-GCM on IndexedDB, none on SQLCipher or memory. */
let vault: ReturnType<typeof vaultCipherProvider> | null = null;
const cipher: ReadCipherProvider = Object.assign(
  async (userId: string) => {
    const h = await local();
    if (!h || h.store.kind !== 'idb') return 'none' as const;
    vault ??= vaultCipherProvider((h.store as IdbAdapter).keyVault);
    return vault(userId);
  },
  { forget: (userId?: string) => vault?.forget(userId) },
);

/**
 * The tab's read cache, or null on the server. Built synchronously over a
 * lazily opened adapter, so query definitions can use it at once.
 */
export const readCache: ReadCache | null = browser
  ? new ReadCache({
      store: lazyAdapter(local()!.then((h): StorageAdapter => h.store)),
      buster: READ_CACHE_VERSION,
      cipher,
      openChannel: broadcastReadChannel,
      withLock: withWebLock,
    })
  : null;

/** Whether this tab's store fell back to memory (shown on Settings › This device). */
export async function localDegraded(): Promise<boolean> {
  const h = local();
  return h ? (await h).degraded : true;
}

/** The real adapter, for Settings › This device. */
export async function localAdapter(): Promise<StorageAdapter | null> {
  const h = local();
  return h ? (await h).store : null;
}

/** Run a wipe; a store that can't open has nothing to wipe. Never throws. */
async function run(fn: (h: LocalStoreHandle) => Promise<unknown>): Promise<void> {
  const h = local();
  if (!h) return;
  try {
    await fn(await h);
  } catch {
    // The cache is a cache (A1): a failed wipe must never block sign-out.
  }
}

/** Sign-out: every namespace of this user and their value key (§9.2). */
export function wipeUserLocal(userId: string): Promise<void> {
  readCache?.notify({ type: 'signout' });
  return run(async ({ store }) => {
    await wipeUser(store, userId);
    readCache?.forgetUser(userId);
  });
}

/**
 * Leaving a business: that user's namespace for it (A5). `tellTabs` (a 403,
 * a blocked business) also drops it from this user's other tabs; a plain
 * switch doesn't, since another tab may still be working in that business.
 */
export function wipeBusinessLocal(
  userId: string,
  businessId: string,
  tellTabs = false,
): Promise<void> {
  if (tellTabs) readCache?.notify({ type: 'wipe', selector: { userId, businessId } });
  // Nothing in flight may write back into the namespace being wiped.
  readCache?.closeGate(businessId);
  return run(({ store }) => wipeBusiness(store, userId, businessId));
}

/** Identity switch / support session / sign-out: everything but device scope. */
export function wipeAllUsersLocal(): Promise<void> {
  readCache?.notify({ type: 'signout' });
  return run(async ({ store }) => {
    await wipeAllUsers(store);
    cipher.forget?.();
  });
}

/**
 * Before a business namespace is read (§9.2): wipe it if the role or the
 * capability set moved, then open the read cache's boot gate for it. Until
 * this resolves no class-A query restores or writes (the gate).
 */
export async function reconcileBusinessLocal(
  userId: string,
  businessId: string,
  owner: NamespaceOwner,
): Promise<void> {
  let ok = false;
  // A role or capability change mid-session: shut the gate while reconciling.
  if (readCache?.roleFor(businessId) !== owner.role) readCache?.closeGate(businessId);
  await run(async ({ store }) => {
    await reconcileBusinessNamespace(store, userId, businessId, owner);
    ok = true;
  });
  readCache?.openGate(businessId, owner.role, ok);
}

/**
 * A cold offline start (READ-08): open a business namespace for the owner it
 * was last reconciled for (the server can't be asked). Nothing is wiped or
 * written. Resolves false when the namespace was never opened here.
 */
export async function openBusinessOffline(userId: string, businessId: string): Promise<boolean> {
  const h = local();
  if (!h || !readCache) return false;
  try {
    const owner = await readNamespaceOwner((await h).store, userId, businessId);
    if (!owner) return false;
    readCache.openGate(businessId, owner.role, true);
    return true;
  } catch {
    return false;
  }
}

/** A 401 (§9.2, D-R8): lock persisted data until the same user signs in again. */
export async function lockLocal(): Promise<void> {
  if (!readCache) return;
  // Bounded: the caller navigates to sign-in right after.
  await Promise.race([readCache.lock(), new Promise((r) => setTimeout(r, 300))]);
}
