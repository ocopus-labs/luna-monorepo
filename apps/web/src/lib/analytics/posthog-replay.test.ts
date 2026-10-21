// @vitest-environment jsdom
// @vitest-environment-options { "url": "https://app.example.in/restaurant/rohit-cafe/pos?t=TOKEN" }
import { gunzipSync } from 'node:zlib';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

/**
 * Session replay on the real bundles (posthog-js 1.438 slim + the replay
 * chunk: `extension-bundles` + `lazy-recorder`) in jsdom (PR 4): the
 * recorder starts from our local replay settings (no `/flags` or remote
 * config call), what reaches `/s/` is masked and blocked (a guest's name,
 * phone and an amount on screen, in an input, in attributes and in a
 * private element never appear), every page URL in it is the route
 * template, and the recording pauses while a private dialog is open.
 */

const NAME = 'Asha Verma';
const PHONE = '9876543210';
const AMOUNT = '1,250.00';
const SECRETS = [NAME, 'Asha', PHONE, AMOUNT, 'rohit-cafe', 'Rohit Cafe', 'TOKEN', '4321'];

interface Sent {
  url: string;
  body: Promise<string>;
}
const sent: Sent[] = [];

/** The body as text (gzipped with `gzip-js`: an ArrayBuffer, or a Blob). */
async function text(body: unknown): Promise<string> {
  if (typeof body === 'string') return body;
  const bytes =
    body instanceof Blob
      ? await new Promise<Uint8Array>((resolve, reject) => {
          const reader = new FileReader();
          reader.onload = () => resolve(new Uint8Array(reader.result as ArrayBuffer));
          reader.onerror = () => reject(reader.error);
          reader.readAsArrayBuffer(body);
        })
      : ArrayBuffer.isView(body)
        ? new Uint8Array(body.buffer, body.byteOffset, body.byteLength)
        : Object.prototype.toString.call(body) === '[object ArrayBuffer]'
          ? new Uint8Array(body as ArrayBuffer)
          : new Uint8Array();
  return bytes[0] === 0x1f && bytes[1] === 0x8b
    ? gunzipSync(bytes).toString('utf8')
    : new TextDecoder().decode(bytes);
}

/** A replay record with its compressed payload (`cv`) inflated. */
function inflate(rec: Record<string, unknown>): unknown {
  if (rec.cv && typeof rec.data === 'string') {
    return {
      ...rec,
      data: JSON.parse(gunzipSync(Buffer.from(rec.data, 'latin1')).toString('utf8')),
    };
  }
  if (rec.cv && rec.data && typeof rec.data === 'object') {
    const d = { ...(rec.data as Record<string, unknown>) };
    for (const k of ['texts', 'attributes', 'removes', 'adds']) {
      if (typeof d[k] === 'string') {
        d[k] = JSON.parse(gunzipSync(Buffer.from(d[k] as string, 'latin1')).toString('utf8'));
      }
    }
    return { ...rec, data: d };
  }
  return rec;
}

async function snapshots(): Promise<{ urls: string[]; records: Record<string, unknown>[] }> {
  const urls: string[] = [];
  const records: Record<string, unknown>[] = [];
  for (const s of sent.splice(0)) {
    urls.push(s.url);

    let parsed: unknown;
    try {
      parsed = JSON.parse(await s.body);
    } catch {
      continue;
    }
    const list = (Array.isArray(parsed) ? parsed : [parsed]) as {
      event?: string;
      properties?: { $snapshot_data?: Record<string, unknown>[] };
    }[];
    for (const e of list) {
      if (e.event !== '$snapshot') continue;
      for (const r of e.properties?.$snapshot_data ?? [])
        records.push(inflate(r) as Record<string, unknown>);
    }
  }
  return { urls, records };
}

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

beforeAll(() => {
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string | URL, init?: RequestInit) => {
      sent.push({ url: String(url), body: text(init?.body) });
      return new Response('{"status":1}', { status: 200 });
    }),
  );
  document.title = 'Rohit Cafe · POS';
  // jsdom's page is never "visible"; the recorder waits for a page that was.
  Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'visible' });
  document.body.innerHTML = `
    <main>
      <h1>Order for ${NAME}</h1>
      <p class="phone">Call ${PHONE}</p>
      <p>Total ₹${AMOUNT}</p>
      <a href="/restaurant/rohit-cafe/orders/42" title="${NAME}" aria-label="Order of ${NAME}">Open</a>
      <input name="guest" value="${NAME}" placeholder="${PHONE}" />
      <div data-private><span>${AMOUNT}</span></div>
      <img src="https://cdn.example.in/rohit-cafe/logo.png" alt="Rohit Cafe" />
    </main>`;
});
afterAll(() => vi.unstubAllGlobals());

describe('session replay (real recorder, jsdom)', () => {
  it('records masked, blocked and templated, and pauses on a private dialog', async () => {
    const { default: posthog } = await import('posthog-js/dist/module.slim.no-external');
    const { createPostHogTransport } = await import('./posthog-client');
    const { replayExtensions } = await import('./replay');
    const t = createPostHogTransport({
      key: 'phc_testkey1234',
      apiHost: 'https://app.example.in/ingest',
      userId: 'user_1',
      sanitize: { online: () => true, origin: 'https://app.example.in', allowed: () => true },
      replay: { extensions: replayExtensions },
    });
    t.identify('user_1', { platform: 'web', distribution: 'web', locale: 'en' });
    expect(posthog.sessionRecordingStarted()).toBe(false); // the controller starts it, not the SDK
    t.replayContext!({ allowed: true, route: '/(protected)/[business]/[slug]/pos' });
    await wait(50);
    expect(posthog.sessionRecordingStarted()).toBe(true);

    // Something changes on screen, with more personal data.
    const row = document.createElement('p');
    row.textContent = `${NAME} paid ₹${AMOUNT}`;
    row.setAttribute('data-guest', PHONE);
    document.querySelector('main')!.append(row);
    (document.querySelector('input') as HTMLInputElement).value = `${PHONE} 4321`;
    document.querySelector('input')!.dispatchEvent(new Event('input', { bubbles: true }));
    // The recorder holds a session shorter than the 2 s minimum: change something after it.
    await wait(2_500);
    row.textContent = `${NAME} left a tip of ₹${AMOUNT}`;
    // Flushed on the recorder's next 2 s tick, then sent with the SDK's next batch.
    await wait(5_500);

    const first = await snapshots();
    expect(first.urls.some((u) => /\/ingest\/s\//.test(u))).toBe(true);
    expect(first.urls.some((u) => /flags|decide|config|array|static/.test(u))).toBe(false);
    const types = new Set(first.records.map((r) => r.type));
    expect(types.has(2)).toBe(true); // a full snapshot was sent (the check isn't vacuous)
    expect(types.has(3)).toBe(true); // and the changes after it
    const all = JSON.stringify(first.records);
    expect(all).toContain('"tagName":"main"'); // the DOM structure is there…
    for (const secret of SECRETS) expect(all, secret).not.toContain(secret); // …the data isn't
    // Every page URL left in the recording is masked or the route template.
    for (const rec of first.records) {
      const href = (rec.data as { href?: unknown; payload?: { href?: unknown } } | undefined)?.href;
      if (href !== undefined) expect(href).toBe('https://app.example.in/[business]/[slug]/pos');
    }
    expect(all).not.toContain('/restaurant/');
    // A blocked element keeps only its box (the replay shows a placeholder).
    expect(all).toContain('rr_width');
    expect(all).not.toContain('"rr_width":"*"');

    // A private dialog opens (a manager's PIN): the recording stops until it closes.
    const dialog = document.createElement('div');
    dialog.setAttribute('role', 'dialog');
    dialog.innerHTML = '<div data-private><button>1</button></div>';
    document.body.append(dialog);
    await wait(20);
    expect(posthog.sessionRecordingStarted()).toBe(false);
    dialog.remove();
    await wait(20);
    expect(posthog.sessionRecordingStarted()).toBe(true);

    // Offline (the gate no longer allows sending): it stops; back online it restarts.
    t.replayContext!({ allowed: false, route: '/(protected)/[business]/[slug]/pos' });
    expect(posthog.sessionRecordingStarted()).toBe(false);
    t.replayContext!({ allowed: true, route: '/(protected)/[business]/[slug]/kitchen-display' });
    expect(posthog.sessionRecordingStarted()).toBe(false);
    t.replayContext!({ allowed: true, route: '/(protected)/[business]/[slug]/pos' });
    expect(posthog.sessionRecordingStarted()).toBe(true);

    // Withdrawal: recording stops for good.
    t.optOut();
    expect(posthog.sessionRecordingStarted()).toBe(false);
  }, 30_000);
});
