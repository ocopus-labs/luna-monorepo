/* eslint-disable @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-argument, @typescript-eslint/no-unused-vars -- hand-built async mocks are untyped */
import { PUSH_EVENT_KEYS, type PushEventKey } from '@ocopus/domain';
import {
  buildCapSummaryContent,
  buildPushContent,
  buildTestContent,
  pushTopic,
  type PushBusinessRef,
  type PushContent,
  type PushContext,
} from './push-payload';
import { renderApns, renderFcm, renderWebPush } from './push-render';

/**
 * The money rule and D-B7, proven by a fixture scan (native-apps-brief
 * §10.2 "no money in any payload"): a fixture order full of money and PII
 * goes through the same field-by-field copy the fan-out uses, for every
 * event, and every channel's rendered bytes are scanned.
 */

const BUSINESS: PushBusinessRef = {
  id: 'biz-1',
  name: 'Spice Route',
  type: 'restaurant',
  slug: 'spice-route',
};

/** What an order row looks like to the fan-out: money, customer, items. */
const FIXTURE_ORDER = {
  id: 'ord-1',
  orderNumber: 'ORD-20261013-0041',
  dailyNumber: 41,
  tableNumber: '4',
  orderSource: 'customer_qr',
  orderType: 'dine_in',
  customerInfo: {
    name: 'Priya Sharma',
    phone: '+919876543210',
    email: 'priya@example.test',
  },
  pricing: { subtotal: 1180.5, tax: 59.03, total: 1239.53, currency: 'INR' },
  balanceDue: 1239.53,
  items: [
    {
      name: 'Paneer Tikka Masala',
      quantity: 2,
      price: 349,
      notes: 'no onion, allergy',
    },
    { name: 'Garlic Naan', quantity: 1, price: 60 },
  ],
  deliveryAddress: '12 MG Road, Bengaluru',
};

/** The fan-out's copy (push-dispatch `loadContext`): ids, label, counts only. */
function contextFor(event: PushEventKey): PushContext {
  const o = FIXTURE_ORDER;
  const order = {
    orderId: o.id,
    orderLabel: String(o.dailyNumber),
    tableLabel: `Table ${o.tableNumber}`,
    itemCount: o.items.reduce((n, i) => n + i.quantity, 0),
  };
  switch (event) {
    case 'qr_waiting':
      return { event, business: BUSINESS, ...order, waitingCount: 2 };
    case 'manager_approval':
      return { event, business: BUSINESS, ...order, waitingMinutes: 3 };
    case 'order_ready':
      return { event, business: BUSINESS, ...order };
    case 'count_variance':
      return { event, business: BUSINESS, countId: 'cnt-1', countNumber: 12 };
    case 'low_stock':
      return {
        event,
        business: BUSINESS,
        lowItems: ['Paneer', 'Milk', 'Cream'],
      };
    case 'waiter_call':
      return {
        event,
        business: BUSINESS,
        requestId: 'req-1',
        requestKind: 'bill',
        tableLabel: 'Table 4',
      };
    case 'daily_summary':
      return { event, business: BUSINESS, businessDay: '2026-10-12' };
    case 'approval_request':
      return { event, business: BUSINESS, requestId: 'mar-1' };
    case 'device_attention':
      return {
        event,
        business: BUSINESS,
        deviceName: 'Counter 1',
        deviceIssue: 'printer_offline',
      };
  }
}

const ORIGIN = 'https://app.example.in';
const NOW = new Date('2026-10-13T08:00:00Z');
const FCM_TOKEN = 'fcm-token:APA91b' + 'x'.repeat(140);
const APNS_TOKEN = 'a'.repeat(64);

/** Every rendered byte for one content: Web Push, FCM, APNs. */
function allRendered(content: PushContent): string[] {
  const web = renderWebPush(content);
  const apns = renderApns(content, 'com.ocopuslabs.luna');
  return [
    web.payload,
    JSON.stringify(web.options),
    JSON.stringify(renderFcm(content, FCM_TOKEN)).replace(FCM_TOKEN, ''),
    apns.body,
    JSON.stringify(apns.headers),
  ];
}

/** Anything that looks like an amount: ₹, Rs, INR, currency words, or a decimal. */
const MONEY =
  /₹|\bRs\.?\b|\bINR\b|rupee|\btotal\b|\bamount\b|\bpaid\b|\bdue\b|\d+\.\d{2}\b|1239|1180|349\b/i;
const PII = [
  'Priya',
  'Sharma',
  '9876543210',
  'priya@example.test',
  'MG Road',
  'Paneer Tikka',
  'Garlic Naan',
  'allergy',
  'no onion',
];

describe('push payloads: the money rule and no PII (fixture scan)', () => {
  it.each(PUSH_EVENT_KEYS)(
    '%s carries no amount and no customer data on any channel',
    (event) => {
      const content = buildPushContent(contextFor(event), ORIGIN, NOW);
      for (const bytes of allRendered(content)) {
        expect(bytes).not.toMatch(MONEY);
        for (const needle of PII) expect(bytes).not.toContain(needle);
      }
    },
  );

  it('the cap summary and the test push carry no business figures either', () => {
    for (const content of [
      buildCapSummaryContent(BUSINESS, 'Luna', ORIGIN, NOW),
      buildTestContent('Luna', ORIGIN, NOW),
    ]) {
      for (const bytes of allRendered(content))
        expect(bytes).not.toMatch(MONEY);
    }
  });

  it('E7 lock-screen text is only "summary is ready · business", never figures', () => {
    const c = buildPushContent(contextFor('daily_summary'), ORIGIN, NOW);
    expect(c.title).toBe("Yesterday's summary is ready");
    expect(c.body).toBe('Spice Route');
  });

  it('E8 says only that a till is waiting and opens Owner home on that request', () => {
    const c = buildPushContent(contextFor('approval_request'), ORIGIN, NOW);
    expect(c.title).toBe('Approval requested');
    expect(c.body).toBe('A till at Spice Route is waiting for your approval.');
    expect(c.body).not.toMatch(/%|discount|off/i);
    expect(c.path).toBe('/restaurant/spice-route/owner?approval=mar-1');
    expect(c.androidChannel).toBe('approvals');
    expect(c.timeSensitive).toBe(true);
    expect(c.tag).toBe('approve:mar-1');
  });

  it('the context type itself has no money or customer field', () => {
    // Compile-time guard, asserted at runtime over a full context.
    const keys = Object.keys({
      ...contextFor('qr_waiting'),
      ...contextFor('count_variance'),
      ...contextFor('waiter_call'),
    });
    for (const k of keys)
      expect(k).not.toMatch(/total|amount|price|customer|phone|name$/i);
  });
});

/** Money words in Hindi and Marathi (rupee, total, amount, paid, due). */
const MONEY_DEVANAGARI =
  /रुपय|रुपये|कुल राशि|राशि|रक्कम|एकूण|भुगतान किया|बकाया|थकबाकी/;

describe('push payloads in Hindi and Marathi (i18n PR 5)', () => {
  const LOCALES = ['en', 'hi', 'mr'] as const;

  it.each(
    LOCALES.flatMap((locale) =>
      PUSH_EVENT_KEYS.map((event) => [locale, event] as const),
    ),
  )('%s %s: no amount and no customer data on any channel', (locale, event) => {
    const content = buildPushContent(contextFor(event), ORIGIN, NOW, locale);
    expect(content.lang).toBe(locale);
    for (const bytes of allRendered(content)) {
      expect(bytes).not.toMatch(MONEY);
      expect(bytes).not.toMatch(MONEY_DEVANAGARI);
      for (const needle of PII) expect(bytes).not.toContain(needle);
    }
  });

  it.each(LOCALES)(
    '%s: the cap summary and the test push carry no figures',
    (locale) => {
      for (const content of [
        buildCapSummaryContent(BUSINESS, 'Luna', ORIGIN, NOW, locale),
        buildTestContent('Luna', ORIGIN, NOW, locale),
      ]) {
        expect(content.lang).toBe(locale);
        for (const bytes of allRendered(content)) {
          expect(bytes).not.toMatch(MONEY);
          expect(bytes).not.toMatch(MONEY_DEVANAGARI);
        }
      }
    },
  );

  it('golden copy for every event in en, hi and mr', () => {
    const golden = Object.fromEntries(
      LOCALES.map((locale) => [
        locale,
        Object.fromEntries(
          PUSH_EVENT_KEYS.map((event) => {
            const c = buildPushContent(contextFor(event), ORIGIN, NOW, locale);
            return [event, `${c.title} | ${c.body}`];
          }),
        ),
      ]),
    );
    expect(golden).toMatchSnapshot();
  });

  it('only the words change: tag, topic, path, urgency and data are the same in every language', () => {
    for (const event of PUSH_EVENT_KEYS) {
      const en = buildPushContent(contextFor(event), ORIGIN, NOW, 'en');
      for (const locale of ['hi', 'mr'] as const) {
        const other = buildPushContent(contextFor(event), ORIGIN, NOW, locale);
        const strip = ({ title, body, lang, ...rest }: PushContent) => rest;
        expect(strip(other)).toEqual(strip(en));
        expect(other.title).not.toBe(en.title);
      }
    }
  });

  it('Web Push carries the recipient language in `lang`', () => {
    const c = buildPushContent(contextFor('order_ready'), ORIGIN, NOW, 'mr');
    const payload = JSON.parse(renderWebPush(c).payload);
    expect(payload.notification.lang).toBe('mr');
    expect(c.title).toBe('सर्व्ह करण्यास तयार · टेबल 4');
    expect(c.body).toBe('#41 पासवर तयार आहे.');
  });
});

describe('push payloads: shape', () => {
  it('builds the deep link from the frontend origin and a route we own', () => {
    const c = buildPushContent(contextFor('qr_waiting'), `${ORIGIN}/`, NOW);
    expect(c.path).toBe(
      '/restaurant/spice-route/orders/pending-approval?focus=ord-1',
    );
    expect(c.url).toBe(
      `${ORIGIN}/restaurant/spice-route/orders/pending-approval?focus=ord-1`,
    );
    expect(buildPushContent(contextFor('order_ready'), ORIGIN, NOW).path).toBe(
      '/restaurant/spice-route/orders/ord-1',
    );
  });

  it('uses short base64url topics (RFC 8030: ≤ 32)', () => {
    for (const event of PUSH_EVENT_KEYS) {
      const t = buildPushContent(contextFor(event), ORIGIN, NOW).topic;
      expect(t).toMatch(/^[A-Za-z0-9_-]{1,32}$/);
    }
    expect(pushTopic('qr:biz-1')).toBe(pushTopic('qr:biz-1'));
  });

  it('keeps every Web Push payload under 1 KB and every FCM body under 4 KB', () => {
    for (const event of PUSH_EVENT_KEYS) {
      const c = buildPushContent(contextFor(event), ORIGIN, NOW);
      expect(Buffer.byteLength(renderWebPush(c).payload)).toBeLessThan(1024);
      expect(
        Buffer.byteLength(JSON.stringify(renderFcm(c, FCM_TOKEN))),
      ).toBeLessThan(4096);
    }
  });

  it('E1 coalesces: one tag per business, the waiting count in the body and badge', () => {
    const c = buildPushContent(contextFor('qr_waiting'), ORIGIN, NOW);
    expect(c.tag).toBe('qr-waiting:biz-1');
    expect(c.body).toBe('#41 · 3 items. 2 orders waiting to accept.');
    expect(c.title).toBe('QR order · Table 4');
    expect(c.badge).toBe(2);
  });

  it('FCM: notification message on the event channel, HIGH for time-sensitive', () => {
    const c = buildPushContent(contextFor('qr_waiting'), ORIGIN, NOW);
    const m = renderFcm(c, FCM_TOKEN).message as Record<string, any>;
    expect(m.notification).toEqual({ title: c.title, body: c.body });
    expect(m.android.priority).toBe('HIGH');
    expect(m.android.notification.channel_id).toBe('orders');
    expect(m.android.ttl).toBe('600s');
    expect(m.data).toMatchObject({
      event: 'qr_waiting',
      businessId: 'biz-1',
      url: c.path,
    });
    for (const v of Object.values(m.data)) expect(typeof v).toBe('string');
    const summary = renderFcm(
      buildPushContent(contextFor('daily_summary'), ORIGIN, NOW),
      FCM_TOKEN,
    ).message as Record<string, any>;
    expect(summary.android.priority).toBe('NORMAL');
    expect(summary.android.notification.channel_id).toBe('summaries');
  });

  it('APNs: alert, thread-id, time-sensitive for E1, collapse id, priority', () => {
    const c = buildPushContent(contextFor('qr_waiting'), ORIGIN, NOW);
    const r = renderApns(c, 'com.ocopuslabs.luna');
    const body = JSON.parse(r.body);
    expect(body.aps['interruption-level']).toBe('time-sensitive');
    expect(body.aps['thread-id']).toBe(c.tag);
    expect(body.url).toBe(c.path);
    expect(r.headers['apns-priority']).toBe('10');
    expect(r.headers['apns-topic']).toBe('com.ocopuslabs.luna');
    expect(
      Buffer.byteLength(r.headers['apns-collapse-id']),
    ).toBeLessThanOrEqual(64);
    const summary = renderApns(
      buildPushContent(contextFor('daily_summary'), ORIGIN, NOW),
      'x',
    );
    expect(JSON.parse(summary.body).aps.sound).toBeUndefined();
    expect(summary.headers['apns-priority']).toBe('5');
  });

  it('Web Push: the Declarative Web Push shape with TTL, urgency and topic', () => {
    const c = buildPushContent(contextFor('order_ready'), ORIGIN, NOW);
    const r = renderWebPush(c);
    const p = JSON.parse(r.payload);
    expect(p.web_push).toBe(8030);
    expect(p.notification.navigate).toBe(c.url);
    expect(p.ocopus).toMatchObject({
      v: 1,
      event: 'order_ready',
      orderId: 'ord-1',
    });
    expect(r.options).toEqual({ TTL: 300, urgency: 'high', topic: c.topic });
  });
});
