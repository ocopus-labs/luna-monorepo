// @vitest-environment jsdom
import axe from 'axe-core';
import { flushSync, mount, unmount } from 'svelte';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createQueryClient } from '@ocopus/client-core';
// client-core's root pulls the ESC/POS encoder, which wants a canvas global.
const net = vi.hoisted(() => {
  const g = globalThis as { ImageData?: unknown };
  g.ImageData ??= class {};
  return { seen: [] as string[] };
});
vi.mock('$app/navigation', () => ({ goto: vi.fn() }));
vi.mock('$lib/i18n/vertical', () => ({ businessVertical: () => 'retail' }));
vi.mock('$lib/session/staff', async () => {
  const { createStaffClient } = await import('@ocopus/client-core');
  const bill = (id: string, total: number, paymentStatus = 'paid') => ({
    id,
    orderNumber: `ORD-${id}`,
    invoiceNumber: `INV2627/00000${id}`,
    status: 'completed',
    paymentStatus,
    orderType: 'counter',
    currency: 'INR',
    pricing: { subtotal: total, taxAmount: 0, total },
    balanceDue: 0,
    items: [],
    createdAt: '2026-11-15T05:00:00.000Z',
    actualCompletionTime: '2026-11-15T05:01:00.000Z',
  });
  const fetch = async (req: Request) => {
    const url = new URL(req.url);
    net.seen.push(`${req.method} ${url.pathname}?${url.searchParams.toString()}`);
    return new Response(
      JSON.stringify({
        orders: [bill('1', 100), bill('2', 250, 'partially_refunded')],
        pagination: { total: 2 },
      }),
      { headers: { 'content-type': 'application/json' } },
    );
  };
  const client = createStaffClient({
    baseUrl: 'https://api.test',
    fetch: fetch as unknown as typeof globalThis.fetch,
  });
  return { browserStaffClient: () => client };
});
import QueryHarness from '$lib/returns/test/QueryHarness.svelte';
import OpenOrdersPanel from './OpenOrdersPanel.svelte';

/**
 * CQ-14 (V-9): the till's "Today's bills" beside its open orders: today's
 * paid bills, each with its own amount, opening the bill or a return. No
 * total anywhere (STAFF never see totals; the panel shows the same to all).
 */
let app: Record<string, unknown> | null = null;
afterEach(() => {
  if (app) unmount(app);
  app = null;
  document.body.innerHTML = '';
  net.seen = [];
});

async function until(check: () => boolean, label: string) {
  for (let i = 0; i < 80; i++) {
    if (check()) return;
    await new Promise((r) => setTimeout(r, 25));
    flushSync();
  }
  throw new Error(`timed out waiting for ${label}`);
}

function render(onReturn: ((id: string) => void) | null) {
  app = mount(QueryHarness, {
    target: document.body,
    props: {
      client: createQueryClient(),
      component: OpenOrdersPanel as never,
      props: {
        orders: [],
        loading: false,
        error: null,
        now: Date.now(),
        tenant: '/retail/shop',
        orderTypes: ['counter'],
        canAddRound: false,
        canPrintKot: false,
        onRetry: () => {},
        onPay: () => {},
        onKot: () => {},
        onRound: () => {},
        onClose: () => {},
        businessId: 'b1',
        timezone: 'Asia/Kolkata',
        onReturn,
      },
    },
  });
  flushSync();
}

const openBills = async () => {
  document.querySelector<HTMLButtonElement>('[data-panel-view="bills"]')!.click();
  flushSync();
  await until(() => !!document.querySelector('[data-todays-bills]'), "today's bills");
};

describe("Today's bills (CQ-14)", () => {
  it('lists today’s completed bills with per-bill amounts and no total', async () => {
    render(null);
    // Open orders stay the default; bills load only when asked for.
    expect(net.seen).toEqual([]);
    await openBills();
    expect(net.seen[0]).toMatch(/^GET \/api\/v1\/business\/b1\/orders\?/);
    expect(net.seen[0]).toContain('status=completed');
    expect(net.seen[0]).toContain('completedFrom=');
    const amounts = [...document.querySelectorAll('[data-bill-amount]')].map((e) =>
      (e.textContent ?? '').trim(),
    );
    expect(amounts).toEqual(['₹100.00', '₹250.00']);
    // Nothing adds the bills up.
    expect(document.body.textContent).not.toContain('350');
    expect(document.querySelector('h2')?.textContent).toBe("Today's bills");
    // No Return without the right to make one; View is always there.
    expect(document.body.textContent).not.toMatch(/Return/);
    expect(document.querySelectorAll('[data-bill] button')).toHaveLength(2);
  });

  it('starts a return from a bill, and is axe-clean', async () => {
    const onReturn = vi.fn();
    render(onReturn);
    await openBills();
    const ret = document.querySelector<HTMLButtonElement>(
      '[aria-label="Return items from bill INV2627/000002"]',
    )!;
    ret.click();
    expect(onReturn).toHaveBeenCalledWith('2');
    const result = await axe.run(document.body, {
      rules: { 'color-contrast': { enabled: false } },
    });
    expect(result.violations.map((v) => v.id)).toEqual([]);
  });
});
