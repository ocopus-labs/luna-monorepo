// @vitest-environment jsdom
import axe from 'axe-core';
import { flushSync, mount, unmount } from 'svelte';
import { afterEach, describe, expect, it, vi } from 'vitest';
vi.hoisted(() => {
  const g = globalThis as { ImageData?: unknown };
  g.ImageData ??= class {};
});
import { checkoutPaymentOptions, parseStoreConfig } from '@ocopus/client-core';
import { RadioGroup } from '@ocopus/ui';
import { localisePaymentOptions } from './field-error';
import { expectedTenderLabel, payOpensOn } from '$lib/orders/format';

/**
 * CQ-15: a store that takes UPI on pickup offers it at checkout as its own
 * choice (cash then says "cash"), axe-clean; staff see "UPI expected" and the
 * payment opens on UPI.
 */

let app: Record<string, unknown> | null = null;
afterEach(() => {
  if (app) unmount(app);
  app = null;
  document.body.innerHTML = '';
});

const store = (acceptedPaymentMethods: string[]) =>
  parseStoreConfig({
    business: { id: 'b', name: 'Bean There', slug: 'bean' },
    onlineOrdering: { acceptsTakeaway: true, acceptedPaymentMethods },
    paymentGateways: { razorpay: {}, dodo: { enabled: false } },
  });

function render(accepted: string[], isDelivery = false) {
  const options = localisePaymentOptions(
    checkoutPaymentOptions(store(accepted), isDelivery),
    isDelivery,
    false,
  );
  const target = document.createElement('div');
  target.innerHTML = '<h2 id="pay-title">Payment</h2>';
  document.body.appendChild(target);
  app = mount(RadioGroup, {
    target,
    props: { variant: 'card', 'aria-labelledby': 'pay-title', value: 'cash', options },
  });
  flushSync();
  return target;
}

describe('guest checkout: UPI on pickup (CQ-15)', () => {
  it('offers UPI at pickup next to cash, axe-clean', async () => {
    const target = render(['cash', 'upi']);
    const radios = [...target.querySelectorAll('[role="radio"]')];
    expect(radios).toHaveLength(2);
    expect(target.textContent).toContain('UPI at pickup');
    expect(target.textContent).toContain('Cash to the restaurant');
    expect(target.textContent).not.toContain('Pay online');
    const result = await axe.run(target);
    expect(result.violations.map((v) => v.id)).toEqual([]);
  });

  it('offers Card at pickup when the owner accepts card, axe-clean', async () => {
    const target = render(['cash', 'card']);
    expect(target.querySelectorAll('[role="radio"]')).toHaveLength(2);
    expect(target.textContent).toContain('Card at pickup');
    const result = await axe.run(target);
    expect(result.violations.map((v) => v.id)).toEqual([]);
  });

  it('names delivery for card', () => {
    expect(render(['card'], true).textContent).toContain('Card on delivery');
  });

  it('names delivery for UPI', () => {
    const target = render(['upi'], true);
    expect(target.textContent).toContain('UPI on delivery');
  });
});

describe('till: the tender the guest chose (CQ-15)', () => {
  it('labels it and opens the payment on it when the till offers it', () => {
    expect(expectedTenderLabel('upi')).toBe('UPI expected');
    expect(expectedTenderLabel('card')).toBe('Card expected');
    expect(payOpensOn(['cash', 'card', 'upi'], 'card')).toBe('card');
    expect(expectedTenderLabel(null)).toBeNull();
    expect(payOpensOn(['cash', 'card', 'upi'], 'upi')).toBe('upi');
    expect(payOpensOn(['cash', 'card'], 'upi')).toBe('cash');
    expect(payOpensOn(['card', 'cash'], null)).toBe('card');
    expect(payOpensOn([], null)).toBe('cash');
  });
});
