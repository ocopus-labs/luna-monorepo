import { describe, expect, it, vi } from 'vitest';
import {
  createLiteTransport,
  errorHint,
  exceptionList,
  parseStack,
  sanitizeEvent,
  type CaptureLike,
} from '../src/product-analytics';

// PostHog plan PR 4: client errors (the app's own listener, no SDK
// extension) and session replay snapshots through `sanitizeEvent`.

const ORIGIN = 'https://app.example.in';
const ctx = (route: string | null = '/(protected)/[business]/[slug]/pos') => ({
  online: () => true,
  origin: ORIGIN,
  route: () => route,
});

describe('parseStack', () => {
  it('reads V8 frames, innermost last', () => {
    const frames = parseStack(
      [
        'TypeError: x is undefined',
        '    at pay (https://app.example.in/_app/immutable/chunks/pos.Bx1.js:10:20)',
        '    at async submit (https://app.example.in/_app/immutable/nodes/5.js:3:4)',
        '    at https://app.example.in/_app/immutable/entry/app.js:1:2',
      ].join('\n'),
    );
    expect(frames.map((f) => [f.function, f.lineno, f.colno])).toEqual([
      ['?', 1, 2],
      ['submit', 3, 4],
      ['pay', 10, 20],
    ]);
    expect(frames[2]).toMatchObject({
      filename: 'https://app.example.in/_app/immutable/chunks/pos.Bx1.js',
      platform: 'web:javascript',
      in_app: true,
    });
  });

  it('reads Gecko / WebKit frames', () => {
    const frames = parseStack(
      'pay@https://app.example.in/_app/a.js:5:6\n@https://app.example.in/_app/b.js:7:8',
    );
    expect(frames.map((f) => [f.function, f.filename.split('/').pop()])).toEqual([
      ['?', 'b.js'],
      ['pay', 'a.js'],
    ]);
  });
});

describe('client errors through sanitizeEvent', () => {
  it('turns the gate hint into a scrubbed $exception_list with raw frames', () => {
    const err = new TypeError('Asha 9876543210 asha@example.in failed');
    err.stack = [
      'TypeError: Asha 9876543210 asha@example.in failed',
      '    at pay (https://app.example.in/_app/immutable/chunks/pos.js?v=1#x:10:20)',
      '    at https://app.example.in/r/rohit-cafe/t/TABLECODE:1:2',
    ].join('\n');
    const input: CaptureLike = {
      event: '$exception',
      properties: {
        __error: errorHint(err, false, 'onerror'),
        __route: '/(protected)/[business]/[slug]/pos',
      },
    };
    const out = sanitizeEvent(input, ctx())!;
    const [ex] = out.properties.$exception_list as Record<string, unknown>[];
    const text = JSON.stringify(out);
    expect(ex!.type).toBe('TypeError');
    expect(text).not.toContain('9876543210');
    expect(text).not.toContain('asha@example.in');
    expect(text).not.toContain('rohit-cafe');
    expect(text).not.toContain('TABLECODE');
    expect(text).not.toContain('__error');
    expect(ex!.mechanism).toEqual({ handled: false, synthetic: false, type: 'onerror' });
    const frames = (ex!.stacktrace as { type: string; frames: Record<string, unknown>[] }).frames;
    expect((ex!.stacktrace as { type: string }).type).toBe('raw');
    expect(frames.map((f) => f.filename)).toEqual([
      'https://app.example.in',
      'https://app.example.in/_app/immutable/chunks/pos.js',
    ]);
    expect(out.properties.$current_url).toBe(`${ORIGIN}/[business]/[slug]/pos`);
  });

  it('a non-Error value and an unhandled rejection reason still make a report', () => {
    expect(exceptionList(errorHint('boom', false, 'onunhandledrejection'))[0]).toMatchObject({
      type: 'Error',
      value: 'boom',
    });
    expect(
      exceptionList(errorHint({ name: 'ApiError', message: 'x' }, true, 'generic'))[0],
    ).toMatchObject({
      type: 'ApiError',
    });
    expect(errorHint(undefined, false, 'onerror').value).toBe('Non-Error value thrown');
  });
});

describe('session replay snapshots through sanitizeEvent', () => {
  const snapshot = (data: unknown[]) => ({
    event: '$snapshot',
    properties: {
      distinct_id: 'user_1',
      $session_id: 's1',
      $window_id: 'w1',
      $snapshot_bytes: 1234,
      $snapshot_source: 'web',
      $snapshot_data: data,
      $current_url: 'https://app.example.in/restaurant/rohit-cafe/pos?t=TOKEN',
      title: 'Rohit Cafe',
    },
  });

  it('rebuilds every page URL from the route template and drops console, network and JSON-LD', () => {
    const out = sanitizeEvent(
      snapshot([
        {
          type: 4,
          data: {
            href: 'https://app.example.in/restaurant/rohit-cafe/pos?t=TOKEN',
            width: 1,
            height: 1,
          },
          timestamp: 1,
        },
        { type: 2, data: { node: { type: 0, childNodes: [] } }, timestamp: 2 },
        { type: 3, data: { source: 2, type: 1, id: 5, x: 1, y: 2 }, timestamp: 3 },
        {
          type: 5,
          data: {
            tag: '$url_changed',
            payload: { href: 'https://app.example.in/restaurant/rohit-cafe/orders/42' },
          },
          timestamp: 4,
        },
        { type: 5, data: { tag: '$json_ld', payload: { name: 'Rohit Cafe' } }, timestamp: 5 },
        {
          type: 6,
          data: { plugin: 'rrweb/console@1', payload: { payload: ['Asha'] } },
          timestamp: 6,
        },
        { type: 2, cv: '2024-10', data: 'compressed', timestamp: 7 },
      ]),
      ctx(),
    )!;
    const text = JSON.stringify(out);
    for (const secret of ['rohit-cafe', 'Rohit Cafe', 'TOKEN', 'Asha', '/orders/42']) {
      expect(text).not.toContain(secret);
    }
    const data = out.properties.$snapshot_data as { type: number; data: Record<string, unknown> }[];
    expect(data.map((r) => r.type)).toEqual([4, 2, 3, 5, 2]);
    expect(data[0]!.data.href).toBe(`${ORIGIN}/[business]/[slug]/pos`);
    expect(data[3]!.data).toEqual({
      tag: '$url_changed',
      payload: { href: `${ORIGIN}/[business]/[slug]/pos` },
    });
    expect(out.properties).toMatchObject({
      $session_id: 's1',
      $window_id: 'w1',
      $snapshot_bytes: 1234,
    });
    expect(out.properties.$current_url).toBeUndefined();
    expect(out.properties.title).toBeUndefined();
  });

  it('drops a snapshot with nothing left, and every snapshot offline', () => {
    expect(sanitizeEvent(snapshot([{ type: 6, data: {} }]), ctx())).toBeNull();
    expect(
      sanitizeEvent(snapshot([{ type: 2, data: {} }]), { ...ctx(), online: () => false }),
    ).toBeNull();
  });
});

describe('lite transport through a managed reverse proxy', () => {
  it('posts batches to <proxy>/batch/', async () => {
    const fetch = vi.fn(async () => new Response('{}'));
    const lite = createLiteTransport({
      key: 'phc_x',
      host: 'https://p.rohitk06.in/',
      online: () => true,
      sanitize: (e) => sanitizeEvent(e, ctx()),
      fetch: fetch as unknown as typeof globalThis.fetch,
      onHidden: () => () => undefined,
    });
    lite.identify('user_1', {
      platform: 'capacitor-android',
      distribution: 'sideload',
      locale: 'en',
    });
    lite.capture(
      '$exception',
      { __error: errorHint(new Error('x'), false, 'onerror') },
      new Date(),
    );
    await lite.flush();
    expect(fetch).toHaveBeenCalledWith('https://p.rohitk06.in/batch/', expect.anything());
    const body = JSON.parse(
      (fetch.mock.calls[0] as unknown as [string, RequestInit])[1].body as string,
    );
    expect(body.batch.map((e: { event: string }) => e.event)).toEqual(['$identify', '$exception']);
    lite.dispose();
  });
});
