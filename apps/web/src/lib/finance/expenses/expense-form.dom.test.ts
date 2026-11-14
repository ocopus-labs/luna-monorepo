// @vitest-environment jsdom
import axe from 'axe-core';
import { flushSync, mount, unmount } from 'svelte';
import { afterEach, describe, expect, it, vi } from 'vitest';
// client-core's root pulls the ESC/POS encoder, which wants a canvas global.
vi.hoisted(() => {
  const g = globalThis as { ImageData?: unknown };
  g.ImageData ??= class {};
});
import { createStaffClient } from '@ocopus/client-core';
import ExpenseFormSheet from './ExpenseFormSheet.svelte';

/**
 * CQ-30: an owner adding an expense can save it "Already paid" (on by
 * default, the payment method is already picked); the switch is never
 * offered to whoever can't mark expenses paid, nor on an edit.
 */

let app: Record<string, unknown> | null = null;
afterEach(() => {
  if (app) unmount(app);
  app = null;
  document.body.innerHTML = '';
});

const ROW = {
  id: 'e-1',
  title: 'Milk',
  amount: 1200,
  currency: 'INR',
  categoryId: 'cat-1',
  expenseDate: '2026-11-14',
  paymentMethod: 'cash',
  status: 'paid',
  updatedAt: '2026-11-14T10:00:00Z',
};

function render(props: Record<string, unknown>) {
  const sent: Array<{ method: string; path: string; body: Record<string, unknown> | null }> = [];
  const fetch = vi.fn(async (req: Request) => {
    const body =
      req.method === 'GET' ? null : ((await req.clone().json()) as Record<string, unknown>);
    sent.push({ method: req.method, path: new URL(req.url).pathname, body });
    return new Response(JSON.stringify({ message: 'ok', expense: ROW }), {
      status: 201,
      headers: { 'content-type': 'application/json' },
    });
  }) as unknown as typeof globalThis.fetch;
  const onSaved = vi.fn();
  const target = document.createElement('div');
  document.body.appendChild(target);
  app = mount(ExpenseFormSheet, {
    target,
    props: {
      open: true,
      businessId: 'b1',
      currency: 'INR',
      client: createStaffClient({ baseUrl: 'https://api.test', fetch }),
      categories: [{ id: 'cat-1', name: 'Groceries', isActive: true }] as never,
      defaultDate: '2026-11-14',
      today: '2026-11-14',
      role: 'restaurant_owner',
      onSaved,
      ...props,
    },
  });
  flushSync();
  return { sent, onSaved };
}

const settle = async () => {
  for (let i = 0; i < 6; i++) {
    await new Promise((r) => setTimeout(r, 0));
    flushSync();
  }
};
const paidRow = () => document.body.querySelector<HTMLElement>('[data-expense-paid]');
const paidSwitch = () => paidRow()?.querySelector<HTMLElement>('[role="switch"]') ?? null;

function type(input: HTMLInputElement, value: string) {
  input.value = value;
  input.dispatchEvent(new Event('input', { bubbles: true }));
}

async function fillAndSave() {
  const form = document.body.querySelector('form')!;
  const inputs = [...form.querySelectorAll<HTMLInputElement>('input:not([type="hidden"])')];
  type(inputs[0]!, 'Milk'); // title
  type(inputs[1]!, '1200'); // amount
  flushSync();
  form.querySelector<HTMLButtonElement>('button[type="submit"]')!.click();
  await settle();
}

describe('Expense form: Already paid (CQ-30)', () => {
  it('an owner gets the switch on by default and the expense is sent paid', async () => {
    const { sent, onSaved } = render({ canMarkPaid: true });
    expect(paidRow()?.textContent).toContain('Already paid');
    expect(paidSwitch()?.getAttribute('aria-checked')).toBe('true');
    const result = await axe.run(paidRow()!, { rules: { 'color-contrast': { enabled: false } } });
    expect(result.violations.map((v) => `${v.id}: ${v.help}`)).toEqual([]);
    await fillAndSave();
    const post = sent.find((s) => s.method === 'POST');
    expect(post?.path).toMatch(/\/business\/b1\/expenses$/);
    expect(post?.body).toMatchObject({
      title: 'Milk',
      amount: 1200,
      paymentMethod: 'cash',
      paid: true,
    });
    expect(onSaved).toHaveBeenCalled();
  });

  it('switched off, the expense is sent without paid (approved, to be paid later)', async () => {
    const { sent } = render({ canMarkPaid: true });
    paidSwitch()!.click();
    flushSync();
    expect(paidSwitch()?.getAttribute('aria-checked')).toBe('false');
    await fillAndSave();
    const post = sent.find((s) => s.method === 'POST');
    expect(post?.body).not.toHaveProperty('paid');
  });

  it.each([
    ['a manager', 'manager', false],
    ['a staff member', 'staff', false],
    ['an owner role without mark-paid access', 'restaurant_owner', false],
    ['a manager even if access said yes', 'manager', true],
  ])('%s never sees it and never sends paid', async (_l, role, canMarkPaid) => {
    const { sent } = render({ role, canMarkPaid });
    expect(paidRow()).toBeNull();
    await fillAndSave();
    const post = sent.find((s) => s.method === 'POST');
    expect(post?.body).toBeTruthy();
    expect(post?.body).not.toHaveProperty('paid');
  });

  it('is not offered when editing (paying is its own step there)', () => {
    render({ canMarkPaid: true, expense: { ...ROW, status: 'approved' } });
    expect(paidRow()).toBeNull();
  });
});
