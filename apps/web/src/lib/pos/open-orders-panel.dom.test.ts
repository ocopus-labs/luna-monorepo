// @vitest-environment jsdom
import axe from 'axe-core';
import { flushSync, mount, unmount } from 'svelte';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { PosOpenOrder } from '@ocopus/client-core';
import type { OrderType, Vertical } from '@ocopus/domain/browser';
// client-core's root pulls the ESC/POS encoder, which wants a canvas global.
vi.hoisted(() => {
  const g = globalThis as { ImageData?: unknown };
  g.ImageData ??= class {};
});

const h = vi.hoisted(() => ({ vertical: 'restaurant' as Vertical }));
vi.mock('$app/navigation', () => ({ goto: vi.fn() }));
// Today's bills (CQ-14) fetches only when opened; these tests never open it.
vi.mock('$lib/session/staff', () => ({ browserStaffClient: () => ({}) }));
vi.mock('$lib/i18n/vertical', () => ({ businessVertical: () => h.vertical }));
import OpenOrdersPanel from './OpenOrdersPanel.svelte';

/**
 * CQ-17a (V-8): the open-orders tabs come from the till's own order types,
 * so a shop never sees "Dine-in / Takeaway", and the empty state speaks the
 * business's words instead of "sent to the kitchen".
 */
let app: ReturnType<typeof mount> | null = null;
afterEach(() => {
  if (app) unmount(app);
  app = null;
  document.body.innerHTML = '';
});

function order(id: string, orderType: string): PosOpenOrder {
  return {
    id,
    orderNumber: `ORD-${id}`,
    dailyNumber: Number(id),
    orderType,
    status: 'active',
    paymentStatus: 'pending',
    tableNumber: null,
    itemCount: 1,
    createdAt: new Date().toISOString(),
    currency: 'INR',
    totalMinor: 10000n,
    balanceDueMinor: 10000n,
    canAddRound: false,
  };
}

function render(vertical: Vertical, orderTypes: OrderType[], orders: PosOpenOrder[]) {
  h.vertical = vertical;
  app = mount(OpenOrdersPanel, {
    target: document.body,
    props: {
      orders,
      loading: false,
      error: null,
      now: Date.now(),
      tenant: '/t/x',
      orderTypes,
      canAddRound: false,
      canPrintKot: false,
      onRetry: () => {},
      onPay: () => {},
      onKot: () => {},
      onRound: () => {},
      onClose: () => {},
      businessId: 'b1',
      timezone: 'Asia/Kolkata',
    },
  });
  flushSync();
}

const tabButtons = () => [
  ...document.querySelectorAll<HTMLButtonElement>('[data-type-tabs] button'),
];
// A tab reads "Dine-in" then its count ("Dine-in2").
const tabs = () => tabButtons().map((b) => (b.textContent ?? '').trim().replace(/\d+$/, ''));

describe('OpenOrdersPanel tabs (CQ-17a)', () => {
  it('a restaurant gets a tab per order type on offer', () => {
    render('restaurant', ['dine_in', 'takeaway', 'counter'], [order('1', 'dine_in')]);
    expect(tabs()).toEqual(['All', 'Dine-in', 'Takeaway', 'Counter']);
  });

  it('a shop with one order type shows no restaurant tabs and no empty tab row', () => {
    render('retail', ['counter'], []);
    expect(tabs()).toEqual([]);
    expect(document.body.textContent).not.toMatch(/Dine-in|Takeaway|kitchen/);
    expect(document.body.textContent).toContain('Sales not yet paid show here.');
  });

  it('an open order of a type not on offer still gets a tab, so it stays reachable', () => {
    render('retail', ['counter'], [order('1', 'counter'), order('2', 'delivery')]);
    expect(tabs()).toEqual(['All', 'Counter', 'Delivery']);
    const delivery = tabButtons()[2]!;
    delivery.click();
    flushSync();
    expect(delivery.getAttribute('aria-pressed')).toBe('true');
    expect(document.querySelectorAll('ul > li')).toHaveLength(1);
  });

  it('keeps the kitchen words for a restaurant with nothing open', () => {
    render('restaurant', ['dine_in', 'takeaway'], []);
    expect(document.body.textContent).toContain(
      'Orders sent to the kitchen and not yet paid show here.',
    );
  });

  it('has no axe violations', async () => {
    render('restaurant', ['dine_in', 'takeaway'], [order('1', 'dine_in'), order('2', 'takeaway')]);
    const result = await axe.run(document.body, { rules: { region: { enabled: false } } });
    expect(result.violations).toEqual([]);
  });
});
