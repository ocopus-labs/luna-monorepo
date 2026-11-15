// @vitest-environment jsdom
import { flushSync, mount, unmount } from 'svelte';
import { afterEach, describe, expect, it, vi } from 'vitest';
// client-core's root pulls the ESC/POS encoder, which wants a canvas global.
vi.hoisted(() => {
  const g = globalThis as { ImageData?: unknown };
  g.ImageData ??= class {};
});
import type { PosCustomer, PosOrder, PosPricing } from '@ocopus/client-core';
import PayingOrderTicket from './PayingOrderTicket.svelte';

/**
 * CQ-26 (CE-2, CE-1): paying an online order at the till shows that order's
 * lines (read only) and its customer, not the empty cart; with no customer,
 * "Attach customer" is offered online and explained offline.
 */

let app: Record<string, unknown> | null = null;
afterEach(() => {
  if (app) unmount(app);
  app = null;
  document.body.innerHTML = '';
});

const pricing: PosPricing = {
  currency: 'INR',
  subtotalMinor: 24000n,
  lineDiscountMinor: 0n,
  promotionMinor: 0n,
  discountMinor: 0n,
  serviceChargeMinor: 0n,
  serviceChargeRate: null,
  deliveryFeeMinor: 0n,
  taxMinor: 1200n,
  taxLines: [
    { label: 'CGST', amountMinor: 600n },
    { label: 'SGST', amountMinor: 600n },
  ],
  taxIncludedMinor: 0n,
  totalMinor: 25200n,
  pointsDiscountMinor: 0n,
  pointsRedeemed: 0,
  coupon: null,
};

const order = (over: Partial<PosOrder> = {}): PosOrder => ({
  id: 'o-1',
  orderNumber: 'ORD-MWFYOGG8-885E',
  dailyNumber: 4,
  orderType: 'takeaway',
  status: 'active',
  paymentStatus: 'pending',
  currency: 'INR',
  balanceDueMinor: 25200n,
  pricing,
  lines: [
    {
      name: 'Espresso',
      quantity: 2,
      totalMinor: 24000n,
      options: ['Large'],
      notes: null,
      cancelled: false,
      readyToServe: false,
      id: 'l-1',
    },
    {
      name: 'Muffin',
      quantity: 1,
      totalMinor: 9000n,
      options: [],
      notes: null,
      cancelled: true,
      readyToServe: true,
      id: 'l-2',
    },
  ],
  tableNumber: null,
  staffName: null,
  createdAt: '2026-11-14T09:00:00Z',
  payments: [],
  channel: null,
  externalOrderId: null,
  taxRegime: 'regular',
  customerId: null,
  ...over,
});

const kavya = { id: 'c-1', name: 'Kavya Rao', phone: '+919900112233' } as unknown as PosCustomer;

function render(props: Partial<Record<string, unknown>> = {}) {
  const onAttach = vi.fn();
  const target = document.createElement('div');
  document.body.appendChild(target);
  app = mount(PayingOrderTicket, {
    target,
    props: {
      order: order(),
      customer: null,
      customerLoading: false,
      points: null,
      showCustomer: true,
      canAttach: true,
      offline: false,
      attaching: false,
      payingLabel: 'Paying order 4',
      paid: false,
      onAttach,
      ...props,
    },
  });
  flushSync();
  return { onAttach, el: target };
}

describe('PayingOrderTicket (CQ-26)', () => {
  it("shows the order's live lines and totals, not the empty cart", () => {
    const { el } = render();
    const lines = el.querySelector('[data-paying-lines]')!;
    expect(lines.textContent).toContain('Espresso');
    expect(lines.textContent).toContain('Large');
    expect(lines.textContent).not.toContain('Muffin');
    expect(el.textContent).not.toMatch(/Tap an item/i);
    const totals = el.querySelector('[data-paying-totals]')!.textContent!;
    expect(totals).toContain('CGST');
    expect(totals).toContain('252.00');
    expect(el.textContent).toContain('Paying order 4');
  });

  it('CQ-22 (A-12): names the order by the number the rest of the till calls it', () => {
    const { el } = render();
    expect(el.querySelector('h2')!.textContent!.trim()).toBe('Order 4');
    expect(el.textContent).not.toContain('885E');
  });

  it('shows the customer and their points', () => {
    const { el } = render({
      order: order({ customerId: 'c-1' }),
      customer: kavya,
      canAttach: false,
      points: { balance: 37, tierName: null },
    });
    const row = el.querySelector('[data-paying-customer]')!;
    expect(row.textContent).toContain('Kavya Rao');
    expect(row.textContent).toContain('••2233');
    expect(row.textContent).not.toContain('9900112233');
    expect(el.querySelector('[data-paying-points]')!.textContent).toContain('37');
    expect(el.querySelector('[data-paying-attach]')).toBeNull();
  });

  it('offers Attach customer when the bill has none', () => {
    const { el, onAttach } = render();
    const btn = el.querySelector<HTMLButtonElement>('[data-paying-attach]')!;
    expect(btn).not.toBeNull();
    btn.click();
    expect(onAttach).toHaveBeenCalledTimes(1);
  });

  it('offline: no Attach, and says why', () => {
    const { el } = render({ canAttach: false, offline: true });
    expect(el.querySelector('[data-paying-attach]')).toBeNull();
    expect(el.querySelector('[data-paying-customer]')!.textContent).toMatch(/online/i);
  });
});
