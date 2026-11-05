import { describe, expect, it } from 'vitest';
import {
  backAction,
  hasInAppHistory,
  isClientTooOld,
  isRootPath,
  launchTargetPath,
  resolveDeepLink,
} from './shell';

describe('hardware back button (NAT-03)', () => {
  it('treats sign-in, the account home and a business home as roots', () => {
    for (const p of [
      '/',
      '/login',
      '/dashboard',
      '/dashboard/',
      '/consent',
      '/restaurant/acme',
      // NAT-04: the app's start, the first-run mode picker and the mode homes.
      '/start',
      '/device',
      '/restaurant/acme/captain',
      '/cafe/acme/owner',
    ]) {
      expect(isRootPath(p), p).toBe(true);
    }
    for (const p of [
      '/restaurant/acme/pos',
      '/restaurant/acme/orders/123',
      '/dashboard/security',
      '/admin/users',
      '/business/new',
      '/invite/tok_123',
      '/pair/ABCD-EFGH',
      '/restaurant/acme/pos/menu',
    ]) {
      expect(isRootPath(p), p).toBe(false);
    }
  });

  it('closes an open overlay first, then goes back, and leaves the app at a root', () => {
    expect(
      backAction({ pathname: '/restaurant/acme/pos', canGoBack: true, overlayOpen: true }),
    ).toBe('close-overlay');
    expect(
      backAction({ pathname: '/restaurant/acme/pos', canGoBack: true, overlayOpen: false }),
    ).toBe('history-back');
    expect(backAction({ pathname: '/restaurant/acme', canGoBack: true, overlayOpen: false })).toBe(
      'exit',
    );
    // Nothing to go back to (a deep link opened the app): leave.
    expect(
      backAction({ pathname: '/restaurant/acme/pos', canGoBack: false, overlayOpen: false }),
    ).toBe('exit');
  });

  it('never leaves the app while the kiosk holds it (NAT-06)', () => {
    const at = (pathname: string, canGoBack: boolean) =>
      backAction({ pathname, canGoBack, overlayOpen: false, kiosk: true });
    expect(at('/restaurant/acme', true)).toBe('stay');
    expect(at('/restaurant/acme/kitchen-display', false)).toBe('stay');
    expect(at('/login', false)).toBe('stay');
    // The kitchen display and the till are the kiosk's home: back stays there.
    expect(at('/restaurant/acme/kitchen-display/orders', true)).toBe('stay');
    expect(at('/restaurant/acme/pos', true)).toBe('stay');
    expect(
      backAction({ pathname: '/restaurant/acme/pos', canGoBack: true, overlayOpen: false }),
    ).toBe('history-back');
    // Going back inside the app and closing a dialog still work.
    expect(at('/restaurant/acme/orders', true)).toBe('history-back');
    expect(
      backAction({ pathname: '/restaurant/acme', canGoBack: true, overlayOpen: true, kiosk: true }),
    ).toBe('close-overlay');
  });
});

describe('in-app history', () => {
  it('counts SvelteKit pushes past the session start, not the WebView flag', () => {
    expect(hasInAppHistory({ 'sveltekit:history': 1005 }, 1003)).toBe(true);
    expect(hasInAppHistory({ 'sveltekit:history': 1003 }, 1003)).toBe(false);
    expect(hasInAppHistory(null, 1003)).toBe(false);
    expect(hasInAppHistory({ 'sveltekit:history': 1005 }, null)).toBe(false);
  });
});

describe('App Links (NAT-03)', () => {
  it('navigates in-app to the path, query and hash of an https link', () => {
    expect(
      resolveDeepLink('https://app.example.in/restaurant/acme/orders?status=open#top'),
    ).toEqual({
      kind: 'navigate',
      path: '/restaurant/acme/orders?status=open#top',
    });
  });

  it('opens invitations and pairing links in the app (NAT-04)', () => {
    expect(resolveDeepLink('https://app.example.in/invite/tok_123')).toEqual({
      kind: 'navigate',
      path: '/invite/tok_123',
    });
    expect(resolveDeepLink('https://app.example.in/pair/ABCD-EFGH')).toEqual({
      kind: 'navigate',
      path: '/pair/ABCD-EFGH',
    });
  });

  it('hands the sign-in callback to the pending sign-in, never to the router (TAURI-07)', () => {
    expect(resolveDeepLink('com.ocopuslabs.luna://auth/callback?code=abc')).toEqual({
      kind: 'auth-callback',
      code: 'abc',
      error: null,
    });
    expect(resolveDeepLink('https://app.example.in/auth/callback?error=access_denied')).toEqual({
      kind: 'auth-callback',
      code: null,
      error: 'access_denied',
    });
    expect(resolveDeepLink('com.ocopuslabs.luna://other/path')).toEqual({ kind: 'ignore' });
    expect(resolveDeepLink('http://app.example.in/auth/callback?code=x')).toEqual({
      kind: 'ignore',
    });
  });

  it('ignores anything that is not an https URL', () => {
    expect(resolveDeepLink('javascript:alert(1)')).toEqual({ kind: 'ignore' });
    expect(resolveDeepLink('http://app.example.in/x')).toEqual({ kind: 'ignore' });
    expect(resolveDeepLink('not a url')).toEqual({ kind: 'ignore' });
  });

  it('opens the desktop app’s ocopus:// pairing and invite links, nothing else (TAURI-04)', () => {
    expect(resolveDeepLink('ocopus://pair/ABCD2345')).toEqual({
      kind: 'navigate',
      path: '/pair/ABCD2345',
    });
    expect(resolveDeepLink('ocopus://invite/tok_1?x=1')).toEqual({
      kind: 'navigate',
      path: '/invite/tok_1?x=1',
    });
    expect(resolveDeepLink('ocopus://auth/callback?code=c1')).toEqual({
      kind: 'auth-callback',
      code: 'c1',
      error: null,
    });
    expect(resolveDeepLink('ocopus://admin/users')).toEqual({ kind: 'ignore' });
    expect(resolveDeepLink('ocopus://evil.example/pair/x')).toEqual({ kind: 'ignore' });
  });
});

describe('426 (tauri-offline-brief §3.12)', () => {
  it('only 426 means the app build is too old', () => {
    expect(isClientTooOld(426)).toBe(true);
    expect(isClientTooOld(401)).toBe(false);
  });
});

describe('shortcuts, widgets and the Quick Settings tile (go links)', () => {
  it('sends an allow-listed target to /start, which picks the business', () => {
    expect(resolveDeepLink('com.ocopuslabs.luna://go/new-sale')).toEqual({
      kind: 'navigate',
      path: '/start?go=new-sale',
    });
    expect(resolveDeepLink('com.ocopuslabs.luna.spike://go/orders')).toEqual({
      kind: 'navigate',
      path: '/start?go=orders',
    });
  });

  it('ignores anything else on the go host', () => {
    expect(resolveDeepLink('com.ocopuslabs.luna://go/admin')).toEqual({ kind: 'ignore' });
    expect(resolveDeepLink('com.ocopuslabs.luna://go/new-sale/../admin')).toEqual({
      kind: 'ignore',
    });
    expect(resolveDeepLink('com.ocopuslabs.luna://go/')).toEqual({ kind: 'ignore' });
  });

  it('maps each target to a screen of the business', () => {
    const base = '/restaurant/cafe-luna';
    expect(launchTargetPath(base, 'new-sale')).toBe(`${base}/pos`);
    expect(launchTargetPath(base, 'scan')).toBe(`${base}/pos?scan=1`);
    expect(launchTargetPath(base, 'orders')).toBe(`${base}/orders`);
    expect(launchTargetPath(base, 'today')).toBe(`${base}/owner`);
    expect(launchTargetPath(base, 'home')).toBeNull();
  });
});
