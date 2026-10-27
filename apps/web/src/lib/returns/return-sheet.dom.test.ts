// @vitest-environment jsdom
import axe from 'axe-core';
import { flushSync, mount, unmount } from 'svelte';
import { afterEach, describe, expect, it, vi } from 'vitest';
// client-core's root pulls the ESC/POS encoder, which wants a canvas global.
vi.hoisted(() => {
  const g = globalThis as { ImageData?: unknown };
  g.ImageData ??= class {};
});
vi.mock('$lib/session/staff', () => ({ browserStaffClient: () => ({}) }));
import { createQueryClient, createStaffClient } from '@ocopus/client-core';
import QueryHarness from './test/QueryHarness.svelte';
import ReturnSheet from './ReturnSheet.svelte';

/**
 * ORD-4/5 return sheet: lines and quantities only go to the server, the
 * amount shown is the server's quote, the settlement is chosen, and an
 * exchange ends on the credit with a way into the till.
 */

let app: Record<string, unknown> | null = null;
afterEach(() => {
  if (app) unmount(app);
  app = null;
  document.body.innerHTML = '';
});

const RETURNABLE = {
  orderId: 'o-1',
  orderNumber: 'ORD-7',
  invoiceNumber: 'INV2627/000010',
  invoicedAt: '2026-10-20T10:00:00Z',
  paymentStatus: 'paid',
  currency: 'INR',
  returnable: true,
  lines: [
    {
      orderLineId: 'l-shirt',
      name: 'Shirt',
      variantLabel: 'M / Blue',
      menuItemId: 'm-1',
      quantity: 3,
      returnedQty: 0,
      returnableQty: 3,
      taxRate: 5,
      taxableValue: 2700,
      taxValue: 135,
      totalValue: 2835,
      returnableValue: 2835,
    },
    {
      orderLineId: 'l-cap',
      name: 'Cap',
      menuItemId: 'm-2',
      quantity: 1,
      returnedQty: 1,
      returnableQty: 0,
      taxRate: 18,
      taxableValue: 450,
      taxValue: 81,
      totalValue: 531,
      returnableValue: 0,
    },
  ],
  payments: [{ paymentId: 'p-1', method: 'cash', refundable: 3366 }],
  refundable: 3366,
};

function render(extra: Record<string, unknown> = {}) {
  const sent: Array<{ method: string; path: string; body: Record<string, unknown> | null }> = [];
  const fetch = vi.fn(async (req: Request) => {
    const path = new URL(req.url).pathname;
    const body =
      req.method === 'POST' ? ((await req.clone().json()) as Record<string, unknown>) : null;
    sent.push({ method: req.method, path, body });
    let reply: unknown = {};
    if (path.endsWith('/returns/returnable/o-1')) reply = RETURNABLE;
    else if (path.endsWith('/returns/quote'))
      reply = {
        orderId: 'o-1',
        currency: 'INR',
        lines: [
          {
            orderLineId: 'l-shirt',
            name: 'Shirt · M / Blue',
            qty: 3,
            taxableValue: 2700,
            taxValue: 135,
            totalValue: 2835,
          },
        ],
        taxableValue: 2700,
        taxValue: 135,
        totalValue: 2835,
      };
    else if (path.endsWith('/returns'))
      reply = {
        salesReturn: {
          id: 'cr-12345678-aaaa',
          businessId: 'b1',
          orderId: 'o-1',
          orderNumber: 'ORD-7',
          invoiceNumber: 'INV2627/000010',
          settlement: 'exchange_credit',
          currency: 'INR',
          taxableValue: '2700.00',
          taxValue: '135.00',
          totalValue: '2835.00',
          refundIds: ['rf-1'],
          creditAmount: '2835.00',
          creditBalance: '2835.00',
          creditExpiresAt: null,
          reason: null,
          createdBy: 'u1',
          createdAt: '2026-10-25T10:00:00Z',
          lines: [],
          refunds: [
            {
              refundId: 'rf-1',
              paymentId: 'p-1',
              amount: 2835,
              method: 'exchange_credit',
              creditNoteNumber: 'INV2627/C000003',
              creditNoteFinancialYear: '2026-27',
            },
          ],
        },
        orderPaymentStatus: 'refunded',
      };
    return new Response(JSON.stringify(reply), { headers: { 'content-type': 'application/json' } });
  }) as unknown as typeof globalThis.fetch;
  const client = createStaffClient({ baseUrl: 'https://api.test', fetch });
  const done = vi.fn();
  const target = document.createElement('div');
  document.body.appendChild(target);
  app = mount(QueryHarness, {
    target,
    props: {
      client: createQueryClient(),
      component: ReturnSheet as never,
      props: {
        open: true,
        businessId: 'b1',
        businessName: 'Luna Store',
        client,
        tenant: '/retail/luna',
        timezone: 'Asia/Kolkata',
        orderId: 'o-1',
        canSell: true,
        onDone: done,
        ...extra,
      },
    },
  });
  flushSync();
  return { sent, done };
}

const settle = async (ms = 0) => {
  await new Promise((r) => setTimeout(r, ms));
  flushSync();
};
async function until(check: () => boolean, label: string) {
  for (let i = 0; i < 60; i++) {
    if (check()) return;
    await settle(25);
  }
  throw new Error(`timed out waiting for ${label}`);
}
const q = <T extends Element>(sel: string) => document.body.querySelector<T>(sel);

describe('ReturnSheet (ORD-4/5)', () => {
  it('previews the server value, sends lines only, and ends an exchange on the credit', async () => {
    const { sent, done } = render();
    await until(() => !!q('[data-return-line]'), 'returnable lines');
    // The variant label is shown with the line; a fully returned line can't be picked.
    expect(q('[data-return-lines]')?.textContent).toContain('Shirt · M / Blue');
    expect(q('[data-return-lines]')?.textContent).toContain('Cap');
    expect(document.body.querySelectorAll('[data-return-line] [role="checkbox"]')).toHaveLength(1);

    q<HTMLButtonElement>('[data-return-line] [role="checkbox"]')!.click();
    await until(() => sent.some((s) => s.path.endsWith('/returns/quote')), 'quote');
    await until(() => !!q('[data-return-total]'), 'total');
    const quote = sent.find((s) => s.path.endsWith('/returns/quote'))!;
    expect(quote.body).toEqual({ orderId: 'o-1', lines: [{ orderLineId: 'l-shirt', qty: 3 }] });
    expect(q('[data-return-total]')?.textContent).toContain('2,835.00');

    const credit = [...document.body.querySelectorAll<HTMLElement>('[role="radio"]')].find((r) =>
      r.textContent?.includes('Exchange credit'),
    )!;
    credit.click();
    flushSync();
    expect(q('[data-settle-hint]')?.textContent).toContain('No money goes back');
    await until(() => !q<HTMLButtonElement>('[data-return-review]')!.disabled, 'review enabled');
    q<HTMLButtonElement>('[data-return-review]')!.click();
    flushSync();
    q<HTMLButtonElement>('[data-return-confirm]')!.click();
    await until(() => !!q('[data-return-done]'), 'the done step');

    const post = sent.find((s) => s.method === 'POST' && s.path.endsWith('/returns'))!;
    expect(post.body).toMatchObject({
      orderId: 'o-1',
      lines: [{ orderLineId: 'l-shirt', qty: 3, restock: true }],
      refundMethod: 'exchange_credit',
    });
    expect(post.body).not.toHaveProperty('amount');
    expect(String(post.body!.idempotencyKey)).toMatch(/^[A-Za-z0-9_.:-]{8,100}$/);
    expect(q('[data-credit-note]')?.textContent).toBe('INV2627/C000003');
    expect(q('[data-credit-balance]')?.textContent).toContain('2,835.00');
    expect(q<HTMLAnchorElement>('[data-start-exchange]')?.getAttribute('href')).toBe(
      '/retail/luna/pos?credit=cr-12345678-aaaa',
    );
    expect(done).toHaveBeenCalledOnce();
  });

  it('QA-F2 (POS-2/7): on the till, Start exchange sale hands the credit over in place; no quote after issuing', async () => {
    const started = vi.fn();
    const { sent } = render({ onStartExchange: started });
    await until(() => !!q('[data-return-line]'), 'returnable lines');
    q<HTMLButtonElement>('[data-return-line] [role="checkbox"]')!.click();
    await until(() => !!q('[data-return-total]'), 'total');
    [...document.body.querySelectorAll<HTMLElement>('[role="radio"]')]
      .find((r) => r.textContent?.includes('Exchange credit'))!
      .click();
    flushSync();
    await until(() => !q<HTMLButtonElement>('[data-return-review]')!.disabled, 'review enabled');
    q<HTMLButtonElement>('[data-return-review]')!.click();
    flushSync();
    q<HTMLButtonElement>('[data-return-confirm]')!.click();
    await until(() => !!q('[data-return-done]'), 'the done step');
    const quotes = () => sent.filter((s) => s.path.endsWith('/returns/quote')).length;
    const before = quotes();
    await settle(300);
    // The lines just returned are never priced again (that could only be a 409).
    expect(quotes()).toBe(before);
    const start = q<HTMLElement>('[data-start-exchange]')!;
    expect(start.tagName).toBe('BUTTON');
    start.click();
    flushSync();
    expect(started).toHaveBeenCalledWith('cr-12345678-aaaa');
    await until(() => !q('[data-return-done]'), 'the sheet closed');
  });

  it('QA-F2 (POS-7): the invoice field shows an example in the store series', async () => {
    render({ orderId: null, invoiceExample: 'ANDH2627/000123' });
    await until(() => !!q('[data-return-sheet] input'), 'the invoice field');
    expect(q<HTMLInputElement>('[data-return-sheet] input')?.placeholder).toBe(
      'e.g. ANDH2627/000123',
    );
  });

  it('cash back on a cash-paid bill needs no reason', async () => {
    render();
    await until(() => !!q('[data-return-line]'), 'returnable lines');
    q<HTMLButtonElement>('[data-return-line] [role="checkbox"]')!.click();
    await until(() => !!q('[data-return-total]'), 'total');
    const cash = [...document.body.querySelectorAll<HTMLElement>('[role="radio"]')].find(
      (r) => r.textContent?.trim() === 'Cash',
    )!;
    cash.click();
    flushSync();
    await until(() => !q<HTMLButtonElement>('[data-return-review]')!.disabled, 'review enabled');
    expect(q('[data-settle-hint]')?.textContent).toContain('cash from the drawer');
  });

  it('RX-19: restock is per line: a damaged piece is sent without restock', async () => {
    const { sent } = render();
    await until(() => !!q('[data-return-line]'), 'returnable lines');
    // No line picked: no restock switch yet.
    expect(q('[data-return-restock]')).toBeNull();
    q<HTMLButtonElement>('[data-return-line] [role="checkbox"]')!.click();
    await until(() => !!q('[data-return-restock] [role="switch"]'), 'the line restock switch');
    const sw = q<HTMLButtonElement>('[data-return-restock] [role="switch"]')!;
    expect(sw.getAttribute('aria-checked')).toBe('true');
    sw.click();
    flushSync();
    expect(sw.getAttribute('aria-checked')).toBe('false');
    await until(() => !q<HTMLButtonElement>('[data-return-review]')!.disabled, 'review enabled');
    q<HTMLButtonElement>('[data-return-review]')!.click();
    flushSync();
    expect(q('[data-return-restock-summary]')?.textContent?.trim()).toBe('Not restocked');
    q<HTMLButtonElement>('[data-return-confirm]')!.click();
    await until(() => !!q('[data-return-done]'), 'the done step');
    const post = sent.find((s) => s.method === 'POST' && s.path.endsWith('/returns'))!;
    // No `restock: true`: the server reads a missing flag as "not back in stock".
    expect(post.body!.lines).toEqual([{ orderLineId: 'l-shirt', qty: 3 }]);
  });

  it("RX-19: a STAFF member's return over their limit can't be reviewed", async () => {
    const { sent } = render({ limit: 2000 });
    await until(() => !!q('[data-return-line]'), 'returnable lines');
    q<HTMLButtonElement>('[data-return-line] [role="checkbox"]')!.click();
    await until(() => !!q('[data-return-total]'), 'total');
    await until(() => !!document.body.textContent?.includes('Over your return limit'), 'the warning');
    expect(document.body.textContent).toContain('2,000.00');
    expect(q<HTMLButtonElement>('[data-return-review]')!.disabled).toBe(true);
    expect(sent.some((s) => s.method === 'POST' && s.path.endsWith('/returns'))).toBe(false);
  });

  it('has no serious accessibility violation', async () => {
    render();
    await until(() => !!q('[data-return-line]'), 'returnable lines');
    const result = await axe.run(q('[data-return-sheet]')!, {
      rules: { 'color-contrast': { enabled: false }, region: { enabled: false } },
    });
    expect(
      result.violations.filter((v) => v.impact === 'serious' || v.impact === 'critical'),
    ).toEqual([]);
  });
});
