// @vitest-environment jsdom
// @vitest-environment-options { "url": "https://app.example.in/restaurant/rohit-cafe/pos?t=TOKEN#x" }
import { gunzipSync } from 'node:zlib';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

/**
 * The real posthog-js slim bundle in jsdom (PostHog plan PR 3): the options
 * we pass exist and do what we rely on: no `/flags` or remote config call,
 * no script loaded, nothing automatic, every event through `sanitizeEvent`,
 * and withdrawal clears PostHog's storage.
 */

/** One captured event as PostHog receives it. */
interface Captured {
  event?: string;
  unparsed?: string;
  properties: Record<string, unknown>;
}

interface Sent {
  url: string;
  body: Promise<string>;
}

/** The body as text (PostHog may gzip it: magic bytes 1f 8b). */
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
const sent: Sent[] = [];
const allowed = true;

beforeAll(() => {
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string | URL, init?: RequestInit) => {
      sent.push({ url: String(url), body: text(init?.body) });
      return new Response('{"status":1}', {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    }),
  );
  document.title = 'Rohit Cafe · POS';
});
afterAll(() => vi.unstubAllGlobals());

async function events(): Promise<Captured[]> {
  await new Promise((r) => setTimeout(r, 3_500)); // the SDK's batch timer
  const out: Captured[] = [];
  for (const s of sent.splice(0)) {
    // Each body is `{ api_key, batch: [...] }` (or an event, or a list).
    try {
      const parsed = JSON.parse(await s.body);
      out.push(
        ...(Array.isArray(parsed) ? parsed : Array.isArray(parsed.batch) ? parsed.batch : [parsed]),
      );
    } catch {
      out.push({ unparsed: s.url, properties: {} });
    }
  }
  return out;
}

describe('createPostHogTransport (posthog-js 1.438 slim, no external)', () => {
  it('sends only sanitized catalog events to /ingest, with nothing automatic', async () => {
    const { createPostHogTransport } = await import('./posthog-client');
    const t = createPostHogTransport({
      key: 'phc_testkey1234',
      apiHost: 'https://app.example.in/ingest',
      userId: 'user_1',
      sanitize: { online: () => true, origin: 'https://app.example.in', allowed: () => allowed },
    });
    t.identify('user_1', { platform: 'web', distribution: 'web', locale: 'en' });
    t.group('biz_1', { business_type: 'restaurant', plan_tier: 'free' });
    t.capture('$pageview', { __route: '/(protected)/[business]/[slug]/pos' }, new Date());
    t.capture(
      'pos_order_submitted',
      {
        order_type: 'dine_in',
        offline: false,
        customerName: 'Asha',
        __route: '/(protected)/[business]/[slug]/pos',
      },
      new Date(),
    );
    t.capture('order_paid', { amount: 100 }, new Date());
    document.body.innerHTML = '<button>Pay ₹1,200 for Asha</button>';
    document.querySelector('button')!.dispatchEvent(new MouseEvent('click', { bubbles: true }));

    const urls = (fetch as unknown as { mock: { calls: [string][] } }).mock.calls.map(([u]) =>
      String(u),
    );
    const list = await events();
    const all = [...urls, ...sent.map((s) => s.url)];
    for (const url of all)
      expect(url).toMatch(/^https:\/\/app\.example\.in\/ingest\/(e|i\/v0\/e|batch)\//);
    expect(all.some((u) => /flags|decide|config|array|static/.test(u))).toBe(false);

    const names = list.map((e) => e.event);
    expect(names).toContain('$pageview');
    expect(names).toContain('pos_order_submitted');
    expect(names).toContain('$groupidentify');
    expect(names).not.toContain('order_paid');
    expect(names).not.toContain('$autocapture');
    expect(names).not.toContain('$pageleave');
    const text = JSON.stringify(list);
    for (const secret of ['rohit-cafe', 'Rohit Cafe', 'TOKEN', 'Asha', '1,200'])
      expect(text).not.toContain(secret);
    const order = list.find((e) => e.event === 'pos_order_submitted')!;
    expect(order.properties.$current_url).toBe('https://app.example.in/[business]/[slug]/pos');
    expect(order.properties.distinct_id).toBe('user_1');
    expect(order.properties.$groups).toEqual({ business: 'biz_1' });

    // Withdrawn: nothing more leaves, and PostHog's storage is gone.
    expect(Object.keys(localStorage).some((k) => k.startsWith('ph_'))).toBe(true);
    t.optOut();
    t.capture('kds_ticket_bumped', {}, new Date());
    expect(await events()).toEqual([]);
    expect(Object.keys(localStorage).filter((k) => k.startsWith('ph_'))).toEqual([]);
    expect(Object.keys(sessionStorage).filter((k) => k.startsWith('ph_'))).toEqual([]);
  }, 20_000);
});
