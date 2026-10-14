import { ApiError } from '@ocopus/contract';
import { createIdbAdapter } from './idb';
import { createMemoryAdapter } from './memory';
import { jsonEntry, readJsonEntry, type Namespace, type StorageAdapter } from './store';

/**
 * Wipe triggers (read-layer-brief §9.2) and opening the store. Every trigger
 * is a no-op when nothing was ever written, so the web wires them now and the
 * read cache (part B) only has to write.
 */

export interface LocalStoreHandle {
  readonly store: StorageAdapter;
  /** True when IndexedDB couldn't open (private mode, blocked): memory only. */
  readonly degraded: boolean;
}

/**
 * The store for this runtime: IndexedDB in a browser, memory on the server,
 * in tests, and when IndexedDB can't open (§4.6: no UI noise, just degraded).
 * `memoryOnly` forces memory (impersonation, `/admin`: nothing on disk, §4.4).
 */
export async function openLocalStore(
  opts: { memoryOnly?: boolean; name?: string } = {},
): Promise<LocalStoreHandle> {
  if (opts.memoryOnly || typeof indexedDB === 'undefined') {
    return { store: createMemoryAdapter(), degraded: !opts.memoryOnly };
  }
  const idb = createIdbAdapter({ name: opts.name });
  try {
    await idb.open();
    return { store: idb, degraded: false };
  } catch {
    return { store: createMemoryAdapter(), degraded: true };
  }
}

/** Sign-out: every namespace of this user, and their value key (crypto-shred). */
export function wipeUser(store: StorageAdapter, userId: string): Promise<{ entries: number }> {
  return store.clear({ userId });
}

/** Business switch, 403 / suspended / deleted, role change: that user's business namespace. */
export function wipeBusiness(
  store: StorageAdapter,
  userId: string,
  businessId: string,
): Promise<{ entries: number }> {
  return store.clear({ userId, businessId });
}

/** Identity switch, impersonation start/stop: everything except device scope. */
export function wipeAllUsers(store: StorageAdapter): Promise<{ entries: number }> {
  return store.clear({ all: true, keepDevice: true });
}

/** What a business namespace was written for (§9.1). Never PII. */
export interface NamespaceOwner {
  readonly role: string;
  /** The capability set version (`GET …/capabilities`, sync-state `capabilities.hash`). */
  readonly capabilityHash: string;
}

const META_KEY = 'owner';
/** Never expires on its own; it goes with its namespace. */
const META_MAX_AGE = 10 * 365 * 24 * 60 * 60 * 1000;
const META_BUSTER = 'ns-owner-v1';

const metaNs = (userId: string, businessId: string): Namespace => ({
  scope: 'business',
  userId,
  businessId,
  area: 'meta',
});

/**
 * Before anything renders from a business namespace (§9.2 "role change"):
 * if it was written for another role or capability set, wipe it. Then
 * record the current owner. Returns what happened.
 */
export async function reconcileBusinessNamespace(
  store: StorageAdapter,
  userId: string,
  businessId: string,
  owner: NamespaceOwner,
  now: number = Date.now(),
): Promise<'created' | 'kept' | 'wiped'> {
  const ns = metaNs(userId, businessId);
  const stored = await store.get(ns, META_KEY);
  const previous = stored ? readJsonEntry<NamespaceOwner>(stored) : undefined;
  if (
    previous &&
    previous.role === owner.role &&
    previous.capabilityHash === owner.capabilityHash
  ) {
    return 'kept';
  }
  const outcome = previous || stored ? 'wiped' : 'created';
  if (outcome === 'wiped') await wipeBusiness(store, userId, businessId);
  await store.set(
    ns,
    META_KEY,
    jsonEntry(
      { role: owner.role, capabilityHash: owner.capabilityHash },
      { buster: META_BUSTER, maxAgeMs: META_MAX_AGE, now },
    ),
  );
  return outcome;
}

/**
 * Who a business namespace was last reconciled for, without changing it: a
 * cold offline start (READ-08) opens the read gate for that owner, since the
 * server can't be asked. Undefined when the namespace was never opened here.
 */
export async function readNamespaceOwner(
  store: StorageAdapter,
  userId: string,
  businessId: string,
): Promise<NamespaceOwner | undefined> {
  const stored = await store.get(metaNs(userId, businessId), META_KEY);
  const owner = stored ? readJsonEntry<NamespaceOwner>(stored) : undefined;
  return owner && typeof owner.role === 'string' ? owner : undefined;
}

/**
 * How a failed request for the current business affects its namespace
 * (§9.2): a 403 or a blocked business wipes it; a 401 locks it (the read
 * cache stops reading it until the same user signs in again; part B).
 */
export function namespaceActionForError(error: unknown): 'wipe' | 'lock' | null {
  if (!(error instanceof ApiError)) return null;
  if (error.status === 401) return 'lock';
  if (error.status === 403) return 'wipe';
  if (error.code === 'BUSINESS_SUSPENDED' || error.code === 'BUSINESS_DELETED') return 'wipe';
  return null;
}
