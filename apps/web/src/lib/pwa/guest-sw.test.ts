import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { runInNewContext } from 'node:vm';
import { describe, expect, it, vi } from 'vitest';
import { swHeaders } from '../../../sw-headers.js';

/**
 * The guest notifications worker (CX10, `static/guest-sw.js`) is plain JS
 * served as is; this runs the real file in a VM with a fake worker scope.
 */
const source = readFileSync(fileURLToPath(new URL('../../../static/guest-sw.js', import.meta.url)), 'utf8');

type Listener = (event: Record<string, unknown>) => void;

function boot(origin = 'https://luna.menu', scope = 'https://luna.menu/') {
  const listeners = new Map<string, Listener>();
  const shown: { title: string; options: Record<string, unknown> }[] = [];
  const opened: string[] = [];
  const windows: { url: string; focus: ReturnType<typeof vi.fn> }[] = [];
  const self = {
    location: new URL(origin),
    registration: {
      scope,
      showNotification: vi.fn(async (title: string, options: Record<string, unknown>) => {
        shown.push({ title, options });
      }),
    },
    clients: { claim: vi.fn(async () => undefined) },
    skipWaiting: vi.fn(),
    addEventListener: (type: string, fn: Listener) => listeners.set(type, fn),
  };
  const clients = {
    matchAll: vi.fn(async () => windows),
    openWindow: vi.fn(async (url: string) => void opened.push(url)),
  };
  runInNewContext(source, { self, clients, URL });
  const fire = async (type: string, extra: Record<string, unknown> = {}) => {
    let pending: Promise<unknown> = Promise.resolve();
    listeners.get(type)!({ waitUntil: (p: Promise<unknown>) => (pending = p), ...extra });
    await pending;
  };
  return { listeners, shown, opened, windows, fire, self };
}

const pushEvent = (payload: unknown) => ({
  data: {
    json: () => {
      if (payload instanceof Error) throw payload;
      return payload;
    },
  },
});

describe('guest-sw.js', () => {
  it('has only push, click and lifecycle handlers: no fetch handler, no cache', () => {
    const { listeners } = boot();
    expect([...listeners.keys()].sort()).toEqual(['activate', 'install', 'notificationclick', 'push']);
    expect(source).not.toMatch(/caches\.|addEventListener\('fetch'/);
  });

  it('shows the pushed update: title, body, tag (renotify), language and link', async () => {
    const w = boot();
    await w.fire(
      'push',
      pushEvent({
        web_push: 8030,
        notification: {
          title: 'Apla Adda',
          body: 'Order #42 is on its way.',
          navigate: 'https://luna.menu/track/tok',
          tag: 'guest-order:o1',
          lang: 'hi',
        },
      }),
    );
    expect(w.shown).toHaveLength(1);
    expect(w.shown[0]!.title).toBe('Apla Adda');
    expect(w.shown[0]!.options).toMatchObject({
      body: 'Order #42 is on its way.',
      tag: 'guest-order:o1',
      renotify: true,
      lang: 'hi',
      data: { url: 'https://luna.menu/track/tok' },
    });
  });

  it('still shows something for a payload it can’t read', async () => {
    const w = boot();
    await w.fire('push', pushEvent(new Error('bad json')));
    expect(w.shown[0]!.title).toBe('Order update');
    expect(w.shown[0]!.options).toMatchObject({ data: { url: 'https://luna.menu/' } });
  });

  it('never opens a non-web link; http elsewhere falls back to the scope', async () => {
    const w = boot();
    await w.fire('push', pushEvent({ notification: { title: 't', navigate: 'javascript:alert(1)' } }));
    await w.fire('push', pushEvent({ notification: { title: 't', navigate: 'http://evil.test/x' } }));
    expect(w.shown.map((s) => (s.options.data as { url: string }).url)).toEqual(['https://luna.menu/', 'https://luna.menu/']);
  });

  it('a tap focuses the open tab on that link, else opens it', async () => {
    const w = boot();
    const close = vi.fn();
    await w.fire('notificationclick', { notification: { close, data: { url: 'https://luna.menu/track/tok' } } });
    expect(close).toHaveBeenCalled();
    expect(w.opened).toEqual(['https://luna.menu/track/tok']);

    const focus = vi.fn(async () => undefined);
    w.windows.push({ url: 'https://luna.menu/track/tok', focus });
    await w.fire('notificationclick', { notification: { close, data: { url: 'https://luna.menu/track/tok' } } });
    expect(focus).toHaveBeenCalled();
    expect(w.opened).toHaveLength(1);
  });

  it('is served no-cache with Service-Worker-Allowed', () => {
    const headers: Record<string, string> = {};
    swHeaders('/guest-sw.js?x=1', (k, v) => (headers[k] = v));
    expect(headers).toEqual({ 'cache-control': 'no-cache', 'service-worker-allowed': '/' });
  });
});
