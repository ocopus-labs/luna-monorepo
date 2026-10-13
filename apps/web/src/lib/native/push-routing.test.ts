import { describe, expect, it } from 'vitest';
import { foregroundPushAction, isAlertMoment, pushTapPath } from './push-routing';

describe('pushTapPath', () => {
  it('opens the in-app path the server sent', () => {
    expect(pushTapPath({ url: '/restaurant/spice-route/orders/pending-approval?focus=o1' })).toBe(
      '/restaurant/spice-route/orders/pending-approval?focus=o1',
    );
    expect(pushTapPath({ url: '/restaurant/spice-route/orders/o1' })).toBe(
      '/restaurant/spice-route/orders/o1',
    );
  });

  it.each([
    'https://evil.test/x',
    '//evil.test/x',
    '/' + String.fromCharCode(92) + 'evil.test',
    'javascript:alert(1)',
    'restaurant/x',
    '',
    `/${'a'.repeat(600)}`,
  ])('refuses %s', (url) => expect(pushTapPath({ url })).toBeNull());

  it('refuses a missing or non-string url', () => {
    expect(pushTapPath({})).toBeNull();
    expect(pushTapPath(null)).toBeNull();
    expect(pushTapPath({ url: 42 })).toBeNull();
  });
});

describe('foregroundPushAction', () => {
  const qr = {
    title: 'QR order · Table 4',
    body: '#41 · 3 items. Waiting to accept.',
    data: { event: 'qr_waiting', businessId: 'biz-A', url: '/restaurant/a/orders/pending-approval' },
  };

  it('skips what the open business already announces (QR orders, table calls)', () => {
    expect(foregroundPushAction(qr, 'biz-A')).toEqual({ kind: 'none' });
    expect(
      foregroundPushAction({ ...qr, data: { ...qr.data, event: 'waiter_call' } }, 'biz-A'),
    ).toEqual({ kind: 'none' });
  });

  it('toasts with Open for another business or another event', () => {
    expect(foregroundPushAction(qr, 'biz-B')).toEqual({
      kind: 'toast',
      title: 'QR order · Table 4',
      body: '#41 · 3 items. Waiting to accept.',
      path: '/restaurant/a/orders/pending-approval',
    });
    expect(
      foregroundPushAction(
        { title: 'Ready to serve', body: '#41', data: { event: 'order_ready', businessId: 'biz-A', url: '/r/a/orders/o1' } },
        'biz-A',
      ),
    ).toMatchObject({ kind: 'toast', path: '/r/a/orders/o1' });
  });

  it('shows nothing without a title', () => {
    expect(foregroundPushAction({ title: '', data: {} }, null)).toEqual({ kind: 'none' });
  });
});

describe('isAlertMoment', () => {
  it('asks on orders, POS, tables and the dashboard; never on settings or the account', () => {
    expect(isAlertMoment('/restaurant/spice/orders/pending-approval')).toBe(true);
    expect(isAlertMoment('/restaurant/spice/pos')).toBe(true);
    expect(isAlertMoment('/restaurant/spice/tables')).toBe(true);
    expect(isAlertMoment('/restaurant/spice/dashboard')).toBe(true);
    expect(isAlertMoment('/restaurant/spice/settings/devices')).toBe(false);
    expect(isAlertMoment('/restaurant/spice')).toBe(false);
    expect(isAlertMoment('/dashboard')).toBe(false);
  });
});
