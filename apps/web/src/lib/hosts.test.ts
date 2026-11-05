/* eslint-disable no-restricted-syntax -- pins that API paths are never guest pages; nothing here calls the API */
import { describe, expect, it } from 'vitest';
import {
  fromGuestPath,
  guestAwarePath,
  guestHostServes,
  guestLink,
  resolveHost,
  toGuestPath,
  type HostConfig,
} from './hosts';

const GUEST: HostConfig = { guestOrigin: 'https://luna.menu', appOrigin: 'https://app.luna.com' };
const SINGLE: HostConfig = { guestOrigin: '', appOrigin: '' };
const u = (href: string) => new URL(href);

describe('resolveHost (PR D1)', () => {
  it('is single-origin when no guest origin is configured, whatever the host', () => {
    expect(resolveHost(u('http://localhost:5173/order/x/1'), SINGLE).kind).toBe('single');
    expect(resolveHost(u('https://luna.menu/'), SINGLE).kind).toBe('single');
  });

  it('only the configured guest host is the guest host (case-insensitive, port counts)', () => {
    expect(resolveHost(u('https://luna.menu/t/ABC'), GUEST).kind).toBe('guest');
    expect(resolveHost(u('https://LUNA.menu/x'), GUEST).kind).toBe('guest');
    // The protocol behind a proxy may differ; the host decides.
    expect(resolveHost(u('http://luna.menu/x'), GUEST).kind).toBe('guest');
    expect(resolveHost(u('https://luna.menu:8443/x'), GUEST).kind).toBe('app');
    expect(resolveHost(u('https://app.luna.com/x'), GUEST).kind).toBe('app');
    // No look-alike or unknown host becomes a guest host (no fallback tenant).
    expect(resolveHost(u('https://luna.menu.evil.test/x'), GUEST).kind).toBe('app');
    expect(resolveHost(u('https://evil.test/x'), GUEST).kind).toBe('app');
  });

  it('two local hosts can stand in for the two domains', () => {
    const local: HostConfig = {
      guestOrigin: 'http://127.0.0.1:5290',
      appOrigin: 'http://localhost:5290',
    };
    expect(resolveHost(u('http://127.0.0.1:5290/x'), local).kind).toBe('guest');
    expect(resolveHost(u('http://localhost:5290/x'), local).kind).toBe('app');
  });
});

describe('fromGuestPath: the reroute table on the guest host', () => {
  it.each([
    ['/cafe-one', '/order-online/cafe-one'],
    ['/cafe-one/', '/order-online/cafe-one'],
    ['/cafe-one/checkout', '/order-online/cafe-one/checkout'],
    ['/cafe-one/account', '/order-online/cafe-one/account'],
    ['/cafe-one/T1', '/order/cafe-one/T1'],
    ['/cafe-one/T%201', '/order/cafe-one/T%201'],
    ['/cafe-one/T1/checkout', '/order/cafe-one/T1/checkout'],
    ['/track/abc_DEF-123', '/order/track/abc_DEF-123'],
    // Customer app pages of a business (consumer-pages-plan v2 §5.3, CX1).
    ['/cafe-one/home', '/order-online/cafe-one/home'],
    ['/cafe-one/order', '/order-online/cafe-one/order'],
    ['/cafe-one/menu', '/order-online/cafe-one/menu'],
    ['/cafe-one/reviews', '/order-online/cafe-one/reviews'],
    ['/cafe-one/book', '/order-online/cafe-one/book'],
    ['/cafe-one/cart', '/order-online/cafe-one/cart'],
    ['/cafe-one/i/item-42', '/order-online/cafe-one/i/item-42'],
    // Token short links: rider, waitlist, booking, statement (RX-69).
    ['/r/RiderTok_1', '/rider/RiderTok_1'],
    ['/w/WaitTok-2', '/waitlist/track/WaitTok-2'],
    ['/b/BookTok3', '/booking/BookTok3'],
    ['/s/StmtTok_4-x', '/statement/StmtTok_4-x'],
    ['/e/EstTok_4-x', '/estimate/EstTok_4-x'],
    // CX4: the printable receipt under the order tracker.
    ['/track/abc_DEF-123/receipt', '/order/track/abc_DEF-123/receipt'],
  ])('%s → %s', (path, route) => {
    expect(fromGuestPath(path)).toBe(route);
  });

  it('/ is the customer hub (CX3)', () => {
    expect(fromGuestPath('/')).toBe('/hub');
  });

  it.each([
    ['/t/K7Q2M9XD'],
    ['/order/cafe-one/T1'],
    ['/order-online/cafe-one'],
    ['/order/track/abc'],
    ['/privacy/cafe-one'],
    ['/privacy/request'],
    ['/maintenance'],
    ['/credits'],
    ['/api/v1/public/qr/x'],
    ['/_app/immutable/x.js'],
    ['/favicon.svg'],
    ['/manifest.webmanifest'],
    ['/cafe-one/T1/extra/deep'],
    ['/cafe-one/checkout/checkout'],
    ['/cafe-one/T1/receipt'],
    ['/cafe-one/file.txt'],
    ['/track/a/b'],
    // Only the tracker has a receipt page, and only one level of it.
    ['/track/a/receipt/x'],
    ['/w/a/receipt'],
    ['/r/a/receipt'],
    ['/order/track/a/receipt'],
    // The customer app's own pages are never a business.
    ['/account'],
    ['/account/orders'],
    ['/hub'],
    ['/rider/tok'],
    ['/booking/tok'],
    ['/statement/tok'],
    ['/waitlist/track/tok'],
    // A token link needs exactly one token.
    ['/r'],
    ['/w/a/b'],
    ['/b/'],
    ['/s'],
    ['/s/a/b'],
    ['/s/a/receipt'],
    // The dish page needs an id, and only one.
    ['/cafe-one/i'],
    ['/cafe-one/i/x/y'],
    ['/cafe-one/i/photo.jpg'],
    // A page word never takes a table's checkout.
    ['/cafe-one/menu/checkout'],
  ])('%s is not rewritten', (path) => {
    expect(fromGuestPath(path)).toBeNull();
  });
});

describe('toGuestPath: links handed out on the guest host', () => {
  it.each([
    ['/order-online/cafe-one', '/cafe-one'],
    ['/order-online/cafe-one/checkout', '/cafe-one/checkout'],
    ['/order-online/cafe-one/account', '/cafe-one/account'],
    ['/order/cafe-one/T1?t=tok', '/cafe-one/T1?t=tok'],
    ['/order/cafe-one/T1/checkout?t=tok', '/cafe-one/T1/checkout?t=tok'],
    ['/order/track/abc?placed=1', '/track/abc?placed=1'],
    ['/order/track/abc#pay', '/track/abc#pay'],
    ['/order-online/cafe-one/menu', '/cafe-one/menu'],
    ['/order-online/cafe-one/home?x=1', '/cafe-one/home?x=1'],
    ['/order-online/cafe-one/i/item-42', '/cafe-one/i/item-42'],
    ['/rider/tok', '/r/tok'],
    ['/waitlist/track/tok', '/w/tok'],
    ['/booking/tok', '/b/tok'],
    ['/statement/tok', '/s/tok'],
    ['/estimate/tok', '/e/tok'],
    ['/order/track/abc/receipt', '/track/abc/receipt'],
    // CX3: the hub is the guest host's root.
    ['/hub', '/'],
    ['/hub?signin=1', '/?signin=1'],
  ])('%s → %s', (path, short) => {
    expect(toGuestPath(path)).toBe(short);
    // Every short link routes back to exactly the page it came from.
    const pathname = short.split(/[?#]/)[0]!;
    expect(fromGuestPath(pathname)).toBe(path.split(/[?#]/)[0]);
  });

  it.each([
    // A table called "checkout" or "account" would collide with the online pages.
    ['/order/cafe-one/checkout?t=x'],
    ['/order/cafe-one/account'],
    // …and so would tables named like the customer app's pages.
    ['/order/cafe-one/menu'],
    ['/order/cafe-one/i'],
    ['/order/cafe-one/home/checkout'],
    // Business slugs that are guest-host prefixes keep the long form.
    ['/order-online/track'],
    ['/order-online/privacy/checkout'],
    ['/order/t/T1'],
    ['/order-online/account'],
    ['/order-online/r/menu'],
    ['/order-online/hub/i/x'],
    // Not a guest page.
    ['/dashboard'],
    ['/privacy/cafe-one'],
    ['/order/cafe-one/1.5'],
    // The account is already its own short path.
    ['/account'],
    ['/account/orders?business=x'],
  ])('%s keeps its path', (path) => {
    expect(toGuestPath(path)).toBe(path);
  });
});

describe('guestAwarePath and guestLink', () => {
  it('short paths only on the guest host', () => {
    const path = '/order-online/cafe-one/checkout';
    expect(guestAwarePath(path, u('https://luna.menu/cafe-one'), GUEST)).toBe('/cafe-one/checkout');
    expect(guestAwarePath(path, u('https://app.luna.com/order-online/cafe-one'), GUEST)).toBe(path);
    expect(guestAwarePath(path, u('http://localhost:5173/order-online/cafe-one'), SINGLE)).toBe(
      path,
    );
  });

  it('absolute links: guest origin, else the app origin, else the page origin (unchanged)', () => {
    expect(guestLink('/order-online/cafe-one', GUEST, 'https://app.luna.com')).toBe(
      'https://luna.menu/cafe-one',
    );
    expect(
      guestLink(
        '/order-online/cafe-one',
        { guestOrigin: '', appOrigin: 'https://app.luna.com' },
        'x',
      ),
    ).toBe('https://app.luna.com/order-online/cafe-one');
    expect(guestLink('/order-online/cafe-one', SINGLE, 'http://localhost:5173')).toBe(
      'http://localhost:5173/order-online/cafe-one',
    );
  });
});

describe('guestHostServes: what renders on the guest host', () => {
  it.each([
    '/(store)/order/[slug]/[table]',
    '/(store)/order/[slug]/[table]/checkout',
    '/(store)/order-online/[slug]',
    '/(store)/order-online/[slug]/account',
    '/(store)/order-online/[slug]/checkout',
    '/(store)/order/track/[token]',
    '/(store)/privacy/[slug]',
    '/(store)/t/[code]',
    // CX7: the rider link (`/r/<token>`).
    '/(store)/rider/[token]',
    // RX-69: the customer's statement link (`/s/<token>`).
    '/(store)/statement/[token]',
    // RX-70: an estimate's share link (`/e/<token>`).
    '/(store)/estimate/[token]',
    '/(public)/maintenance',
    '/(public)/credits',
    '/(public)/privacy',
    '/(public)/privacy/request',
    // CX3: the hub and account are store routes; the waitlist tracker and
    // the per-host manifest are served too.
    '/(store)/hub',
    '/(store)/account/orders',
    '/(public)/waitlist/track/[token]',
    '/manifest.webmanifest',
  ])('serves %s', (id) => {
    expect(guestHostServes(id)).toBe(true);
  });

  it.each([
    null,
    '/(auth)/login',
    '/(protected)/dashboard',
    '/(protected)/[business]/[slug]',
    '/(protected)/admin',
    '/(public)/display/[slug]',
    '/(public)/invite/[token]',
    '/(public)/unsubscribe/[token]',
    '/(public)/terms',
    '/launch',
  ])('refuses %s', (id) => {
    expect(guestHostServes(id)).toBe(false);
  });
});

describe('guest env (PR D1)', () => {
  it('defaults to single-origin with the redirect off', async () => {
    const { validateEnv } = await import('./env-schema');
    const env = validateEnv({}, { production: false, dev: true });
    expect(env.publicEnv.PUBLIC_GUEST_ORIGIN).toBe('');
    expect(env.publicEnv.PUBLIC_APP_ORIGIN).toBe('');
    expect(env.serverEnv.GUEST_REDIRECT).toBe('off');
  });

  it('takes origins without a trailing slash and refuses paths or junk', async () => {
    const { validateEnv } = await import('./env-schema');
    const env = validateEnv(
      {
        PUBLIC_GUEST_ORIGIN: 'https://luna.menu/',
        GUEST_REDIRECT: 'on',
        API_ORIGIN: 'http://api:3000',
      },
      { production: true, dev: false },
    );
    expect(env.publicEnv.PUBLIC_GUEST_ORIGIN).toBe('https://luna.menu');
    expect(env.serverEnv.GUEST_REDIRECT).toBe('on');
    expect(() =>
      validateEnv({ PUBLIC_GUEST_ORIGIN: 'https://luna.menu/x' }, { production: false, dev: true }),
    ).toThrow();
    expect(() =>
      validateEnv({ GUEST_REDIRECT: 'yes' }, { production: false, dev: true }),
    ).toThrow();
  });
});

describe('guest path words come from @ocopus/domain (CX1)', () => {
  it('every reserved business slug keeps the long form; every page word is not a table', async () => {
    const { GUEST_RESERVED_SEGMENTS, GUEST_BUSINESS_PAGES } =
      await import('@ocopus/domain/browser');
    for (const seg of GUEST_RESERVED_SEGMENTS) {
      expect(toGuestPath(`/order-online/${seg}`)).toBe(`/order-online/${seg}`);
    }
    for (const page of GUEST_BUSINESS_PAGES) {
      expect(toGuestPath(`/order/cafe-one/${page}`)).toBe(`/order/cafe-one/${page}`);
    }
  });
});
