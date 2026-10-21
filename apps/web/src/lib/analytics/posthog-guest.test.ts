// @vitest-environment jsdom
// @vitest-environment-options { "url": "https://restaurant.example.in/order/rohit-cafe/T7?t=SECRET" }
import { gunzipSync } from 'node:zlib';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

/**
 * PR 5 on the real posthog-js 1.438 slim bundle: a guest who chose Allow
 * gets the SDK in guest mode. Never identified (`person_profiles: 'never'`,
 * no bootstrap id, `identify` and `group` do nothing), a random anonymous
 * id kept in localStorage, events still through `sanitizeEvent`.
 */

interface Captured {
  event?: string;
  properties: Record<string, unknown>;
}

const bodies: Promise<string>[] = [];

async function text(body: unknown): Promise<string> {
  if (typeof body === 'string') return body;
  const b = body as { arrayBuffer?: () => Promise<ArrayBuffer>; byteLength?: number };
  const bytes =
    typeof b?.arrayBuffer === 'function'
      ? new Uint8Array(await b.arrayBuffer())
      : ArrayBuffer.isView(body)
        ? new Uint8Array(body.buffer, body.byteOffset, body.byteLength)
        : typeof b?.byteLength === 'number'
          ? new Uint8Array(body as ArrayBuffer)
          : new Uint8Array();
  return bytes[0] === 0x1f && bytes[1] === 0x8b
    ? gunzipSync(bytes).toString('utf8')
    : new TextDecoder().decode(bytes);
}

beforeAll(() => {
  vi.stubGlobal(
    'fetch',
    vi.fn(async (_url: string | URL, init?: RequestInit) => {
      bodies.push(text(init?.body));
      return new Response('{"status":1}', { status: 200 });
    }),
  );
});
afterAll(() => vi.unstubAllGlobals());

async function events(): Promise<Captured[]> {
  await new Promise((r) => setTimeout(r, 3_500)); // the SDK's batch timer
  const out: Captured[] = [];
  for (const b of bodies.splice(0)) {
    const raw = await b;
    if (!raw) continue;
    const parsed = JSON.parse(raw);
    out.push(
      ...(Array.isArray(parsed) ? parsed : Array.isArray(parsed.batch) ? parsed.batch : [parsed]),
    );
  }
  return out;
}

describe('createPostHogTransport in guest mode', () => {
  it('never identifies, keeps an anonymous id and sends route templates only', async () => {
    const { default: posthog } = await import('posthog-js/dist/module.slim.no-external');
    const { createPostHogTransport } = await import('./posthog-client');
    const t = createPostHogTransport({
      key: 'phc_testkey1234',
      apiHost: 'https://restaurant.example.in/ingest',
      guest: true,
      userId: '',
      sanitize: {
        online: () => true,
        origin: 'https://restaurant.example.in',
        allowed: () => true,
      },
    });
    expect(posthog.config.person_profiles).toBe('never');
    expect(posthog.config.bootstrap ?? {}).not.toHaveProperty('distinctID');

    t.identify('someone', { platform: 'web', distribution: 'web', locale: 'en' });
    t.group('biz_1', { business_type: 'restaurant', plan_tier: 'free' });
    t.capture('$pageview', { __route: '/(store)/order/[slug]/[table]' }, new Date());
    t.capture(
      'guest_item_added',
      { __route: '/(store)/order/[slug]/[table]', customerName: 'Asha' },
      new Date(),
    );

    const list = await events();
    const names = list.map((e) => e.event);
    expect(names).toEqual(['$pageview', 'guest_item_added']);
    const json = JSON.stringify(list);
    for (const secret of ['rohit-cafe', 'T7', 'SECRET', 'Asha', 'someone', 'biz_1'])
      expect(json).not.toContain(secret);
    const id = list[0]!.properties.distinct_id as string;
    expect(id).toMatch(/^[0-9a-f-]{36}$/);
    expect(list[1]!.properties.distinct_id).toBe(id);
    expect(list[1]!.properties.$process_person_profile).toBe(false);
    expect(list[1]!.properties.$current_url).toBe(
      'https://restaurant.example.in/order/[slug]/[table]',
    );
    expect(Object.keys(localStorage).some((k) => k.startsWith('ph_'))).toBe(true);
  }, 20_000);
});
