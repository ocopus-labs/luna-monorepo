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
import type { ManualTender, SaleTenderDraft } from '@ocopus/client-core';
import CounterPayPanel from './CounterPayPanel.svelte';

/**
 * ORD-3b: "Pay now" builds the tenders for the bill before the order
 * exists and hands them to the till in one go; on a 409 it shows the
 * server's figure and asks to confirm again. Restaurants get no Pay later.
 */

let app: Record<string, unknown> | null = null;
afterEach(() => {
  if (app) unmount(app);
  app = null;
  document.body.innerHTML = '';
});

interface Overrides {
  totalMinor?: bigint;
  tenders?: ManualTender[];
  initialTender?: string;
  mode?: 'online' | 'offline';
  mismatch?: { expectedMinor: bigint; tenderedMinor: bigint } | null;
  canPayLater?: boolean;
  wentThrough?: boolean;
  offlineCaps?: {
    manager: boolean;
    limits: { cashPerPeriod: number; upiPerTxn: number } | null;
    usedThisPeriod: number;
  } | null;
}

function render(o: Overrides = {}) {
  const submitted: { rows: SaleTenderDraft[]; lateCash: boolean }[] = [];
  const target = document.createElement('div');
  document.body.appendChild(target);
  app = mount(CounterPayPanel, {
    target,
    props: {
      totalMinor: o.totalMinor ?? 24150n,
      currency: 'INR',
      tenders: o.tenders ?? ['cash', 'card', 'upi'],
      initialTender: (o.initialTender ?? 'cash') as ManualTender,
      mode: o.mode ?? 'online',
      businessId: 'b1',
      businessName: 'Chai Point',
      upiQr: false,
      busy: false,
      error: null,
      unknown: false,
      mismatch: o.mismatch ?? null,
      drawerClosed: null,
      offlineCaps: o.offlineCaps ?? null,
      canPayLater: o.canPayLater ?? false,
      wentThrough: o.wentThrough ?? false,
      onStartNext: () => undefined,
      tenant: '/restaurant/chai',
      showKeys: false,
      onSubmit: (rows, opts) => submitted.push({ rows, lateCash: opts.lateCash }),
      onBack: () => undefined,
      onPayLater: () => undefined,
    },
  });
  flushSync();
  const submit = () => {
    target.querySelector<HTMLButtonElement>('[data-counter-pay-submit]')!.click();
    flushSync();
  };
  return { target, submitted, submit };
}

const button = (root: HTMLElement, text: string) =>
  [...root.querySelectorAll('button')].find((b) => b.textContent?.trim() === text)!;

describe('CounterPayPanel (ORD-3b)', () => {
  it('cash: Exact sends one tender for the whole bill', () => {
    const { target, submitted, submit } = render();
    expect(target.querySelector('[data-counter-total]')?.textContent).toContain('241.50');
    submit();
    expect(submitted).toHaveLength(1);
    expect(submitted[0]!.rows).toEqual([
      expect.objectContaining({ method: 'cash', amountMinor: 24150n, cashReceivedMinor: 24150n }),
    ]);
    expect(submitted[0]!.lateCash).toBe(false);
  });

  it('cash: a quick amount shows the change and is what was handed over', () => {
    const { target, submitted, submit } = render();
    button(target, '₹300').click();
    flushSync();
    expect(target.querySelector('[data-change]')?.textContent).toContain('58.50');
    submit();
    expect(submitted[0]!.rows[0]).toMatchObject({ amountMinor: 24150n, cashReceivedMinor: 30000n });
  });

  it('online card needs the slip reference before it sends', () => {
    const { target, submitted, submit } = render({ initialTender: 'card' });
    submit();
    expect(submitted).toHaveLength(0);
    expect(target.querySelector('[role="alert"]')).not.toBeNull();
  });

  it('split: two parts that add up to the bill', () => {
    const { target, submitted, submit } = render({
      initialTender: 'split',
      totalMinor: 10001n,
      tenders: ['cash', 'upi'],
    });
    expect(target.querySelectorAll('[data-counter-part]')).toHaveLength(2);
    submit();
    expect(submitted[0]!.rows.map((r) => r.amountMinor)).toEqual([5000n, 5001n]);
  });

  it('QA-F2 (POS-4) split: editing a part rebalances the last; parts that miss the bill cannot be recorded', () => {
    const { target, submitted, submit } = render({
      initialTender: 'split',
      totalMinor: 180955n,
      tenders: ['cash', 'upi'],
    });
    const amount = (n: number) =>
      target.querySelectorAll('[data-counter-part]')[n - 1]!.querySelector<HTMLInputElement>('input')!;
    const type = (n: number, value: string) => {
      const input = amount(n);
      input.value = value;
      input.dispatchEvent(new Event('input', { bubbles: true }));
      flushSync();
    };
    type(1, '1000');
    expect(amount(2).value.replace(/,/g, '')).toBe('809.55');
    const record = target.querySelector<HTMLButtonElement>('[data-counter-pay-submit]')!;
    expect(record.disabled).toBe(false);
    // Editing the last part leaves the others: now they miss the bill.
    type(2, '500');
    expect(amount(1).value.replace(/,/g, '')).toBe('1000');
    expect(record.disabled).toBe(true);
    submit();
    expect(submitted).toHaveLength(0);
    // More than the bill in part 1: the last part goes to zero, still unbalanced.
    type(1, '2000');
    expect(amount(2).value.replace(/,/g, '')).toBe('0.00');
    expect(record.disabled).toBe(true);
    // Back within the bill: the last part takes the rest again.
    type(1, '900');
    expect(amount(2).value.replace(/,/g, '')).toBe('909.55');
    expect(record.disabled).toBe(false);
    submit();
    expect(submitted[0]!.rows.map((r) => r.amountMinor)).toEqual([90000n, 90955n]);
  });

  it('a total mismatch shows the server figure and asks to confirm it', () => {
    const { target, submitted, submit } = render({
      totalMinor: 25000n,
      mismatch: { expectedMinor: 25000n, tenderedMinor: 24150n },
    });
    const note = target.querySelector('[data-counter-mismatch]')?.textContent ?? '';
    expect(note).toContain('250.00');
    expect(note).toContain('241.50');
    const primary = target.querySelector('[data-counter-pay-submit]')?.textContent ?? '';
    expect(primary).toMatch(/Confirm/);
    submit();
    expect(submitted[0]!.rows[0]).toMatchObject({ amountMinor: 25000n });
  });

  it('Pay later only where the vertical allows it', () => {
    expect(render().target.querySelector('[data-counter-pay-later]')).toBeNull();
    unmount(app!);
    app = null;
    expect(
      render({ canPayLater: true }).target.querySelector('[data-counter-pay-later]'),
    ).not.toBeNull();
  });

  it('offline: staff over the till limit are stopped without seeing any total', () => {
    const { target, submitted, submit } = render({
      mode: 'offline',
      offlineCaps: {
        manager: false,
        limits: { cashPerPeriod: 100, upiPerTxn: 2000 },
        usedThisPeriod: 90,
      },
    });
    expect(target.querySelector<HTMLButtonElement>('[data-counter-pay-submit]')!.disabled).toBe(
      true,
    );
    submit();
    expect(submitted).toHaveLength(0);
    // The limit and what was taken stay hidden from staff.
    expect(target.textContent).not.toContain('100.00');
    expect(target.textContent).not.toContain('90.00');
  });

  it('a sale that went through on an earlier try offers only the next sale', () => {
    const { target, submitted } = render({ wentThrough: true });
    expect(target.querySelector('[data-counter-pay-submit]')).toBeNull();
    expect(target.querySelector('[data-counter-start-next]')).not.toBeNull();
    expect(submitted).toHaveLength(0);
  });

  it('has no serious accessibility violation', async () => {
    const { target } = render();
    const result = await axe.run(target, {
      rules: { 'color-contrast': { enabled: false }, region: { enabled: false } },
    });
    expect(
      result.violations.filter((v) => v.impact === 'serious' || v.impact === 'critical'),
    ).toEqual([]);
  });
});
