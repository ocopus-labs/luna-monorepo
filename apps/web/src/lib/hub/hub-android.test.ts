import { generateKeyPairSync, sign as edSign } from 'node:crypto';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { HUB_HELD_CODE, OFFLINE_GRANT_ALG, syncReceiptSigningInput } from '@ocopus/domain/browser';

/**
 * NAT-13: the hub link in the Android app. The same `hubLink` the Windows
 * app runs, over `@ocopus/capacitor-hub` instead of Tauri commands: shared
 * devices follow the hub, personal devices and the browser never do; the
 * hub's authority, the lost link, held answers and labels reach the outbox
 * and the screens exactly as on Windows.
 */

const env = vi.hoisted(() => ({
  runtime: 'capacitor-android' as string,
  shared: { business: { id: 'biz-12345678' } } as { business: { id: string } } | null,
  online: false,
  /** The device's stored offline grant keys (null: no grant here). */
  grantKeys: null as unknown[] | null,
}));

type Listener = (payload: unknown) => void;
const plugin = vi.hoisted(() => {
  const listeners = new Map<string, Set<Listener>>();
  return {
    listeners,
    emit(name: string, payload: unknown) {
      for (const fn of listeners.get(name) ?? []) fn(payload);
    },
    clientStart: vi.fn(),
    clientStop: vi.fn(async () => undefined),
    clientStatus: vi.fn(),
    send: vi.fn(),
    label: vi.fn(),
    read: vi.fn(),
    setAddress: vi.fn(async () => undefined),
    addListener: vi.fn(async (name: string, fn: Listener) => {
      if (!listeners.has(name)) listeners.set(name, new Set());
      listeners.get(name)!.add(fn);
      return { remove: async () => void listeners.get(name)!.delete(fn) };
    }),
  };
});

vi.mock('@ocopus/capacitor-hub', () => ({ OcopusHub: plugin }));
vi.mock('$lib/platform', () => ({ IS_SPA: true }));
vi.mock('$lib/env', () => ({ publicEnv: () => ({ PUBLIC_OFFLINE_GRANT_KEYS: '' }) }));
vi.mock('$lib/local/store', () => ({ localAdapter: async () => ({}) }));
vi.mock('$lib/device/profile.svelte', () => ({ readShared: () => env.shared }));
vi.mock('$lib/offline/reachability.svelte', () => ({
  reachability: {
    get online() {
      return env.online;
    },
  },
}));
vi.mock('$lib/native/tauri', () => ({
  hubBridge: () => {
    throw new Error('the Android app must not load the Tauri bridge');
  },
}));
vi.mock('@ocopus/client-core', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@ocopus/client-core')>()),
  detectRuntime: () => env.runtime,
  readStoredGrant: async () =>
    env.grantKeys ? { v: 1, token: 't', keys: env.grantKeys, storedAt: 1 } : null,
}));

const { hubLink, hubRuntime } = await import('./hub.svelte');
const { printKotAtTill } = await import('./kot-policy');
const { parseHubEvent } = await import('$lib/native/capacitor-hub');
const { createHubFirstTransport } = await import('@ocopus/client-core');

const BIZ = 'biz-12345678';
const HUB = 'dev-hub-0001';
const tick = () => new Promise((r) => setTimeout(r, 0));
const connected = {
  state: 'connected',
  hubDeviceId: HUB,
  address: '192.168.1.20:47800',
  source: 'mdns',
};

describe('the hub link on Android (NAT-13)', () => {
  beforeEach(() => {
    hubLink.stop();
    plugin.listeners.clear();
    vi.clearAllMocks();
    env.runtime = 'capacitor-android';
    env.shared = { business: { id: BIZ } };
    env.online = false;
    env.grantKeys = null;
    plugin.clientStart.mockResolvedValue({ ...connected });
  });

  it('runs on a shared Android device only: never a personal device, another business or the browser', () => {
    expect(hubRuntime()).toBe('capacitor-android');
    expect(hubLink.supported(BIZ)).toBe(true);
    expect(hubLink.supported('biz-other-000')).toBe(false);
    env.shared = null; // an OFF-04b personal device: the hub doesn't trust it, the server never relays it
    expect(hubLink.supported(BIZ)).toBe(false);
    env.shared = { business: { id: BIZ } };
    env.runtime = 'web';
    expect(hubRuntime()).toBeNull();
    expect(hubLink.supported(BIZ)).toBe(false);
  });

  it('a personal device starts nothing (its outbox goes direct)', async () => {
    env.shared = null;
    await hubLink.start(BIZ);
    expect(plugin.clientStart).not.toHaveBeenCalled();
    expect(hubLink.sender(BIZ)).toBeNull();
  });

  it('follows the hub through the plugin and reads authority from its events', async () => {
    await hubLink.start(BIZ);
    expect(plugin.clientStart).toHaveBeenCalledWith({ businessId: BIZ });
    expect(hubLink.connected).toBe(true);
    expect(hubLink.hubAuthority).toBe(false);

    plugin.emit('hubEvent', {
      json: JSON.stringify({ type: 'authority', authority: 'hub', queued: 3 }),
    });
    expect(hubLink.authority).toBe('hub');
    expect(hubLink.queued).toBe(3);
    expect(hubLink.hubAuthority).toBe(true);
    expect(hubLink.holdsHeld).toBe(true);
    // "Offline — kitchen connected"
    expect(hubLink.indicator(true)).toBe('authority');
    expect(hubLink.indicator(false)).toBeNull();
  });

  it('a lost link drops what the hub said: "Kitchen link lost", KOTs forced at the till', async () => {
    await hubLink.start(BIZ);
    plugin.emit('hubEvent', {
      json: JSON.stringify({ type: 'authority', authority: 'hub', queued: 1 }),
    });
    expect(printKotAtTill()).toBe(true); // default on with a healthy hub too

    plugin.emit('hubStatus', { state: 'searching', hubDeviceId: HUB, address: null, source: null });
    expect(hubLink.lost).toBe(true);
    expect(hubLink.authority).toBeNull();
    expect(hubLink.hubAuthority).toBe(false);
    expect(hubLink.holdsHeld).toBe(false);
    expect(hubLink.indicator(true)).toBe('lost');
    expect(hubLink.sender(BIZ)).toBeNull();
    expect(printKotAtTill()).toBe(true);

    // Back: connected again, the hub repeats its authority on connect.
    plugin.emit('hubStatus', { ...connected });
    plugin.emit('hubEvent', {
      json: JSON.stringify({ type: 'authority', authority: 'draining', queued: 1 }),
    });
    expect(hubLink.lost).toBe(false);
    expect(hubLink.hubAuthority).toBe(true);
  });

  it('relays cloud and hub events to listeners, drops malformed ones', async () => {
    const seen: unknown[] = [];
    hubLink.onEvent((e) => seen.push(e));
    await hubLink.start(BIZ);
    plugin.emit('hubEvent', {
      json: JSON.stringify({ type: 'cloud', event: 'order:created', data: { id: 'o1' } }),
    });
    plugin.emit('hubEvent', { json: '{not json' });
    plugin.emit('hubEvent', { json: JSON.stringify({ nope: 1 }) });
    expect(seen).toEqual([{ type: 'cloud', event: 'order:created', data: { id: 'o1' } }]);
    expect(parseHubEvent(42)).toBeNull();
  });

  it('a 202 held answer through the plugin reaches the replayer; a LAN failure goes direct', async () => {
    await hubLink.start(BIZ);
    plugin.emit('hubEvent', {
      json: JSON.stringify({ type: 'authority', authority: 'hub', queued: 0 }),
    });
    const body = JSON.stringify({ commands: [{ id: 'c1' }, { id: 'c2' }] });
    const held = {
      hub: { authority: 'hub', hubDeviceId: HUB, queued: 2 },
      results: [
        { id: 'c1', outcome: 'held' },
        { id: 'c2', outcome: 'held' },
      ],
    };
    plugin.send.mockResolvedValueOnce({ status: 202, body: JSON.stringify(held) });
    const direct = { send: vi.fn(async () => ({ status: 200, body: { results: [] } })) };
    const transport = createHubFirstTransport(hubLink, direct, hubLink.checkReceipt);
    const res = await transport.send(BIZ, body);
    expect(plugin.send).toHaveBeenCalledWith({ businessId: BIZ, body });
    expect(res).toEqual({ status: 202, body: held });
    expect(direct.send).not.toHaveBeenCalled();
    expect(HUB_HELD_CODE).toBe('HUB_HELD');

    plugin.send.mockRejectedValueOnce(Object.assign(new Error('x'), { code: 'HUB_UNREACHABLE' }));
    await transport.send(BIZ, body);
    expect(direct.send).toHaveBeenCalledWith(BIZ, body);
  });

  it('a 200 from the hub without the cloud’s receipt is never trusted (no grant here): direct', async () => {
    await hubLink.start(BIZ);
    plugin.send.mockResolvedValueOnce({
      status: 200,
      body: JSON.stringify({ results: [{ id: 'c1', outcome: 'applied' }] }),
    });
    const direct = { send: vi.fn(async () => ({ status: 200, body: { results: [] } })) };
    const transport = createHubFirstTransport(hubLink, direct, hubLink.checkReceipt);
    await transport.send(BIZ, JSON.stringify({ commands: [{ id: 'c1' }] }));
    expect(direct.send).toHaveBeenCalledTimes(1);
  });

  it('a 200 from the hub with the cloud’s signed receipt is trusted; the wrong hub or commands go direct', async () => {
    const { publicKey, privateKey } = generateKeyPairSync('ed25519');
    const x = (publicKey.export({ format: 'jwk' }) as { x: string }).x;
    env.grantKeys = [{ kid: 'k1', kty: 'OKP', crv: 'Ed25519', alg: OFFLINE_GRANT_ALG, x }];
    await hubLink.start(BIZ);
    const results = [{ id: 'c1', outcome: 'applied' }];
    const signed = (via: string) => ({
      results,
      receipt: {
        kid: 'k1',
        sig: edSign(
          null,
          Buffer.from(syncReceiptSigningInput({ businessId: BIZ, via, results }), 'utf8'),
          privateKey,
        ).toString('base64url'),
      },
    });
    const direct = { send: vi.fn(async () => ({ status: 200, body: { results: [] } })) };
    const transport = createHubFirstTransport(hubLink, direct, hubLink.checkReceipt);
    const body = JSON.stringify({ commands: [{ id: 'c1' }] });

    plugin.send.mockResolvedValueOnce({ status: 200, body: JSON.stringify(signed(HUB)) });
    expect(await transport.send(BIZ, body)).toEqual({ status: 200, body: signed(HUB) });
    expect(direct.send).not.toHaveBeenCalled();

    // Signed for another hub: not this one's answer.
    plugin.send.mockResolvedValueOnce({
      status: 200,
      body: JSON.stringify(signed('dev-other-0002')),
    });
    await transport.send(BIZ, body);
    expect(direct.send).toHaveBeenCalledTimes(1);

    // Doesn't answer every command sent: direct.
    plugin.send.mockResolvedValueOnce({ status: 200, body: JSON.stringify(signed(HUB)) });
    await transport.send(BIZ, JSON.stringify({ commands: [{ id: 'c1' }, { id: 'c2' }] }));
    expect(direct.send).toHaveBeenCalledTimes(2);
  });

  it('labels and replica reads go through the plugin only under hub authority / while connected', async () => {
    await hubLink.start(BIZ);
    expect(await hubLink.label(BIZ, '2026-10-17')).toBeNull();
    expect(plugin.label).not.toHaveBeenCalled();
    plugin.emit('hubEvent', {
      json: JSON.stringify({ type: 'authority', authority: 'hub', queued: 0 }),
    });
    plugin.label.mockResolvedValueOnce({ label: 'H7' });
    expect(await hubLink.label(BIZ, '2026-10-17')).toBe('H7');
    expect(plugin.label).toHaveBeenCalledWith({ businessId: BIZ, day: '2026-10-17' });

    plugin.read.mockResolvedValueOnce({
      status: 200,
      body: JSON.stringify({ hubSeq: 4, rows: [] }),
    });
    expect(await hubLink.read(BIZ, null)).toEqual({ hubSeq: 4, rows: [] });
    expect(plugin.read).toHaveBeenCalledWith({ businessId: BIZ, since: null });
    plugin.read.mockResolvedValueOnce({
      status: 200,
      body: JSON.stringify({ hubSeq: 5, rows: [] }),
    });
    await hubLink.read(BIZ, 4);
    expect(plugin.read).toHaveBeenLastCalledWith({ businessId: BIZ, since: 4 });
  });

  it('no hub designated, or a plugin that can’t start (Android 9, no grant list yet): nothing changes', async () => {
    plugin.clientStart.mockResolvedValueOnce({
      state: 'none',
      hubDeviceId: null,
      address: null,
      source: null,
    });
    await hubLink.start(BIZ);
    expect(hubLink.designated).toBe(false);
    expect(hubLink.sender(BIZ)).toBeNull();
    hubLink.stop();
    plugin.clientStart.mockRejectedValueOnce(
      Object.assign(new Error('old'), { code: 'HUB_UNSUPPORTED' }),
    );
    await hubLink.start(BIZ);
    expect(hubLink.client?.state).toBe('none');
    expect(hubLink.lost).toBe(false);
  });

  it('Android is never the hub: serving is refused and stopping stops the plugin link', async () => {
    const { hubBridge } = await import('$lib/native/capacitor-hub');
    await expect(hubBridge().serveStart(BIZ)).rejects.toMatchObject({ code: 'HUB_UNSUPPORTED' });
    expect(await hubBridge().serveStatus()).toBeNull();
    await hubLink.start(BIZ);
    hubLink.stop();
    await tick();
    expect(plugin.clientStop).toHaveBeenCalled();
    await hubLink.setAddress('192.168.1.20').catch(() => undefined);
  });

  it('a typed address goes to the plugin for this business', async () => {
    await hubLink.start(BIZ);
    await hubLink.setAddress('192.168.1.20');
    expect(plugin.setAddress).toHaveBeenCalledWith({ businessId: BIZ, address: '192.168.1.20' });
  });
});
