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
vi.mock('$lib/session/staff', async () => {
  const { createStaffClient } = await import('@ocopus/client-core');
  const credit = (id: string, balance: number, over: Record<string, unknown> = {}) => ({
    creditId: id,
    orderId: 'o-src',
    orderNumber: 'ORD-src',
    invoiceNumber: 'INV2627/000007',
    currency: 'INR',
    creditAmount: 1000,
    creditBalance: balance,
    expiresAt: null,
    usable: true,
    createdAt: '2026-11-14T10:00:00.000Z',
    ...over,
  });
  const fetch = async (req: Request) => {
    const url = new URL(req.url);
    net.seen.push(`${req.method} ${url.pathname}?${url.searchParams.toString()}`);
    return new Response(
      JSON.stringify({
        credits: [
          credit('aaaa1111-0000-4000-8000-000000000001', 500),
          credit('bbbb2222-0000-4000-8000-000000000002', 200, { currency: 'USD' }),
          credit('cccc3333-0000-4000-8000-000000000003', 0, { usable: false }),
        ],
        hasMore: true,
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
import QueryHarness from './test/QueryHarness.svelte';
import ReturnCreditTender from './ReturnCreditTender.svelte';

/**
 * CQ-14 (V-4): with a customer on the bill, the pay screen lists that
 * customer's open exchange credits; "Use" applies one like a scanned slip.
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

function render(customerId: string | null) {
  const applied: Array<{ creditId: string; amountMinor: bigint; balanceMinor: bigint }> = [];
  app = mount(QueryHarness, {
    target: document.body,
    props: {
      client: createQueryClient(),
      component: ReturnCreditTender as never,
      props: {
        businessId: 'b1',
        currency: 'INR',
        dueMinor: 30000n,
        offline: false,
        customerId,
        onApply: (c: (typeof applied)[number]) => applied.push(c),
      },
    },
  });
  flushSync();
  return applied;
}

describe('Customer exchange credits on the pay screen (CQ-14)', () => {
  it('lists the customer’s usable credits in the bill’s currency and applies one up to what is due', async () => {
    const applied = render('c-1');
    await until(() => !!document.querySelector('[data-customer-credits]'), 'the credits');
    expect(net.seen).toEqual(['GET /api/v1/business/b1/returns/credits?customerId=c-1']);
    const rows = document.querySelectorAll('[data-customer-credit]');
    expect(rows).toHaveLength(1);
    expect(rows[0]!.textContent).toContain('AAAA1111');
    expect(rows[0]!.textContent).toContain('₹500.00');
    expect(rows[0]!.textContent).toContain('INV2627/000007');
    document.querySelector<HTMLButtonElement>('[data-customer-credit-use]')!.click();
    expect(applied).toEqual([
      {
        creditId: 'aaaa1111-0000-4000-8000-000000000001',
        amountMinor: 30000n,
        balanceMinor: 50000n,
      },
    ]);
    // More than the list holds: scan the slip for the rest.
    expect(document.querySelector('[data-customer-credits-more]')?.textContent).toContain(
      'scan the slip',
    );
    // The slip can still be typed or scanned.
    expect(document.querySelector('[data-credit-open]')).not.toBeNull();
    const result = await axe.run(document.body, {
      rules: { 'color-contrast': { enabled: false } },
    });
    expect(result.violations.map((v) => v.id)).toEqual([]);
  });

  it('no customer on the bill: nothing is fetched', () => {
    render(null);
    flushSync();
    expect(net.seen).toEqual([]);
    expect(document.querySelector('[data-customer-credits]')).toBeNull();
  });
});
