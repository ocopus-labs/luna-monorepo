// @vitest-environment jsdom
import { flushSync, mount, tick, unmount } from 'svelte';
import { afterEach, describe, expect, it, vi } from 'vitest';
// client-core's root pulls the ESC/POS encoder, which wants a canvas global.
vi.hoisted(() => {
  const g = globalThis as { ImageData?: unknown };
  g.ImageData ??= class {};
});
vi.mock('$env/dynamic/public', () => ({ env: {} }));
vi.mock('$lib/session/staff', () => ({ browserStaffClient: () => ({}) }));
vi.mock('$lib/analytics/gate', () => ({ track: () => {} }));
import { createQueryClient, createStaffClient, parseOrder } from '@ocopus/client-core';
import { KitchenTicket } from '@ocopus/ui';
import QueryHarness from '$lib/returns/test/QueryHarness.svelte';
import OrderLines from './OrderLines.svelte';

/**
 * CQ-8 (R-10): after the KOT the cancel sheet asks how many (1 of 4 naan),
 * and the order and the kitchen ticket show the 3 left beside the 1 cancelled.
 */

let app: Record<string, unknown> | null = null;
afterEach(() => {
  if (app) unmount(app);
  app = null;
  document.body.innerHTML = '';
});

const KOT = '2026-11-14T12:00:00.000Z';
const naan = (over: Record<string, unknown> = {}) => ({
  id: 'i-naan',
  menuItemId: 'm-naan',
  name: 'Butter Naan',
  quantity: 4,
  basePrice: 45,
  totalPrice: 180,
  status: 'preparing',
  kotPrintedAt: KOT,
  kotRound: 1,
  ...over,
});
const orderJson = (items: unknown[]) => ({
  id: 'o-1',
  orderNumber: 'ORD-1',
  status: 'preparing',
  paymentStatus: 'pending',
  orderType: 'dine_in',
  currency: 'INR',
  items,
  pricing: { subtotal: 180, taxAmount: 9, discountAmount: 0, total: 189 },
  balanceDue: 189,
  auditTrail: [],
});
/** As the API answers after cancelling 1 of 4: the line at 3, the part cancelled. */
const SPLIT = orderJson([
  naan({ quantity: 3, totalPrice: 135 }),
  naan({
    id: 'p-1',
    quantity: 1,
    totalPrice: 45,
    status: 'cancelled',
    splitFrom: 'i-naan',
    cancellationReason: 'customer_changed_mind',
  }),
]);

async function settle() {
  for (let n = 0; n < 6; n++) {
    await tick();
    await new Promise((r) => setTimeout(r, 0));
  }
}

function renderLines(raw: unknown) {
  const fetch = vi.fn(
    async (_req: Request) =>
      new Response(JSON.stringify({ message: 'Item cancelled', order: SPLIT }), {
        headers: { 'content-type': 'application/json' },
      }),
  );
  const client = createStaffClient({
    baseUrl: 'https://api.test',
    fetch: fetch as unknown as typeof globalThis.fetch,
  });
  const target = document.createElement('main');
  document.body.appendChild(target);
  app = mount(QueryHarness, {
    target,
    props: {
      client: createQueryClient(),
      component: OrderLines as never,
      props: {
        order: parseOrder(raw),
        businessId: 'b-1',
        client,
        canItemStatus: true,
        canEdit: true,
        lockedForStaff: false,
        onChanged: () => {},
      },
    },
  });
  flushSync();
  return { target, fetch };
}

const buttonNamed = (root: ParentNode, name: string | RegExp) =>
  [...root.querySelectorAll('button')].find((b) =>
    typeof name === 'string'
      ? b.textContent?.replace(/\s+/g, ' ').trim() === name || b.getAttribute('aria-label') === name
      : name.test(b.textContent ?? '') || name.test(b.getAttribute('aria-label') ?? ''),
  );

describe('OrderLines: cancel part of a line the kitchen has', () => {
  it('a sent line has no quantity stepper; Cancel item asks how many and sends only that many, once', async () => {
    const { target, fetch } = renderLines(orderJson([naan()]));
    buttonNamed(target, /Butter Naan/)!.click();
    flushSync();
    // Fewer of a sent line is a void: no inline stepper.
    expect(target.querySelector('[aria-label^="One less"], [aria-label^="Remove"]')).toBeNull();
    buttonNamed(target, 'Cancel item')!.click();
    await settle();
    expect(document.body.textContent).toContain('How many to cancel');
    expect(document.body.textContent).toContain('0 of 4 stay on the order');
    const minus = [...document.querySelectorAll<HTMLButtonElement>('button')].find(
      (b) => b.getAttribute('aria-label') === 'One less Butter Naan',
    )!;
    for (let i = 0; i < 3; i++) {
      minus.click();
      flushSync();
    }
    expect(document.body.textContent).toContain('3 of 4 stay on the order');
    expect(document.body.textContent).toContain('Cancel 1 Butter Naan?');
    const confirm = [...document.querySelectorAll<HTMLButtonElement>('button')]
      .filter((b) => b.textContent?.trim() === 'Cancel item')
      .at(-1)!;
    confirm.click();
    await settle();
    expect(fetch).toHaveBeenCalledTimes(1);
    const req = fetch.mock.calls[0]![0];
    expect(req.method).toBe('PATCH');
    expect(req.url).toContain('/orders/o-1/items/i-naan/cancel');
    const body = JSON.parse(await req.text()) as Record<string, unknown>;
    expect(body).toMatchObject({ reason: 'customer_changed_mind', quantity: 1 });
    expect(body.cancelledLineId).toMatch(/^[0-9a-f-]{36}$/);
  });

  it('cancelling all of it sends no quantity (a whole-line void, as before)', async () => {
    const { target, fetch } = renderLines(orderJson([naan()]));
    buttonNamed(target, /Butter Naan/)!.click();
    flushSync();
    buttonNamed(target, 'Cancel item')!.click();
    await settle();
    [...document.querySelectorAll<HTMLButtonElement>('button')]
      .filter((b) => b.textContent?.trim() === 'Cancel item')
      .at(-1)!
      .click();
    await settle();
    const body = JSON.parse(await fetch.mock.calls[0]![0].text()) as Record<string, unknown>;
    expect(body).not.toHaveProperty('quantity');
    expect(body).not.toHaveProperty('cancelledLineId');
  });

  it('after the split: 3 naan live, 1 naan struck through and cancelled', () => {
    const { target } = renderLines(SPLIT);
    const rows = [...target.querySelectorAll('li')];
    expect(rows).toHaveLength(2);
    expect(rows[0]!.textContent).toMatch(/^\s*3\s*Butter Naan/);
    expect(rows[0]!.querySelector('.line-through')).toBeNull();
    expect(rows[1]!.textContent).toMatch(/^\s*1\s*Butter Naan/);
    expect(rows[1]!.querySelector('.line-through')?.textContent).toBe('Butter Naan');
  });
});

describe('KDS ticket after cancelling 1 of 4', () => {
  it('shows 3 to make and the 1 cancelled, struck through', () => {
    const order = parseOrder(SPLIT);
    const target = document.createElement('main');
    document.body.appendChild(target);
    app = mount(KitchenTicket, {
      target,
      props: {
        number: '1',
        place: 'Table 4',
        elapsed: '2m',
        ageText: '2 min',
        band: 'normal',
        viewOnly: true,
        items: order.lines.map((l) => ({
          id: l.id,
          quantity: l.quantity,
          name: l.name,
          options: l.options,
          note: l.notes,
          status: l.status,
          statusLabel: l.status === 'cancelled' ? 'Cancelled' : 'Cooking',
        })),
      },
    });
    flushSync();
    const rows = [...target.querySelectorAll('li')];
    expect(rows.map((r) => r.textContent?.replace(/\s+/g, ' ').trim())).toEqual([
      expect.stringMatching(/^3 Butter Naan/),
      expect.stringMatching(/^1 Butter Naan Cancelled/),
    ]);
    expect(rows[0]!.querySelector('.line-through')).toBeNull();
    expect(rows[1]!.querySelector('.line-through')?.textContent).toBe('Butter Naan');
  });
});
