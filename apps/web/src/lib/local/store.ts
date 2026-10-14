import {
  openLocalStore,
  reconcileBusinessNamespace,
  wipeAllUsers,
  wipeBusiness,
  wipeUser,
  type LocalStoreHandle,
  type NamespaceOwner,
} from '@ocopus/client-core';
import { browser } from '$app/environment';

/**
 * This tab's local store (read-layer-brief §4.5/§4.6): IndexedDB, or memory
 * when it can't open. Opened lazily, once, and never on the server. Nothing
 * is written to it yet (warm-boot persistence is READ-03); the wipe triggers
 * below run now so the moment data lands, every §9.2 trigger already clears
 * it.
 */
let handle: Promise<LocalStoreHandle> | null = null;

function local(): Promise<LocalStoreHandle> | null {
  if (!browser) return null;
  handle ??= openLocalStore();
  return handle;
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
  return run(({ store }) => wipeUser(store, userId));
}

/** Leaving a business: that user's namespace for it (A5). */
export function wipeBusinessLocal(userId: string, businessId: string): Promise<void> {
  return run(({ store }) => wipeBusiness(store, userId, businessId));
}

/** Identity switch / support session: everything but device scope. */
export function wipeAllUsersLocal(): Promise<void> {
  return run(({ store }) => wipeAllUsers(store));
}

/** Before a business namespace is read: wipe it if the role or capabilities moved. */
export function reconcileBusinessLocal(
  userId: string,
  businessId: string,
  owner: NamespaceOwner,
): Promise<void> {
  return run(({ store }) => reconcileBusinessNamespace(store, userId, businessId, owner));
}
