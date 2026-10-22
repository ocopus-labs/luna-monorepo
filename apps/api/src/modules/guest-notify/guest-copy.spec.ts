import { GUEST_EMAIL_MESSAGES, GUEST_PUSH_EVENTS } from '@ocopus/domain';
import { SERVER_LOCALES } from 'src/lib/i18n/locale';
import {
  GUEST_EMAIL_COPY,
  GUEST_EMAIL_KEYS,
  GUEST_SMS_COPY,
  guestPushBody,
} from './guest-copy';

/**
 * CX10 copy: every guest email and push renders in en/hi/mr, push bodies
 * carry the call number where an order is involved, and nothing on a lock
 * screen names an amount.
 */

const CTX = {
  business: 'Apla Adda',
  order: '42',
  delivery: false,
  trackUrl: 'https://luna.example/track/t',
  receiptUrl: 'https://luna.example/track/t/receipt',
  amount: '₹250.00',
  reason: 'Out of paneer',
  reply: 'Thank you for visiting!',
  reviewsUrl: 'https://luna.example/account/reviews',
  manageUrl: 'https://luna.example/account/notifications',
  when: 'Fri 24 Oct, 8:00 pm',
  partySize: 2,
  bookingUrl: 'https://luna.example/b/1',
};

const LOCALES = SERVER_LOCALES as readonly ('en' | 'hi' | 'mr')[];

describe('guest email copy', () => {
  it('has a key for every email message', () => {
    expect(Object.keys(GUEST_EMAIL_KEYS).sort()).toEqual(
      [...GUEST_EMAIL_MESSAGES].sort(),
    );
    expect(LOCALES).toEqual(expect.arrayContaining(['en', 'hi', 'mr']));
  });

  const cases = LOCALES.flatMap((l) =>
    GUEST_EMAIL_MESSAGES.map((m) => [l, m] as const),
  );
  it.each(cases)(
    '%s / %s renders non-empty subject, heading and paragraphs',
    (locale, message) => {
      const render = GUEST_EMAIL_COPY[locale][GUEST_EMAIL_KEYS[message]] as (
        c: typeof CTX,
      ) => {
        subject: string;
        heading: string;
        paragraphs: string[];
        actions: { url: string }[];
      };
      const copy = render(CTX);
      expect(copy.subject.trim()).not.toBe('');
      expect(copy.heading.trim()).not.toBe('');
      expect(copy.paragraphs.length).toBeGreaterThan(0);
      for (const p of copy.paragraphs) expect(p.trim()).not.toBe('');
      expect(JSON.stringify(copy)).not.toContain('undefined');
      expect(copy.actions.length).toBeGreaterThan(0);
    },
  );

  it.each(LOCALES)(
    '%s: order placed links the receipt; refund names the amount',
    (locale) => {
      const t = GUEST_EMAIL_COPY[locale];
      expect(t.orderPlaced(CTX).actions.map((a) => a.url)).toContain(
        CTX.receiptUrl,
      );
      expect(t.refundStarted(CTX).paragraphs.join(' ')).toContain(CTX.amount);
      expect(t.because(CTX.business)).toContain(CTX.business);
    },
  );
});

describe('guest push copy', () => {
  const cases = LOCALES.flatMap((l) =>
    GUEST_PUSH_EVENTS.map((e) => [l, e] as const),
  );
  it.each(cases)(
    '%s / %s renders non-empty, with the order label where it applies, and no ₹',
    (locale, event) => {
      const body = guestPushBody(event, locale, {
        order: '42',
        delivery: false,
        business: CTX.business,
        when: CTX.when,
      });
      expect(body.trim()).not.toBe('');
      expect(body).not.toContain('undefined');
      expect(body).not.toContain('₹');
      if (event.startsWith('order_') || event === 'refund_started')
        expect(body).toContain('#42');
      if (event === 'review_reply') expect(body).toContain(CTX.business);
      if (event.startsWith('booking_')) expect(body).toContain(CTX.when);
    },
  );

  it.each(LOCALES)(
    '%s: accepted differs for delivery and collection',
    (locale) => {
      expect(
        guestPushBody('order_accepted', locale, {
          order: '7',
          delivery: true,
          business: 'B',
        }),
      ).not.toBe(
        guestPushBody('order_accepted', locale, {
          order: '7',
          delivery: false,
          business: 'B',
        }),
      );
    },
  );
});

describe('guest SMS copy', () => {
  it.each(LOCALES)('%s rider link carries the URL once', (locale) => {
    const body = GUEST_SMS_COPY[locale].riderLink(
      'Apla Adda',
      'https://x.example/r/tok',
    );
    expect(body.split('https://x.example/r/tok').length).toBe(2);
  });
});
