import { ApiError, unwrap, type Schema } from '@ocopus/contract';
import {
  OFFLINE_GRANT_ALG,
  OFFLINE_GRANT_KID_RE,
  verifyOfflineGrant,
  type Ed25519Verifier,
  type OfflineGrantPublicKey,
  type OfflineGrantVerification,
} from '@ocopus/domain/browser';
import type { PolicyClient } from '../http/clients';
import { jsonEntry, readJsonEntry, type Namespace, type StorageAdapter } from '../local/store';

/**
 * The offline grant on the device (OFF-02c, offline-write-brief §6):
 * fetch it, verify it, keep it, and verify it again every time it is used.
 *
 * - `POST /devices/:deviceId/offline-grant` (device-signed, a session made on
 *   this device) returns one compact JWS per shared device, refreshed on
 *   every online start and hourly (§6.4, sliding).
 * - It is verified (Ed25519, WebCrypto) before it is stored, against the
 *   keys pinned into the build (`PUBLIC_OFFLINE_GRANT_KEYS`) when there are
 *   any, else the keys `GET /devices/grant-keys` published over TLS. A grant
 *   that fails is never stored.
 * - It is stored in the device scope of the local store, which on the
 *   desktop and Android apps is the SQLCipher database whose key lives in
 *   the OS keystore. Never web storage.
 * - Every read verifies it again with the device's clock high-water time.
 *   With pinned keys an edited store (a later `exp`, another person, higher
 *   caps) fails. Without them (development, staging) the keys stored beside
 *   the grant are trusted, so someone able to write the encrypted store could
 *   swap both: production app builds must set `PUBLIC_OFFLINE_GRANT_KEYS`
 *   (the SPA build warns when it is empty), and the server re-checks every
 *   offline command's `grantId` against the grants it issued (OFF-03a).
 *
 * The grant carries display names, roles and caps only: no token, no email
 * or phone, no customer data, no money totals.
 */

export type OfflineGrantResponse = Schema<'OfflineGrantResponseDto'>;
export type OfflineGrantKeysResponse = Schema<'OfflineGrantKeysResponseDto'>;

/** Device-scope area for grants, one entry per business. */
export const OFFLINE_GRANT_NS: Namespace = { scope: 'device', area: 'offline-grant' };
const GRANT_BUSTER = 'offline-grant-v1';
/** Kept a day past `exp`, so the screen can still say "expired" rather than "none". */
const KEEP_PAST_EXPIRY_MS = 24 * 3_600_000;

export interface StoredOfflineGrant {
  readonly v: 1;
  readonly token: string;
  /** The keys it verified against when stored (the published set, unpinned builds). */
  readonly keys: readonly OfflineGrantPublicKey[];
  /** Device clock ms. */
  readonly storedAt: number;
}

export async function fetchGrantKeys(client: PolicyClient): Promise<OfflineGrantPublicKey[]> {
  const res = await unwrap(client.api.GET('/api/v1/devices/grant-keys'));
  return parseGrantKeys(res.keys);
}

/**
 * `businessId` only for a personal device (OFF-04b): a shared device's
 * business is its pairing, so its body is empty.
 */
export async function requestOfflineGrant(
  client: PolicyClient,
  deviceId: string,
  businessId?: string,
): Promise<OfflineGrantResponse> {
  return unwrap(
    client.api.POST('/api/v1/devices/{deviceId}/offline-grant', {
      params: { path: { deviceId } },
      body: businessId ? { businessId } : {},
    }),
  );
}

/** "I set a device PIN here" (only that a PIN exists; the PIN never leaves). */
export async function registerDevicePin(client: PolicyClient, deviceId: string) {
  return unwrap(
    client.api.PUT('/api/v1/devices/{deviceId}/pin-users/me', {
      params: { path: { deviceId } },
    }),
  );
}

/** "I removed my device PIN here" (removal, or sign-out without keeping it). */
export async function removeDevicePin(client: PolicyClient, deviceId: string) {
  return unwrap(
    client.api.DELETE('/api/v1/devices/{deviceId}/pin-users/me', {
      params: { path: { deviceId } },
    }),
  );
}

/** Keep only well-formed Ed25519 verification keys. */
export function parseGrantKeys(raw: unknown): OfflineGrantPublicKey[] {
  if (!Array.isArray(raw)) return [];
  return raw.flatMap((k: Record<string, unknown> | null) =>
    k &&
    typeof k.kid === 'string' &&
    OFFLINE_GRANT_KID_RE.test(k.kid) &&
    k.kty === 'OKP' &&
    k.crv === 'Ed25519' &&
    (k.alg === undefined || k.alg === OFFLINE_GRANT_ALG) &&
    typeof k.x === 'string' &&
    /^[A-Za-z0-9_-]{43}$/.test(k.x)
      ? [
          {
            kid: k.kid,
            kty: 'OKP' as const,
            crv: 'Ed25519' as const,
            alg: OFFLINE_GRANT_ALG,
            x: k.x,
          },
        ]
      : [],
  );
}

/**
 * The keys a grant may be checked with: the build's pinned keys when it has
 * any (a key added to the store or served by an impostor is ignored), else
 * the published ones.
 */
export function trustedGrantKeys(
  published: readonly OfflineGrantPublicKey[],
  pinned: readonly OfflineGrantPublicKey[] | undefined,
): readonly OfflineGrantPublicKey[] {
  return pinned && pinned.length > 0 ? pinned : published;
}

export async function readStoredGrant(
  store: StorageAdapter,
  businessId: string,
): Promise<StoredOfflineGrant | null> {
  const entry = await store.get(OFFLINE_GRANT_NS, businessId).catch(() => undefined);
  if (!entry || entry.buster !== GRANT_BUSTER) return null;
  const v = readJsonEntry<StoredOfflineGrant>(entry);
  if (!v || v.v !== 1 || typeof v.token !== 'string') return null;
  return { v: 1, token: v.token, keys: parseGrantKeys(v.keys), storedAt: Number(v.storedAt) || 0 };
}

export async function clearStoredGrant(store: StorageAdapter, businessId?: string): Promise<void> {
  if (businessId) {
    await store.delete(OFFLINE_GRANT_NS, businessId).catch(() => undefined);
    return;
  }
  const keys = await store.keys(OFFLINE_GRANT_NS).catch(() => [] as string[]);
  for (const k of keys) await store.delete(OFFLINE_GRANT_NS, k).catch(() => undefined);
}

export interface VerifyStoredOptions {
  /** Server-clock estimate from the high-water mark (`OfflineClockStatus.now`). */
  readonly now: number;
  readonly deviceId: string;
  readonly businessId: string;
  readonly pinnedKeys?: readonly OfflineGrantPublicKey[];
  readonly verifier?: Ed25519Verifier;
}

/** Verify a stored grant again before it is used (every gate evaluation). */
export function verifyStoredGrant(
  stored: StoredOfflineGrant,
  opts: VerifyStoredOptions,
): Promise<OfflineGrantVerification> {
  return verifyOfflineGrant(stored.token, trustedGrantKeys(stored.keys, opts.pinnedKeys), {
    now: opts.now,
    deviceId: opts.deviceId,
    businessId: opts.businessId,
    verifier: opts.verifier,
  });
}

/** API answers that mean this device must stop holding a grant. */
const GRANT_REVOKING_CODES = new Set([
  'OFFLINE_GRANT_DISABLED',
  'OFFLINE_GRANT_DEVICE_INELIGIBLE',
  'DEVICE_REVOKED',
  'BUSINESS_SUSPENDED',
]);

export type GrantRefresh =
  | {
      readonly kind: 'stored';
      readonly verification: Extract<OfflineGrantVerification, { ok: true }>;
    }
  /** The API refused; a revoking refusal also removed the stored grant. */
  | { readonly kind: 'refused'; readonly code: string; readonly cleared: boolean }
  /** The grant came back but didn't verify: nothing stored, the old one kept. */
  | { readonly kind: 'invalid'; readonly reason: string }
  /** No answer (offline, 5xx): the stored grant stays. */
  | { readonly kind: 'unreachable' };

export interface RefreshGrantOptions {
  readonly client: PolicyClient;
  readonly store: StorageAdapter;
  readonly deviceId: string;
  readonly businessId: string;
  /** OFF-04b: this is the person's own device; the request names the business. */
  readonly personal?: boolean;
  readonly pinnedKeys?: readonly OfflineGrantPublicKey[];
  /** Device clock. */
  readonly now?: () => number;
  /** The server's clock now (for the high-water mark), from the grant answer. */
  readonly onServerTime?: (serverMs: number) => void;
  readonly verifier?: Ed25519Verifier;
}

/** Fetch, verify and store this device's grant for one business. */
export async function refreshOfflineGrant(opts: RefreshGrantOptions): Promise<GrantRefresh> {
  const now = opts.now ?? Date.now;
  const previous = await readStoredGrant(opts.store, opts.businessId);
  let published: readonly OfflineGrantPublicKey[] = [];
  if (!opts.pinnedKeys?.length) {
    try {
      published = await fetchGrantKeys(opts.client);
    } catch {
      published = previous?.keys ?? [];
    }
  }
  let res: OfflineGrantResponse;
  const sentAt = now();
  try {
    res = await requestOfflineGrant(
      opts.client,
      opts.deviceId,
      opts.personal ? opts.businessId : undefined,
    );
  } catch (error) {
    if (error instanceof ApiError && error.status < 500) {
      const code = error.code ?? `HTTP_${error.status}`;
      const cleared = GRANT_REVOKING_CODES.has(code);
      if (cleared) await clearStoredGrant(opts.store, opts.businessId);
      return { kind: 'refused', code, cleared };
    }
    return { kind: 'unreachable' };
  }
  const receivedAt = now();
  const issued = Date.parse(res.serverTime);
  const serverNow = Number.isFinite(issued)
    ? issued + Math.round((receivedAt - sentAt) / 2)
    : receivedAt;
  if (Number.isFinite(issued)) opts.onServerTime?.(serverNow);
  const keys = trustedGrantKeys(published, opts.pinnedKeys);
  const verification = await verifyOfflineGrant(res.grant, keys, {
    now: serverNow,
    deviceId: opts.deviceId,
    businessId: opts.businessId,
    verifier: opts.verifier,
  });
  if (!verification.ok) return { kind: 'invalid', reason: verification.reason };
  const value: StoredOfflineGrant = { v: 1, token: res.grant, keys: [...keys], storedAt: now() };
  const life = verification.claims.exp * 1000 - serverNow + KEEP_PAST_EXPIRY_MS;
  await opts.store.set(
    OFFLINE_GRANT_NS,
    opts.businessId,
    jsonEntry(value, { buster: GRANT_BUSTER, maxAgeMs: Math.max(life, 60_000), now: now() }),
  );
  return { kind: 'stored', verification };
}
