import { describe, expect, it } from 'vitest';
import {
  launchTarget,
  parseLastSurface,
  parseLastWorkspace,
  pickBusiness,
  roleHome,
  surfaceOf,
  type LaunchAccess,
} from './launch';

const all = { pos: true, orders: true, kds: true, board: true, financeHome: '/payments' };
const as = (role: string, over: Partial<LaunchAccess> = {}): LaunchAccess => ({
  role,
  ...all,
  ...over,
});

describe('/launch (pwa-brief §4.2)', () => {
  it('sends each role to its home', () => {
    expect(roleHome(as('staff'))).toBe('/pos');
    expect(roleHome(as('staff', { pos: false }))).toBe('/orders');
    expect(roleHome(as('staff', { pos: false, orders: false }))).toBe('/dashboard');
    expect(roleHome(as('accountant'))).toBe('/payments');
    expect(roleHome(as('accountant', { financeHome: null }))).toBe('/dashboard');
    expect(roleHome(as('manager'))).toBe('/dashboard');
    expect(roleHome(as('restaurant_owner'))).toBe('/dashboard');
  });

  it('opens the named surface, or the role home with a notice when the role cannot', () => {
    expect(launchTarget('pos', as('staff'), null)).toBe('/pos');
    expect(launchTarget('orders', as('staff'), null)).toBe('/orders');
    expect(launchTarget('kds', as('manager'), null)).toBe('/kitchen-display/orders');
    expect(launchTarget('kds', as('accountant', { kds: false }), null)).toBe(
      '/payments?notice=surface-unavailable',
    );
    expect(launchTarget('pos', as('manager', { pos: false }), null)).toBe(
      '/dashboard?notice=surface-unavailable',
    );
  });

  it('reopens the KDS or hall board a kiosk was last on, else the role home', () => {
    expect(launchTarget(null, as('staff'), 'kds')).toBe('/kitchen-display/orders');
    expect(launchTarget(null, as('manager'), 'board')).toBe('/kitchen-display/status');
    expect(launchTarget(null, as('staff', { kds: false, board: false }), 'kds')).toBe('/pos');
    expect(launchTarget(null, as('manager'), 'orders')).toBe('/dashboard');
    expect(launchTarget(null, as('staff'), null)).toBe('/pos');
  });

  it('keeps the last workspace only while the user still belongs to it', () => {
    const a = { slug: 'acme', type: 'restaurant', status: 'active' };
    const b = { slug: 'bistro', type: 'cafe', status: 'active' };
    expect(pickBusiness([a, b], { slug: 'bistro' })).toBe(b);
    expect(pickBusiness([a, b], { slug: 'gone' })).toBeNull();
    expect(pickBusiness([a], { slug: 'gone' })).toBe(a);
    expect(pickBusiness([a], null)).toBe(a);
    expect(pickBusiness([], null)).toBeNull();
    expect(pickBusiness([{ ...a, status: 'deleted' }], { slug: 'acme' })).toBeNull();
  });

  it('reads the device cookies strictly', () => {
    expect(parseLastWorkspace('restaurant/acme-cafe')).toEqual({
      type: 'restaurant',
      slug: 'acme-cafe',
    });
    expect(parseLastWorkspace('food_truck/van-1')).toEqual({ type: 'food_truck', slug: 'van-1' });
    expect(parseLastWorkspace('../admin')).toBeNull();
    expect(parseLastWorkspace('restaurant/acme/../x')).toBeNull();
    expect(parseLastWorkspace(undefined)).toBeNull();
    expect(parseLastSurface('kds')).toBe('kds');
    expect(parseLastSurface('admin')).toBeNull();
  });

  it('names the surface of a tenant path', () => {
    expect(surfaceOf('/pos')).toBe('pos');
    expect(surfaceOf('/pos/transactions')).toBe('pos');
    expect(surfaceOf('/orders/pending')).toBe('orders');
    expect(surfaceOf('/kitchen-display/orders')).toBe('kds');
    expect(surfaceOf('/kitchen-display/status')).toBe('board');
    expect(surfaceOf('/dashboard')).toBe('other');
    expect(surfaceOf('/posters')).toBe('other');
  });
});
