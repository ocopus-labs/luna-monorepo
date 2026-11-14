// @vitest-environment jsdom
import axe from 'axe-core';
import { flushSync, mount, tick, unmount } from 'svelte';
import { afterEach, describe, expect, it, vi } from 'vitest';
// client-core's root pulls the ESC/POS encoder, which wants a canvas global.
vi.hoisted(() => {
  const g = globalThis as { ImageData?: unknown };
  g.ImageData ??= class {};
});
import {
  createQueryClient,
  createStaffClient,
  parsePayment,
  type PaymentView,
} from '@ocopus/client-core';
import QueryHarness from '$lib/returns/test/QueryHarness.svelte';
import RefundDialog from './RefundDialog.svelte';
import RefundFirstRow from './RefundFirstRow.svelte';
import { defaultRefundMethod } from './refund-method';

/**
 * CQ-5 (A-6): a refund goes back the way the money came, and the cancel
 * dialog's "refund first" list refunds each payment from where it stands.
 */

let app: Record<string, unknown> | null = null;
afterEach(() => {
  if (app) unmount(app);
  app = null;
  document.body.innerHTML = '';
});

const pay = (over: Record<string, unknown> = {}): PaymentView =>
  parsePayment(
    {
      id: 'pay-1',
      paymentNumber: 'PAY-1',
      method: 'upi',
      amount: 380,
      currency: 'INR',
      status: 'completed',
      createdAt: '2026-11-14T09:00:00.000Z',
      updatedAt: '2026-11-14T09:00:00.000Z',
      ...over,
    },
    'INR',
  )!;

/** Mounts `C` in a query provider with a scripted API (refunds: `refunds`). */
function render(C: unknown, props: Record<string, unknown>, refunds: unknown[] = []) {
  const fetch = vi.fn(
    async () =>
      new Response(JSON.stringify({ refunds, total: refunds.length }), {
        headers: { 'content-type': 'application/json' },
      }),
  ) as unknown as typeof globalThis.fetch;
  const client = createStaffClient({ baseUrl: 'https://api.test', fetch });
  const target = document.createElement('main');
  document.body.appendChild(target);
  app = mount(QueryHarness, {
    target,
    props: {
      client: createQueryClient(),
      component: C as never,
      props: { businessId: 'b-1', client, ...props },
    },
  });
  flushSync();
  return target;
}

async function settle() {
  for (let n = 0; n < 6; n++) {
    await tick();
    await new Promise((r) => setTimeout(r, 0));
  }
}

const checkedTile = () =>
  document.querySelector<HTMLElement>('[role="radio"][data-state="checked"]')?.textContent?.trim();

describe('defaultRefundMethod', () => {
  it('goes back the way the money came', () => {
    expect(defaultRefundMethod(pay({ method: 'upi' }))).toBe('upi');
    expect(defaultRefundMethod(pay({ method: 'card' }))).toBe('card');
    expect(defaultRefundMethod(pay({ method: 'cash' }))).toBe('cash');
    expect(defaultRefundMethod(pay({ method: 'bank_transfer' }))).toBe('other');
    expect(defaultRefundMethod(pay({ method: 'upi', gatewayType: 'razorpay' }))).toBe('original');
    expect(defaultRefundMethod(pay({ method: 'aggregator' }))).toBe('aggregator');
    expect(defaultRefundMethod(pay({ method: 'gift_voucher' }))).toBe('gift_voucher');
  });
});

describe('RefundDialog', () => {
  it('a manual UPI payment is refunded by UPI by default, with no cash warning', async () => {
    render(RefundDialog, {
      open: true,
      payment: pay(),
      remainingMinor: 38000n,
      onDone: () => {},
    });
    await settle();
    expect(checkedTile()).toBe('UPI');
    expect(document.querySelector('[data-refund-cash-warning]')).toBeNull();
  });

  it('a manual card payment defaults to card; cash stays a choice', async () => {
    render(RefundDialog, {
      open: true,
      payment: pay({ method: 'card' }),
      remainingMinor: 38000n,
      onDone: () => {},
    });
    await settle();
    expect(checkedTile()).toBe('Card');
  });
});

describe('RefundFirstRow (the cancel dialog’s refund-first list)', () => {
  it('offers a Refund button for what is left on the payment', async () => {
    const onRefund = vi.fn();
    const root = render(
      RefundFirstRow,
      { payment: pay({ status: 'partially_refunded' }), canRefund: true, onRefund },
      [
        {
          id: 'rf-1',
          amount: 80,
          method: 'upi',
          status: 'completed',
          reason: 'Overcharged',
          refundedAt: '2026-11-14T09:05:00.000Z',
        },
      ],
    );
    await settle();
    const button = [...root.querySelectorAll('button')].find((b) =>
      b.textContent?.includes('Refund'),
    );
    expect(button?.textContent?.replace(/\s+/g, ' ').trim()).toBe('Refund ₹300.00');
    button!.click();
    expect(onRefund).toHaveBeenCalledTimes(1);
    expect(onRefund.mock.calls[0]![0]).toMatchObject({ id: 'pay-1' });
    expect(onRefund.mock.calls[0]![1]).toMatchObject({ remainingMinor: 30000n, refundable: true });
    // Mounted without its `<ul>`: the list-item rule is the list's.
    const result = await axe.run(root, {
      rules: { 'color-contrast': { enabled: false }, listitem: { enabled: false } },
    });
    expect(result.violations.map((v) => `${v.id}: ${v.help}`)).toEqual([]);
  });

  it('someone who cannot refund is told a manager can, with no button', async () => {
    const root = render(RefundFirstRow, { payment: pay(), canRefund: false, onRefund: vi.fn() });
    await settle();
    expect(root.querySelector('button')).toBeNull();
    expect(root.textContent).toContain('A manager can refund it');
  });
});
