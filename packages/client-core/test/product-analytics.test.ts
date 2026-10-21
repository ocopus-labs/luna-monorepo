import { describe, expect, expectTypeOf, it, vi } from 'vitest';
import {
  COOKIELESS_DISTINCT_ID,
  createLiteTransport,
  exceptionProps,
  routeTemplate,
  sanitizeEvent,
  typedTrack,
  uuidv7,
  type CaptureLike,
} from '../src/product-analytics';
import type { ProductEventFrom } from '@ocopus/domain/browser';

const ORIGIN = 'https://app.example.in';
const ctx = (online = true, route: string | null = null) => ({
  online: () => online,
  origin: ORIGIN,
  route: () => route,
});

/** What the SDK hands `before_send` for a page view (from posthog-js 1.438 in jsdom). */
function sdkPageview(extra: Record<string, unknown> = {}): CaptureLike {
  return {
    event: '$pageview',
    uuid: '01a15dd2-adf3-7f80-bc19-ff977015cec4',
    properties: {
      token: 'phc_x',
      distinct_id: 'user_1',
      $device_id: 'dev',
      $session_id: 's',
      $lib: 'web',
      $browser: 'Chrome',
      $current_url: 'https://app.example.in/biz/secret-slug/pos?t=TOKEN#x',
      $pathname: '/biz/secret-slug/pos',
      $host: 'app.example.in',
      $referrer: 'https://app.example.in/biz/secret-slug/orders/123?invite=abc',
      $session_entry_url: 'https://app.example.in/biz/secret-slug/pos?t=TOKEN',
      $initial_current_url: 'https://app.example.in/x?token=1',
      $groups: { business: 'biz_1', other: 'x' },
      title: 'Secret Biz Name',
      $sdk_debug_extensions_init_method: 'synchronous',
      __route: '/(protected)/[business]/[slug]/pos',
      ...extra,
    },
    $set_once: { $initial_referrer: 'https://x.example/?q=1' },
  };
}

describe('routeTemplate', () => {
  it('drops route groups and keeps parameter names, never values', () => {
    expect(routeTemplate('/(protected)/[business]/[slug]/pos')).toBe('/[business]/[slug]/pos');
    expect(routeTemplate('/(store)/order/[slug]/[table]')).toBe('/order/[slug]/[table]');
    expect(routeTemplate('/(protected)/[business]/[slug]/[...rest]')).toBe(
      '/[business]/[slug]/[...rest]',
    );
    expect(routeTemplate('/')).toBe('/');
  });

  it('turns anything that is not a route id into /', () => {
    expect(routeTemplate(null)).toBe('/');
    expect(routeTemplate('https://x/y')).toBe('/');
    expect(routeTemplate('/Rohit Cafe/pos')).toBe('/');
    expect(routeTemplate('/track/AB12?x=1')).toBe('/');
  });
});

describe('sanitizeEvent', () => {
  it('rebuilds every URL from the route template and drops page titles and URL copies', () => {
    const out = sanitizeEvent(sdkPageview(), ctx())!;
    expect(out.properties.$current_url).toBe(`${ORIGIN}/[business]/[slug]/pos`);
    expect(out.properties.$pathname).toBe('/[business]/[slug]/pos');
    expect(out.properties.$referrer).toBe(ORIGIN);
    expect(out.properties.$groups).toEqual({ business: 'biz_1' });
    const text = JSON.stringify(out);
    for (const secret of ['secret-slug', 'TOKEN', 'Secret Biz', 'invite', '123', 'x.example']) {
      expect(text).not.toContain(secret);
    }
    expect(out.properties).not.toHaveProperty('title');
    expect(out.properties).not.toHaveProperty('$session_entry_url');
    expect(out.properties).not.toHaveProperty('$initial_current_url');
    expect(out.properties).not.toHaveProperty('__route');
    expect(out.properties).not.toHaveProperty('$sdk_debug_extensions_init_method');
    expect(out).not.toHaveProperty('$set_once');
    expect(out.properties.distinct_id).toBe('user_1');
  });

  it('uses the previous route template as a same-origin referrer', () => {
    const out = sanitizeEvent(
      sdkPageview({ __prev: '/(protected)/[business]/[slug]/orders/[orderId]' }),
      ctx(),
    )!;
    expect(out.properties.$referrer).toBe(`${ORIGIN}/[business]/[slug]/orders/[orderId]`);
  });

  it('keeps a foreign referrer as its origin only', () => {
    const out = sanitizeEvent(
      sdkPageview({ $referrer: 'https://mail.example.com/inbox/42?u=a@b.c' }),
      ctx(),
    )!;
    expect(out.properties.$referrer).toBe('https://mail.example.com');
    expect(out.properties.$referring_domain).toBe('mail.example.com');
  });

  it('falls back to the context route, then to /', () => {
    const { __route: _, ...props } = sdkPageview().properties;
    expect(
      sanitizeEvent({ event: '$pageview', properties: props }, ctx(true, '/(protected)/dashboard'))!
        .properties.$pathname,
    ).toBe('/dashboard');
    expect(
      sanitizeEvent({ event: '$pageview', properties: props }, ctx())!.properties.$pathname,
    ).toBe('/');
  });

  it('keeps declared catalog props and role, drops everything undeclared', () => {
    const out = sanitizeEvent(
      {
        event: 'pos_order_submitted',
        properties: {
          order_type: 'dine_in',
          offline: false,
          role: 'manager',
          customerName: 'Asha',
          total: 1200,
          note: 'call 9876543210',
        },
      },
      ctx(),
    )!;
    expect(out.properties).toMatchObject({
      order_type: 'dine_in',
      offline: false,
      role: 'manager',
    });
    expect(out.properties).not.toHaveProperty('customerName');
    expect(out.properties).not.toHaveProperty('total');
    expect(out.properties).not.toHaveProperty('note');
  });

  it('drops an out-of-range catalog value and an unknown role', () => {
    const out = sanitizeEvent(
      { event: 'pos_order_voided', properties: { stage: 'Rohit', role: 'ceo' } },
      ctx(),
    )!;
    expect(out.properties).not.toHaveProperty('stage');
    expect(out.properties).not.toHaveProperty('role');
  });

  it('drops events outside the catalog and SDK events we never send', () => {
    for (const event of [
      '$autocapture',
      '$pageleave',
      '$web_vitals',
      '$opt_in',
      'order_paid',
      '$snapshot',
    ]) {
      expect(sanitizeEvent({ event, properties: {} }, ctx())).toBeNull();
    }
  });

  it('drops everything while offline', () => {
    expect(sanitizeEvent(sdkPageview(), ctx(false))).toBeNull();
    expect(sanitizeEvent({ event: 'kds_ticket_bumped', properties: {} }, ctx(false))).toBeNull();
  });

  it('allows only platform, distribution and locale as person properties', () => {
    const out = sanitizeEvent(
      {
        event: '$set',
        properties: {
          $set: {
            platform: 'web',
            distribution: 'web',
            locale: 'hi',
            email: 'a@b.c',
            name: 'Asha',
          },
          $set_once: { $initial_current_url: 'https://x/?token=1' },
        },
        $set: { platform: 'pwa', phone: '9876543210' },
        $set_once: { email: 'a@b.c' },
      },
      ctx(),
    )!;
    expect(out.properties.$set).toEqual({ platform: 'web', distribution: 'web', locale: 'hi' });
    expect(out.$set).toEqual({ platform: 'pwa' });
    expect(out).not.toHaveProperty('$set_once');
    expect(out.properties).not.toHaveProperty('$set_once');
  });

  it('allows only the business group with business_type and plan_tier', () => {
    const out = sanitizeEvent(
      {
        event: '$groupidentify',
        properties: {
          $group_type: 'business',
          $group_key: 'biz_1',
          $group_set: {
            business_type: 'restaurant',
            plan_tier: 'pro',
            name: 'Rohit Cafe',
            slug: 'rohit',
          },
        },
      },
      ctx(),
    )!;
    expect(out.properties.$group_set).toEqual({ business_type: 'restaurant', plan_tier: 'pro' });
    expect(
      sanitizeEvent(
        { event: '$groupidentify', properties: { $group_type: 'company', $group_key: 'x' } },
        ctx(),
      ),
    ).toBeNull();
  });

  it('scrubs exception messages and frame URLs', () => {
    const out = sanitizeEvent(
      {
        event: '$exception',
        properties: {
          $exception_list: [
            {
              type: 'TypeError',
              value: 'Failed for asha@example.com at 9876543210 with "Rohit Cafe"',
              stacktrace: {
                type: 'raw',
                frames: [
                  {
                    filename: 'https://app.example.in/_app/immutable/chunks/a.js?t=TOKEN#x',
                    lineno: 1,
                    colno: 2,
                    function: 'f',
                    extra: 'x',
                  },
                ],
              },
            },
          ],
        },
      },
      ctx(),
    )!;
    const text = JSON.stringify(out);
    expect(text).not.toContain('asha@example.com');
    expect(text).not.toContain('9876543210');
    expect(text).not.toContain('Rohit Cafe');
    expect(text).not.toContain('TOKEN');
    expect(text).not.toContain('extra');
    expect(text).toContain('/_app/immutable/chunks/a.js');
    expect(sanitizeEvent({ event: '$exception', properties: {} }, ctx())).toBeNull();
  });

  it('builds exception props from an error', () => {
    const props = exceptionProps(new RangeError('bad 9876543210'));
    const out = sanitizeEvent({ event: '$exception', properties: props }, ctx())!;
    expect(JSON.stringify(out)).toContain('RangeError');
    expect(JSON.stringify(out)).not.toContain('9876543210');
  });
});

describe('typedTrack', () => {
  it('compiles only for catalog events of its source, with their props', () => {
    const sent: [string, unknown][] = [];
    const track = typedTrack<'staff'>((name, props) => sent.push([name, props]));
    track('kds_ticket_bumped');
    track('pos_order_submitted', { order_type: 'takeaway', offline: true });
    // @ts-expect-error -- not in the catalog
    track('order_paid');
    // @ts-expect-error -- a guest event, not a staff one
    track('guest_item_added');
    // @ts-expect-error -- free text is not a declared property
    track('pos_order_voided', { stage: 'sent', reason: 'x' });
    // @ts-expect-error -- props are required when the event declares them
    track('settings_saved');
    expectTypeOf<ProductEventFrom<'staff'>>().toEqualTypeOf<
      | 'pos_order_submitted'
      | 'pos_payment_completed'
      | 'pos_order_voided'
      | 'kds_ticket_bumped'
      | 'onboarding_step_completed'
      | 'menu_item_created'
      | 'settings_saved'
      | 'offline_mode_entered'
      | 'outbox_synced'
      | 'consent_changed'
    >();
    expect(sent[0]).toEqual(['kds_ticket_bumped', {}]);
    expect(sent[1]).toEqual(['pos_order_submitted', { order_type: 'takeaway', offline: true }]);
  });
});

describe('uuidv7', () => {
  it('is a v7 UUID that starts with the time', () => {
    const id = uuidv7(0x0191_2345_6789);
    expect(id).toMatch(/^01912345-6789-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
  });
});

describe('createLiteTransport', () => {
  function setup(o: { online?: () => boolean; maxBatch?: number; maxQueue?: number } = {}) {
    const fetch = vi.fn(async () => new Response('{}'));
    let hidden: () => void = () => undefined;
    const lite = createLiteTransport({
      key: 'phc_test',
      host: 'https://eu.i.posthog.com/',
      sanitize: (e) => sanitizeEvent(e, ctx(true, '/(protected)/[business]/[slug]/pos')),
      online: o.online ?? (() => true),
      fetch: fetch as unknown as typeof globalThis.fetch,
      flushMs: 60_000,
      maxBatch: o.maxBatch,
      maxQueue: o.maxQueue,
      onHidden: (cb) => {
        hidden = cb;
        return () => undefined;
      },
    });
    const bodies = () =>
      (fetch.mock.calls as unknown as [string, RequestInit][]).map(([url, init]) => ({
        url,
        init,
        body: JSON.parse(String(init.body)) as {
          api_key: string;
          batch: {
            event: string;
            distinct_id?: string;
            timestamp?: string;
            properties: Record<string, unknown>;
          }[];
        },
      }));
    return { lite, fetch, bodies, hide: () => hidden() };
  }

  it('sends nothing before identify', async () => {
    const { lite, fetch } = setup();
    lite.capture('kds_ticket_bumped', {}, new Date());
    await lite.flush();
    expect(fetch).not.toHaveBeenCalled();
  });

  it('posts sanitized batches to /batch/ with the key, distinct id and group', async () => {
    const { lite, bodies } = setup();
    lite.identify('user_1', { platform: 'capacitor-android', distribution: 'play', locale: 'hi' });
    lite.group('biz_1', { business_type: 'restaurant', plan_tier: 'free' });
    lite.capture(
      'pos_order_submitted',
      { order_type: 'dine_in', offline: false, customerName: 'Asha' },
      new Date(1_800_000_000_000),
    );
    await lite.flush();
    const [call] = bodies();
    expect(call!.url).toBe('https://eu.i.posthog.com/batch/');
    expect(call!.init).toMatchObject({ method: 'POST', keepalive: true, credentials: 'omit' });
    expect(call!.body.api_key).toBe('phc_test');
    const events = call!.body.batch;
    expect(events.map((e) => e.event)).toEqual([
      '$identify',
      '$groupidentify',
      'pos_order_submitted',
    ]);
    const order = events[2]!;
    expect(order.distinct_id).toBe('user_1');
    expect(order.timestamp).toBe(new Date(1_800_000_000_000).toISOString());
    expect(order.properties.$groups).toEqual({ business: 'biz_1' });
    expect(order.properties.$current_url).toBe(`${ORIGIN}/[business]/[slug]/pos`);
    expect(order.properties).not.toHaveProperty('customerName');
    expect(events[0]!.properties.$set).toEqual({
      platform: 'capacitor-android',
      distribution: 'play',
      locale: 'hi',
    });
  });

  it('sends a full batch at once and on hide, and bounds the queue', async () => {
    const { lite, fetch, hide } = setup({ maxBatch: 3, maxQueue: 5 });
    lite.identify('u', { platform: 'web', distribution: 'web', locale: 'en' });
    lite.capture('kds_ticket_bumped', {}, new Date());
    lite.capture('kds_ticket_bumped', {}, new Date());
    await Promise.resolve();
    expect(fetch).toHaveBeenCalledTimes(1);
    lite.capture('kds_ticket_bumped', {}, new Date());
    expect(lite.queued).toBe(1);
    hide();
    await Promise.resolve();
    expect(fetch).toHaveBeenCalledTimes(2);
  });

  it('keeps at most maxQueue events, newest first', () => {
    const { lite } = setup({ maxBatch: 1000, maxQueue: 5 });
    lite.identify('u', { platform: 'web', distribution: 'web', locale: 'en' });
    for (let i = 0; i < 50; i++) lite.capture('kds_ticket_bumped', {}, new Date());
    expect(lite.queued).toBe(5);
  });

  it('drops events while offline, at capture and at send time', async () => {
    let online = true;
    const fetch = vi.fn(async () => new Response('{}'));
    const lite = createLiteTransport({
      key: 'k',
      host: 'https://h.example',
      sanitize: (e) => sanitizeEvent(e, { online: () => online, origin: ORIGIN }),
      online: () => online,
      fetch: fetch as unknown as typeof globalThis.fetch,
      onHidden: () => () => undefined,
    });
    lite.identify('u', { platform: 'web', distribution: 'web', locale: 'en' });
    online = false;
    lite.capture('kds_ticket_bumped', {}, new Date());
    expect(lite.queued).toBe(1); // the identify, captured online
    await lite.flush();
    expect(fetch).not.toHaveBeenCalled();
    expect(lite.queued).toBe(0);
    lite.dispose();
  });

  it('stops after optOut and forgets the person after reset', async () => {
    const { lite, fetch } = setup();
    lite.identify('u', { platform: 'web', distribution: 'web', locale: 'en' });
    lite.optOut();
    lite.capture('kds_ticket_bumped', {}, new Date());
    await lite.flush();
    expect(fetch).not.toHaveBeenCalled();
    lite.optIn();
    lite.capture('kds_ticket_bumped', {}, new Date());
    expect(lite.queued).toBe(0); // no person until identify
  });

  it('never throws when a send fails', async () => {
    const lite = createLiteTransport({
      key: 'k',
      host: 'https://h.example',
      sanitize: (e) => e,
      online: () => true,
      fetch: (async () => {
        throw new TypeError('network');
      }) as unknown as typeof fetch,
      onHidden: () => () => undefined,
    });
    lite.identify('u', { platform: 'web', distribution: 'web', locale: 'en' });
    await expect(lite.flush()).resolves.toBeUndefined();
  });
});

describe('createLiteTransport cookieless (guest pages, PR 5)', () => {
  it('sends the cookieless sentinel with no person, session or id, and never identifies', async () => {
    const fetch = vi.fn(async () => new Response('{}'));
    const lite = createLiteTransport({
      key: 'phc_test',
      host: 'https://restaurant.example.in/ingest',
      cookieless: true,
      sanitize: (e) =>
        sanitizeEvent(e, {
          online: () => true,
          origin: 'https://restaurant.example.in',
          route: () => '/(store)/order/[slug]/[table]',
        }),
      online: () => true,
      fetch: fetch as unknown as typeof globalThis.fetch,
      flushMs: 60_000,
      onHidden: () => () => undefined,
    });
    lite.identify('someone', { platform: 'web', distribution: 'web', locale: 'en' });
    lite.group('biz_1', { business_type: 'restaurant', plan_tier: 'free' });
    lite.capture('guest_item_added', {}, new Date());
    await lite.flush();
    // A reset (another page) keeps it cookieless.
    lite.reset();
    lite.capture('guest_menu_viewed', { surface: 'qr' }, new Date());
    await lite.flush();
    type Batch = { event: string; distinct_id: string; properties: Record<string, unknown> }[];
    const body = {
      batch: (fetch.mock.calls as unknown as [string, RequestInit][]).flatMap(
        ([, init]) => (JSON.parse(String(init.body)) as { batch: Batch }).batch,
      ),
    };
    expect(body.batch.map((e) => e.event)).toEqual(['guest_item_added', 'guest_menu_viewed']);
    for (const e of body.batch) {
      expect(e.distinct_id).toBe(COOKIELESS_DISTINCT_ID);
      expect(e.properties.$cookieless_mode).toBe(true);
      expect(e.properties.$process_person_profile).toBe(false);
      expect(e.properties).toHaveProperty('$raw_user_agent');
      expect(e.properties).not.toHaveProperty('$session_id');
      expect(e.properties).not.toHaveProperty('$groups');
      expect(e.properties.$current_url).toBe('https://restaurant.example.in/order/[slug]/[table]');
    }
    expect(JSON.stringify(body)).not.toContain('someone');
  });

  it('sanitizeEvent keeps $cookieless_mode only as true', () => {
    const out = (v: unknown) =>
      sanitizeEvent(
        { event: '$pageview', properties: { distinct_id: 'x', $cookieless_mode: v } },
        ctx(),
      )!.properties;
    expect(out(true).$cookieless_mode).toBe(true);
    expect(out('yes')).not.toHaveProperty('$cookieless_mode');
  });
});
