// @vitest-environment jsdom
import axe from 'axe-core';
import { flushSync, mount, unmount } from 'svelte';
import { afterEach, describe, expect, it, vi } from 'vitest';
// client-core's root pulls the ESC/POS encoder, which wants a canvas global.
const net = vi.hoisted(() => {
  const g = globalThis as { ImageData?: unknown };
  g.ImageData ??= class {};
  return {
    seen: [] as string[],
    balance: 500 as number,
    usable: true,
    customerId: null as string | null,
  };
});
vi.mock('$lib/session/staff', async () => {
  const { createStaffClient } = await import('@ocopus/client-core');
  const fetch = async (req: Request) => {
    net.seen.push(`${req.method} ${new URL(req.url).pathname}`);
    return new Response(
      JSON.stringify({
        creditId: 'cr-12345678-aaaa',
        orderId: 'o-1',
        currency: 'INR',
        creditAmount: 1000,
        creditBalance: net.balance,
        expiresAt: null,
        usable: net.usable,
        redemptions: [],
        customerId: net.customerId,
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
import ReturnCreditTender from './ReturnCreditTender.svelte';
import CounterPayPanel from '$lib/pos/CounterPayPanel.svelte';

/**
 * ORD-5 "Return credit" in the payment panels: the server's balance is
 * shown, Apply takes up to what is due (the rest stays on the credit), and
 * offline it only says, calmly, that credit is checked online.
 */

let app: Record<string, unknown> | null = null;
afterEach(() => {
  if (app) unmount(app);
  app = null;
  document.body.innerHTML = '';
  net.seen = [];
  net.balance = 500;
  net.usable = true;
  net.customerId = null;
});

async function until(check: () => boolean, label: string) {
  for (let i = 0; i < 60; i++) {
    if (check()) return;
    await new Promise((r) => setTimeout(r, 25));
    flushSync();
  }
  throw new Error(`timed out waiting for ${label}`);
}

function tender(props: Partial<Parameters<typeof mount>[1]['props']> & Record<string, unknown>) {
  const applied: Array<{ creditId: string; amountMinor: bigint; balanceMinor: bigint }> = [];
  const target = document.createElement('div');
  document.body.appendChild(target);
  app = mount(ReturnCreditTender, {
    target,
    props: {
      businessId: 'b1',
      currency: 'INR',
      dueMinor: 30000n,
      offline: false,
      onApply: (c: { creditId: string; amountMinor: bigint; balanceMinor: bigint }) =>
        applied.push(c),
      ...props,
    },
  });
  flushSync();
  return { target, applied };
}

describe('ReturnCreditTender (ORD-5)', () => {
  it('offline: a calm note, no lookup and nothing to apply', () => {
    const { target } = tender({ offline: true });
    expect(target.querySelector('[data-credit-offline]')?.textContent).toContain('checked online');
    expect(target.querySelector('[data-credit-open]')).toBeNull();
    expect(net.seen).toEqual([]);
  });

  it('a credit smaller than the bill is used in full', async () => {
    const { target, applied } = tender({ dueMinor: 80000n });
    target.querySelector<HTMLButtonElement>('[data-credit-open]')!.click();
    flushSync();
    const input = target.querySelector<HTMLInputElement>('[data-credit-input]')!;
    input.value = ' cr-12345678-aaaa ';
    input.dispatchEvent(new Event('input', { bubbles: true }));
    flushSync();
    target.querySelector('form')!.requestSubmit();
    await until(() => !!target.querySelector('[data-credit-found]'), 'the balance');
    expect(net.seen).toEqual(['GET /api/v1/business/b1/returns/credits/cr-12345678-aaaa']);
    expect(target.querySelector('[data-credit-balance]')?.textContent).toContain('500.00');
    target.querySelector<HTMLButtonElement>('[data-credit-apply]')!.click();
    expect(applied).toEqual([
      { creditId: 'cr-12345678-aaaa', amountMinor: 50000n, balanceMinor: 50000n },
    ]);
  });

  it('a credit bigger than what is due takes only the due; the rest stays on it', async () => {
    net.balance = 1000;
    const { target, applied } = tender({ dueMinor: 30000n, initialCreditId: 'cr-12345678-aaaa' });
    await until(() => !!target.querySelector('[data-credit-found]'), 'the balance');
    expect(target.textContent).toContain('stays on the credit');
    expect(target.textContent).toContain('700.00');
    target.querySelector<HTMLButtonElement>('[data-credit-apply]')!.click();
    expect(applied[0]!.amountMinor).toBe(30000n);
  });

  it('CQ-14: a customer’s credit on a sale without that customer asks to attach them, never applies', async () => {
    net.customerId = 'c-1';
    const { target, applied } = tender({ initialCreditId: 'cr-12345678-aaaa', autoApply: true });
    await until(() => !!target.querySelector('[data-credit-found]'), 'the balance');
    expect(target.textContent).toContain('Attach that customer');
    expect(target.querySelector('[data-credit-apply]')).toBeNull();
    expect(applied).toEqual([]);
  });

  it('a used-up credit cannot be applied', async () => {
    net.balance = 0;
    net.usable = false;
    const { target } = tender({ initialCreditId: 'cr-12345678-aaaa' });
    await until(() => !!target.querySelector('[data-credit-found]'), 'the balance');
    expect(target.querySelector('[data-credit-apply]')).toBeNull();
    expect(target.textContent).toContain('Nothing is left');
  });

  it('QA-F2 (POS-2): autoApply applies an exchange credit once, as soon as it is looked up', async () => {
    net.balance = 1000;
    const { applied } = tender({
      dueMinor: 30000n,
      initialCreditId: 'cr-12345678-aaaa',
      autoApply: true,
    });
    await until(() => applied.length > 0, 'the credit applied');
    expect(applied).toEqual([
      { creditId: 'cr-12345678-aaaa', amountMinor: 30000n, balanceMinor: 100000n },
    ]);
  });

  it('QA-F2 (POS-2): autoApply never applies a used-up credit', async () => {
    net.balance = 0;
    net.usable = false;
    const { target, applied } = tender({ initialCreditId: 'cr-12345678-aaaa', autoApply: true });
    await until(() => !!target.querySelector('[data-credit-found]'), 'the balance');
    expect(applied).toEqual([]);
  });

  it('has no serious accessibility violation', async () => {
    const { target } = tender({ initialCreditId: 'cr-12345678-aaaa' });
    await until(() => !!target.querySelector('[data-credit-found]'), 'the balance');
    const result = await axe.run(target, {
      rules: { 'color-contrast': { enabled: false }, region: { enabled: false } },
    });
    expect(
      result.violations.filter((v) => v.impact === 'serious' || v.impact === 'critical'),
    ).toEqual([]);
  });
});

describe('CounterPayPanel with return credit (ORD-5)', () => {
  function panel(totalMinor: bigint, mode: 'online' | 'offline' = 'online') {
    const submitted: Array<{
      rows: unknown[];
      credit: { creditId: string; amountMinor: bigint } | null;
    }> = [];
    const target = document.createElement('div');
    document.body.appendChild(target);
    app = mount(CounterPayPanel, {
      target,
      props: {
        totalMinor,
        currency: 'INR',
        tenders: ['cash', 'card', 'upi'],
        initialTender: 'cash',
        mode,
        businessId: 'b1',
        businessName: 'Luna Store',
        upiQr: false,
        busy: false,
        error: null,
        unknown: false,
        mismatch: null,
        drawerClosed: null,
        offlineCaps: null,
        canPayLater: false,
        showKeys: false,
        returnCredit: true,
        initialCreditId: 'cr-12345678-aaaa',
        onSubmit: (rows, opts) => submitted.push({ rows, credit: opts.credit }),
        onBack: () => undefined,
        onPayLater: () => undefined,
      },
    });
    flushSync();
    return { target, submitted };
  }

  it('credit plus cash for the rest: the credit goes with the sale, cash covers what is left', async () => {
    net.balance = 500;
    const { target, submitted } = panel(80000n);
    // QA-F2 (POS-2): an exchange's credit is applied as soon as it is looked up.
    await until(() => !!target.querySelector('[data-credit-applied]'), 'the credit applied');
    expect(target.querySelector('[data-credit-applied]')?.textContent).toContain('CR123456');
    expect(target.querySelector('[data-counter-total]')?.textContent).toContain('300.00');
    target.querySelector<HTMLButtonElement>('[data-counter-pay-submit]')!.click();
    flushSync();
    expect(submitted[0]!.credit).toEqual({ creditId: 'cr-12345678-aaaa', amountMinor: 50000n });
    expect(submitted[0]!.rows).toMatchObject([{ method: 'cash', amountMinor: 30000n }]);
  });

  it('a credit that covers the bill sends no other tender', async () => {
    net.balance = 1000;
    const { target, submitted } = panel(60000n);
    await until(() => !!target.querySelector('[data-credit-applied]'), 'the credit applied');
    expect(target.querySelector('[data-credit-covers]')).not.toBeNull();
    target.querySelector<HTMLButtonElement>('[data-counter-pay-submit]')!.click();
    flushSync();
    expect(submitted[0]).toEqual({
      rows: [],
      credit: { creditId: 'cr-12345678-aaaa', amountMinor: 60000n },
    });
  });

  it('offline the till says credit is checked online and never looks it up', () => {
    const { target } = panel(60000n, 'offline');
    expect(target.querySelector('[data-credit-offline]')).not.toBeNull();
    expect(net.seen).toEqual([]);
  });
});
