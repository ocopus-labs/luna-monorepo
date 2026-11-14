// @vitest-environment jsdom
import { flushSync, mount, tick, unmount } from 'svelte';
import { afterEach, beforeEach, describe, expect, it, vi, type Mock } from 'vitest';
// client-core's root pulls the ESC/POS encoder, which wants a canvas global.
const h = vi.hoisted(() => {
  const g = globalThis as { ImageData?: unknown };
  g.ImageData ??= class {};
  return {
    recordPayment: null as unknown as Mock<(...a: unknown[]) => unknown>,
    openDrawer: null as unknown as Mock<(...a: unknown[]) => unknown>,
  };
});
vi.mock('$env/dynamic/public', () => ({ env: {} }));
vi.mock('$lib/session/staff', () => ({ browserStaffClient: () => ({}) }));
vi.mock('$lib/analytics/gate', () => ({ track: () => undefined }));
vi.mock('@ocopus/client-core', async (orig) => {
  const real = await orig<typeof import('@ocopus/client-core')>();
  return {
    ...real,
    ORDERS_API: { ...real.ORDERS_API, gatewayAttempt: false },
    recordPayment: (...a: unknown[]) => h.recordPayment(...a),
    openDrawer: (...a: unknown[]) => h.openDrawer(...a),
    fetchPosOrder: () => Promise.reject(new Error('not in this test')),
  };
});
import { ApiError, createQueryClient, parsePosOrder } from '@ocopus/client-core';
import QueryHarness from '$lib/returns/test/QueryHarness.svelte';
import PaymentPanel from './PaymentPanel.svelte';
import CounterPayPanel from '$lib/pos/CounterPayPanel.svelte';

/**
 * CQ-3 (QA RE-5): cash refused for a closed drawer is fixed on the payment
 * screen. "Open the drawer" opens the count-the-float sheet in place (it
 * used to send the cashier to the Cash drawer page and lose the payment);
 * once open, the same payment goes again under the same idempotency key.
 */

let app: Record<string, unknown> | null = null;
beforeEach(() => {
  h.recordPayment = vi.fn();
  h.openDrawer = vi.fn(async () => ({ id: 's-1', status: 'open' }));
});
function cleanup() {
  if (app) unmount(app);
  app = null;
  document.body.innerHTML = '';
}
afterEach(cleanup);

const closed = () =>
  new ApiError({
    status: 409,
    code: 'CASH_DRAWER_CLOSED',
    message: 'No cash drawer is open.',
    details: { canRecordLate: false },
  });

const order = () =>
  parsePosOrder({
    id: 'o-1',
    orderNumber: 'ORD-1',
    dailyNumber: 7,
    orderType: 'takeaway',
    status: 'active',
    paymentStatus: 'pending',
    currency: 'INR',
    balanceDue: 241.5,
    pricing: { subtotal: 230, taxAmount: 11.5, total: 241.5, currency: 'INR' },
    items: [],
    payments: [],
    createdAt: '2026-11-14T06:00:00.000Z',
  });

async function settle() {
  for (let i = 0; i < 8; i++) {
    await new Promise((r) => setTimeout(r, 0));
    await tick();
  }
  flushSync();
}

function mountIn(component: unknown, props: Record<string, unknown>) {
  const target = document.createElement('main');
  document.body.appendChild(target);
  app = mount(QueryHarness, {
    target,
    props: { client: createQueryClient(), component: component as never, props },
  });
  flushSync();
  return target;
}

const byText = (text: string) =>
  [...document.querySelectorAll('button')].find((b) => b.textContent?.trim() === text);

async function openDrawerInline(float: string) {
  document.querySelector<HTMLButtonElement>('[data-open-drawer-inline]')!.click();
  await settle();
  const input = document.querySelector<HTMLInputElement>('[role="dialog"] input')!;
  input.value = float;
  input.dispatchEvent(new Event('input', { bubbles: true }));
  flushSync();
  byText('Open drawer')!.click();
  await settle();
}

describe('PaymentPanel: open the drawer in place (CQ-3)', () => {
  it('a closed drawer offers the sheet, opens it with the float and retries with the same key', async () => {
    h.recordPayment.mockRejectedValueOnce(closed()).mockResolvedValueOnce({
      remainingMinor: 0n,
      orderPaymentStatus: 'paid',
      changeMinor: 0n,
    });
    const paid = vi.fn();
    const target = mountIn(PaymentPanel, {
      order: order(),
      businessId: 'b-1',
      tenders: ['cash', 'upi'],
      initialTender: 'cash',
      upiQr: false,
      businessName: 'Tandoor Tales',
      quotedTotalMinor: null,
      tenant: '/restaurant/tandoor',
      showKeys: false,
      onUpdate: () => undefined,
      onPaid: paid,
      onPayLater: () => undefined,
    });
    [...target.querySelectorAll('button')].find((b) => /Record/.test(b.textContent ?? ''))!.click();
    await settle();

    expect(h.recordPayment).toHaveBeenCalledTimes(1);
    expect(target.textContent).toContain('The cash drawer is closed');
    // The way to open it stays on this screen (no link to the drawer page).
    expect(target.querySelector('a[href$="/cash-drawer"]')).toBeNull();

    await openDrawerInline('2000');

    expect(h.openDrawer).toHaveBeenCalledWith(expect.anything(), 'b-1', 2000);
    expect(h.recordPayment).toHaveBeenCalledTimes(2);
    const [first, second] = h.recordPayment.mock.calls.map(
      (c) => c[2] as { idempotencyKey: string; method: string },
    );
    expect(second?.method).toBe('cash');
    expect(second?.idempotencyKey).toBe(first?.idempotencyKey);
    expect(paid).toHaveBeenCalled();
  });
});

describe('CounterPayPanel: open the drawer in place (CQ-3)', () => {
  function counter(over: Record<string, unknown> = {}) {
    const submitted: Array<{ rows: unknown; opts: unknown }> = [];
    const target = mountIn(CounterPayPanel, {
      totalMinor: 24150n,
      currency: 'INR',
      tenders: ['cash', 'card', 'upi'],
      initialTender: 'cash',
      mode: 'online',
      businessId: 'b-1',
      businessName: 'Chai Point',
      upiQr: false,
      busy: false,
      error: null,
      unknown: false,
      mismatch: null,
      drawerClosed: { canRecordLate: false },
      offlineCaps: null,
      canPayLater: false,
      showKeys: false,
      onSubmit: (rows: unknown, opts: unknown) => submitted.push({ rows, opts }),
      onBack: () => undefined,
      onPayLater: () => undefined,
      ...over,
    });
    return { target, submitted };
  }

  it('opening the drawer sends the same sale again (the till keeps the key)', async () => {
    const { submitted, target } = counter();
    expect(target.querySelector('a[href$="/cash-drawer"]')).toBeNull();
    await openDrawerInline('500');
    expect(h.openDrawer).toHaveBeenCalledWith(expect.anything(), 'b-1', 500);
    expect(submitted).toHaveLength(1);
    expect(submitted[0]).toMatchObject({
      opts: { lateCash: false },
      rows: [expect.objectContaining({ method: 'cash', amountMinor: 24150n })],
    });
  });

  it('someone else opened it first: the sale goes again too', async () => {
    h.openDrawer = vi.fn(async () => {
      throw new ApiError({ status: 409, code: 'DRAWER_ALREADY_OPEN', message: 'open' });
    });
    const { submitted } = counter();
    await openDrawerInline('500');
    expect(submitted).toHaveLength(1);
  });

  it('offline: warns when the drawer is required and the till last saw it closed', () => {
    const { target } = counter({
      mode: 'offline',
      drawerClosed: null,
      offlineCaps: { manager: false, limits: null, usedThisPeriod: 0 },
      offlineDrawer: { required: true, open: false },
    });
    expect(target.querySelector('[data-offline-no-drawer]')).not.toBeNull();
  });

  it('offline: no warning with the drawer open, unknown or optional', () => {
    for (const offlineDrawer of [
      { required: true, open: true },
      { required: true, open: null },
      { required: false, open: false },
    ]) {
      const { target } = counter({
        mode: 'offline',
        drawerClosed: null,
        offlineCaps: { manager: false, limits: null, usedThisPeriod: 0 },
        offlineDrawer,
      });
      expect(target.querySelector('[data-offline-no-drawer]')).toBeNull();
      cleanup();
    }
  });
});
