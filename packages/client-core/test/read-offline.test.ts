import { describe, expect, it } from 'vitest';
import type { UiCapabilitySet } from '@ocopus/domain/browser';
import { aesGcmCipher, generateValueKey } from '../src/local/cipher';
import { createMemoryAdapter } from '../src/local/memory';
import { reconcileBusinessNamespace, readNamespaceOwner, wipeUser } from '../src/local/wipe';
import type { BusinessContext } from '../src/business/context';
import { ReadCache } from '../src/read/cache';
import {
  OFFLINE_READ_WINDOW_MS,
  buildOfflineSession,
  canReadOffline,
  persistOfflineSession,
  persistShell,
  readOfflineSession,
  readShell,
  toPersistedContext,
} from '../src/read/offline';
import { businessSignalHandlers } from '../src/read/events';
import { projectForPersist } from '../src/read/persist';

const H = 3_600_000;
const decoder = new TextDecoder();

function clock(start = 1_800_000_000_000) {
  let t = start;
  return { now: () => t, advance: (ms: number) => (t += ms) };
}

const context: BusinessContext = {
  business: {
    id: 'b1',
    slug: 'cafe',
    name: 'Cafe',
    type: 'restaurant',
    status: 'active',
    logo: 'https://res.cloudinary.com/c/image/upload/v1/business-logos/l.png',
    franchiseId: null,
    timezone: 'Asia/Kolkata',
    currency: 'INR',
    enabledFeatures: ['kds'],
    featureGraceExpiresAt: null,
    gst: true,
    fyStartMonth: 4,
    staffLanguage: null,
    palette: 'luna',
  },
  role: 'staff',
  tier: 'GROWTH',
  graceActive: false,
  subscription: {
    status: 'active',
    cancelAtPeriodEnd: true,
    currentPeriodEnd: '2026-11-01T00:00:00.000Z',
    planSlug: 'growth',
    planName: 'Growth',
    planFeatures: { kds: true },
  },
  billing: {
    tier: 'GROWTH',
    entitled: 'paid',
    planSlug: 'growth',
    planName: 'Growth',
    status: 'active',
    source: 'dodo',
    currentPeriodEnd: '2026-11-01T00:00:00.000Z',
    cancelAtPeriodEnd: true,
    trialEndsAt: null,
    compUntil: null,
    pastDueEndsAt: '2026-11-05T00:00:00.000Z',
    pendingPlanName: null,
    pendingPlanEffectiveAt: null,
    graceExpiresAt: null,
    grants: [],
    grantedTier: null,
    grantsValidUntil: null,
    endingGrants: [],
  },
} as BusinessContext;

const capabilities: UiCapabilitySet = {
  version: 'm1:c1',
  role: 'staff',
  tier: 'GROWTH',
  grace: false,
  allowed: ['pos.sell'] as UiCapabilitySet['allowed'],
  denied: {},
};

async function sealedCache(c = clock()) {
  const store = createMemoryAdapter();
  const key = await generateValueKey();
  const cache = new ReadCache({
    store,
    buster: 'v1',
    now: c.now,
    cipher: async () => aesGcmCipher(key, 'k1'),
  });
  return { store, cache, c };
}

describe('offline session projection (READ-08 gate)', () => {
  it('bounds the window by the session expiry and the 72 h offline window', () => {
    const now = 1_800_000_000_000;
    const base = { userId: 'u1', displayName: 'Ravi', businesses: [], now, skewMs: 0 };
    expect(buildOfflineSession({ ...base, sessionExpiresAt: now + 5 * H }).offlineReadUntil).toBe(
      now + 5 * H,
    );
    expect(
      buildOfflineSession({ ...base, sessionExpiresAt: new Date(now + 200 * H).toISOString() })
        .offlineReadUntil,
    ).toBe(now + OFFLINE_READ_WINDOW_MS);
    expect(buildOfflineSession({ ...base, sessionExpiresAt: null }).offlineReadUntil).toBe(
      now + OFFLINE_READ_WINDOW_MS,
    );
  });

  it('opens only for the last user, inside the window, for a business in the list', () => {
    const now = 1_800_000_000_000;
    const session = buildOfflineSession({
      userId: 'u1',
      displayName: 'Ravi',
      businesses: [{ id: 'b1', slug: 'cafe', type: 'restaurant', name: 'Cafe', role: 'staff' }],
      sessionExpiresAt: now + 10 * H,
      now,
      skewMs: 0,
    });
    expect(canReadOffline(session, { lastUser: 'u1', now, slug: 'cafe' })).toMatchObject({ ok: true });
    expect(canReadOffline(session, { lastUser: 'u2', now, slug: 'cafe' })).toEqual({
      ok: false,
      reason: 'other-user',
    });
    expect(canReadOffline(session, { lastUser: null, now })).toMatchObject({ ok: false });
    expect(canReadOffline(session, { lastUser: 'u1', now: now + 11 * H })).toEqual({
      ok: false,
      reason: 'expired',
    });
    expect(canReadOffline(session, { lastUser: 'u1', now, slug: 'other' })).toEqual({
      ok: false,
      reason: 'not-member',
    });
    expect(canReadOffline(null, { lastUser: 'u1', now })).toEqual({ ok: false, reason: 'none' });
  });

  it('is sealed in the user scope, carries no token or email, and goes with sign-out', async () => {
    const { store, cache, c } = await sealedCache();
    await cache.setUser('u1');
    const session = buildOfflineSession({
      userId: 'u1',
      displayName: 'Ravi',
      businesses: [{ id: 'b1', slug: 'cafe', type: 'restaurant', name: 'Cafe', role: 'staff' }],
      sessionExpiresAt: c.now() + 10 * H,
      now: cache.now(),
      skewMs: 0,
    });
    expect(await persistOfflineSession(cache, session)).toBe(true);
    const raw = await store.get({ scope: 'user', userId: 'u1', area: 'rc' }, 'session');
    expect(raw!.codec).toBe('json+aesgcm');
    expect(decoder.decode(raw!.payload)).not.toContain('Ravi');
    expect(JSON.stringify(session)).not.toMatch(/token|email|@/i);
    expect(await readOfflineSession(cache)).toEqual(session);
    // Past the window the entry is gone, not shown.
    c.advance(11 * H);
    expect(await readOfflineSession(cache)).toBeNull();
    await persistOfflineSession(cache, { ...session, offlineReadUntil: c.now() + H });
    await wipeUser(store, 'u1');
    expect(await readOfflineSession(cache)).toBeNull();
  });

  it('an offline start never lifts a 401 lock, and writes nothing', async () => {
    const { cache, c } = await sealedCache();
    await cache.setUser('u1');
    cache.openGate('b1', 'staff');
    await cache.write('b1', 'k', { a: 1 }, H);
    await cache.lock();
    await cache.setUser('u1', { offline: true });
    expect(cache.isLocked).toBe(true);
    expect(await readOfflineSession(cache)).toBeNull();
    // Unlocked only by a real sign-in.
    await cache.setUser('u1');
    expect(cache.isLocked).toBe(false);
    await cache.setUser('u1', { offline: true });
    cache.openGate('b1', 'staff');
    expect(await cache.write('b1', 'k2', { a: 2 }, H)).toBe(false);
    expect(await cache.writeUser('session', { a: 1 }, H)).toBe(false);
    expect((await cache.read<{ a: number }>('b1', 'k'))?.value).toEqual({ a: 1 });
    c.advance(1);
  });
});

describe('shell snapshot', () => {
  it('stores the context without billing dates or the plan source, and the capability set', async () => {
    const { store, cache } = await sealedCache();
    await cache.setUser('u1');
    await reconcileBusinessNamespace(store, 'u1', 'b1', { role: 'staff', capabilityHash: 'm1:c1' });
    cache.openGate('b1', 'staff');
    expect(await persistShell(cache, 'b1', { context, capabilities })).toBe(true);
    const projected = JSON.stringify(toPersistedContext(context));
    expect(projected).not.toMatch(/dodo|pastDueEndsAt|2026-11/);

    // A cold offline start: the gate opens for the stored owner.
    const owner = await readNamespaceOwner(store, 'u1', 'b1');
    expect(owner).toEqual({ role: 'staff', capabilityHash: 'm1:c1' });
    await cache.setUser('u1', { offline: true });
    cache.openGate('b1', owner!.role);
    const shell = await readShell(cache, 'b1');
    expect(shell!.context.business.slug).toBe('cafe');
    expect(shell!.context.role).toBe('staff');
    expect(shell!.context.billing.source).toBe('none');
    expect(shell!.context.subscription.cancelAtPeriodEnd).toBe(false);
    expect(shell!.capabilities).toEqual(capabilities);
    expect(await readShell(cache, 'b2')).toBeNull();
  });

  it('keeps the product flags (catalog keys only) through a cold offline start', async () => {
    const flagged = {
      ...context,
      flags: { replay_android: true, stray: 'x' },
    } as unknown as BusinessContext;
    expect(toPersistedContext(flagged).flags).toEqual({ replay_android: true });
    const projected = projectForPersist('shellContext', flagged, 'staff') as { flags?: unknown };
    expect(projected.flags).toEqual({ replay_android: true });

    const { store, cache } = await sealedCache();
    await cache.setUser('u1');
    await reconcileBusinessNamespace(store, 'u1', 'b1', { role: 'staff', capabilityHash: 'm1:c1' });
    cache.openGate('b1', 'staff');
    expect(await persistShell(cache, 'b1', { context: flagged, capabilities })).toBe(true);
    expect((await readShell(cache, 'b1'))!.context.flags).toEqual({ replay_android: true });

    // An older snapshot without flags reads as the defaults.
    expect(toPersistedContext(context).flags).toEqual({ replay_android: false });
  });

  it('persist projections cover the floor plan and the shell (part C)', () => {
    const floor = projectForPersist(
      'floorNoSecrets',
      { areas: [{ id: 'a1', tables: [{ id: 't1', qrToken: 'sec', reservations: [{ customerName: 'Asha' }] }] }] },
      'staff',
    );
    expect(JSON.stringify(floor)).not.toMatch(/sec|Asha/);
    const ctx = projectForPersist('shellContext', context, 'staff');
    expect(JSON.stringify(ctx)).not.toContain('dodo');
    const cap = projectForPersist('capabilitySet', { ...capabilities, extra: 'x' }, 'staff');
    expect(cap).toEqual(capabilities);
  });
});

describe('member:changed (BE-READ-05)', () => {
  it('reports the business whose membership moved, any business', () => {
    const seen: string[] = [];
    const signals = businessSignalHandlers({
      queryClient: {} as never,
      businessId: () => 'b1',
      onMemberChanged: (id) => seen.push(id),
    });
    signals.handlers['member:changed']!({ businessId: 'b2' });
    signals.handlers['member:changed']!({ nope: 1 });
    expect(seen).toEqual(['b2']);
  });
});
