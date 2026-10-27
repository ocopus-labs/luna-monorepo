// @vitest-environment jsdom
import axe from 'axe-core';
import { flushSync, mount, unmount, type Component } from 'svelte';
import { afterEach, describe, expect, it, vi } from 'vitest';
// client-core's root pulls the ESC/POS encoder, which wants a canvas global.
vi.hoisted(() => {
  const g = globalThis as { ImageData?: unknown };
  g.ImageData ??= class {};
});
import type { HqComparison, HqStock } from '@ocopus/client-core';
import CoverageHeader from './CoverageHeader.svelte';
import HqCompareView from './HqCompareView.svelte';
import HqOutletList from './HqOutletList.svelte';
import HqStockView from './HqStockView.svelte';
import NotCoveredList from './NotCoveredList.svelte';
import { changeView } from './format';

/**
 * RX-38 HQ screens' building blocks: per-currency blocks that never add
 * across currencies, no money for a role without it, uncovered outlets by
 * name only, warehouses and goods on the road in the stock grid, and no axe
 * violations.
 */

let app: Record<string, unknown> | null = null;
afterEach(() => {
  if (app) unmount(app);
  app = null;
  document.body.innerHTML = '';
});

function render<P extends Record<string, unknown>>(C: Component<P>, props: P): HTMLElement {
  const target = document.createElement('main');
  document.body.appendChild(target);
  app = mount(C, { target, props });
  flushSync();
  return target;
}

async function noAxeViolations(root: HTMLElement) {
  const result = await axe.run(root, { rules: { 'color-contrast': { enabled: false } } });
  expect(result.violations.map((v) => `${v.id}: ${v.help}`)).toEqual([]);
}

const figures = (net: number, bills: number) => ({
  netSales: net,
  grossSales: net,
  refunds: 0,
  tax: 0,
  bills,
  creditNotes: 0,
  averageBill: bills ? net / bills : null,
});
const change = (previous: number, now: number) => ({
  previous,
  change: now - previous,
  changePct: previous ? Math.round(((now - previous) / previous) * 1000) / 10 : null,
});
const outlet = (id: string, name: string, net: number, money = true) => ({
  businessId: id,
  name,
  timeZone: 'Asia/Kolkata',
  from: '2026-10-26',
  to: '2026-10-26',
  previousFrom: '2026-10-19',
  previousTo: '2026-10-19',
  orders: 3,
  ordersChange: change(2, 3),
  sales: money ? figures(net, 3) : null,
  change: money
    ? {
        netSales: change(net / 2, net),
        grossSales: change(net / 2, net),
        refunds: change(0, 0),
        bills: change(2, 3),
        averageBill: null,
      }
    : null,
  sharePct: money ? 50 : null,
  rank: 1,
  partial: id === 'b2',
  coverage: (id === 'b2' ? 'grace' : 'covered') as 'covered' | 'grace',
  graceUntil: id === 'b2' ? '2026-11-02T00:00:00.000Z' : null,
});

function comparison(money: boolean): HqComparison {
  return {
    asOf: '2026-10-26T10:00:00.000Z',
    money,
    mode: 'same_weekday',
    partial: true,
    currencies: [
      {
        currency: 'INR',
        sales: money ? figures(3000, 6) : null,
        change: money
          ? {
              netSales: change(1500, 3000),
              grossSales: change(1500, 3000),
              refunds: change(0, 0),
              bills: change(4, 6),
              averageBill: change(375, 500),
            }
          : null,
        outlets: [outlet('b1', 'Pune', 1000, money), outlet('b2', 'Nashik', 2000, money)],
      },
      {
        currency: 'AED',
        sales: money ? figures(700, 2) : null,
        change: null,
        outlets: [outlet('b3', 'Dubai', 700, money)],
      },
    ],
    coverage: { covered: 2, grace: 1, uncovered: 1, writable: true },
    notCovered: [{ businessId: 'b4', name: 'Thane' }],
  };
}

describe('HqCompareView', () => {
  it('one block per currency, each outlet in its own currency, nothing summed across', async () => {
    const root = render(HqCompareView, { data: comparison(true), changeLabel: 'vs last week' });
    const sections = root.querySelectorAll('section');
    expect(sections).toHaveLength(2);
    expect(sections[0]!.dataset.currency).toBe('INR');
    expect(sections[1]!.dataset.currency).toBe('AED');
    expect(sections[0]!.textContent).toContain('₹3,000.00');
    expect(sections[1]!.textContent).toContain('AED');
    expect(sections[1]!.textContent).not.toContain('₹');
    // No grand total of ₹3,000 + AED 700 anywhere.
    expect(root.textContent).not.toMatch(/3,700/);
    const nets = [...root.querySelectorAll('[data-net-sales]')].map((c) =>
      c.textContent?.replace(/\s+/g, ' ').trim(),
    );
    expect(nets).toEqual(['₹1,000.00', '₹2,000.00', 'AED 700.00']);
    expect(root.textContent).toContain('Partial');
    expect(root.textContent).toContain('Read only until');
    await noAxeViolations(root);
  });

  it('without revenue visibility only order counts show', async () => {
    const root = render(HqCompareView, { data: comparison(false), changeLabel: 'vs last week' });
    expect(root.querySelectorAll('[data-net-sales]')).toHaveLength(0);
    expect(root.textContent).not.toMatch(/₹|AED \d/);
    expect(root.textContent).toContain('Orders');
    await noAxeViolations(root);
  });
});

describe('NotCoveredList and CoverageHeader', () => {
  it('lists uncovered outlets by name with no figures', async () => {
    const root = render(NotCoveredList, { outlets: [{ businessId: 'b4', name: 'Thane' }] });
    expect(root.textContent).toContain('Thane');
    expect(root.textContent).toContain('Not on Enterprise');
    expect(root.textContent).not.toMatch(/\d/);
    await noAxeViolations(root);
  });

  it('says HQ is read only, and offers plans to owners only', async () => {
    const coverage = { covered: 0, grace: 1, uncovered: 2, writable: false };
    let root = render(CoverageHeader, { coverage, owner: true });
    expect(root.textContent).toContain('HQ is read only');
    expect(root.querySelector('a[href="/dashboard/billing"]')).not.toBeNull();
    await noAxeViolations(root);
    unmount(app!);
    app = null;
    document.body.innerHTML = '';
    root = render(CoverageHeader, { coverage, owner: false });
    expect(root.querySelector('a[href="/dashboard/billing"]')).toBeNull();
  });
});

describe('HqStockView', () => {
  const stock: HqStock = {
    asOf: '2026-10-26T10:00:00.000Z',
    money: true,
    by: 'style',
    brandCatalog: true,
    outlets: [
      {
        businessId: 'w1',
        name: 'Bhiwandi WH',
        currency: 'INR',
        kind: 'warehouse',
        coverage: 'covered',
        graceUntil: null,
      },
      {
        businessId: 's1',
        name: 'Pune',
        currency: 'INR',
        kind: 'store',
        coverage: 'covered',
        graceUntil: null,
      },
    ],
    rows: [],
    nextCursor: null,
    outletTotals: [
      { businessId: 'w1', currency: 'INR', items: 4, value: '1200.00', inTransitValue: '0.00' },
      { businessId: 's1', currency: 'INR', items: 2, value: '300.00', inTransitValue: '150.00' },
    ],
    byCurrency: [{ currency: 'INR', value: '1500.00', inTransitValue: '150.00' }],
    coverage: { covered: 2, grace: 0, uncovered: 0, writable: true },
    notCovered: [],
  };
  const rows = [
    {
      key: 'item-1',
      name: 'Kurta',
      sku: null,
      styleCode: 'KRT-01',
      baseUnit: 'pc',
      onHand: '9.000',
      inTransit: '3.000',
      totals: [{ currency: 'INR', value: '900.00', inTransitValue: '300.00' }],
      cells: [
        {
          businessId: 'w1',
          onHand: '7.000',
          inTransit: '0.000',
          value: '700.00',
          inTransitValue: '0.00',
        },
        {
          businessId: 's1',
          onHand: '2.000',
          inTransit: '3.000',
          value: '200.00',
          inTransitValue: '300.00',
        },
      ],
      variants: [
        {
          variantId: 'v1',
          label: 'M / Navy',
          sku: 'KRT-01-M',
          cells: [
            {
              businessId: 's1',
              onHand: '2.000',
              inTransit: '0.000',
              value: null,
              inTransitValue: null,
            },
          ],
        },
      ],
    },
  ];

  it('marks warehouses, shows goods on the road and each outlet’s value', async () => {
    const root = render(HqStockView, { data: stock, rows });
    expect(root.textContent).toContain('Warehouse');
    expect(root.textContent).toContain('+3 on the way');
    expect(root.textContent).toContain('M / Navy');
    const values = [...root.querySelectorAll('[data-stock-value]')].map((c) =>
      c.textContent?.trim(),
    );
    expect(values).toEqual(['₹1,200.00', '₹300.00']);
    await noAxeViolations(root);
  });

  it('hides every value without revenue visibility', () => {
    const root = render(HqStockView, {
      data: { ...stock, money: false, byCurrency: null },
      rows,
    });
    expect(root.querySelectorAll('[data-stock-value]')).toHaveLength(0);
    expect(root.textContent).not.toContain('₹');
  });
});

describe('changeView', () => {
  it('signs, tones and the "new" case', () => {
    expect(changeView({ previous: 100, change: 25, changePct: 25 })).toMatchObject({
      text: '+25%',
      tone: 'success',
    });
    expect(changeView({ previous: 100, change: -10, changePct: -10 })).toMatchObject({
      text: '−10%',
      tone: 'destructive',
    });
    expect(changeView({ previous: 100, change: 10, changePct: 10 }, true)?.tone).toBe(
      'destructive',
    );
    expect(changeView({ previous: 0, change: 50, changePct: null })).toMatchObject({
      isNew: true,
    });
    expect(changeView({ previous: 0, change: 0, changePct: null })?.text).toBe('0%');
    expect(changeView(null)).toBeNull();
  });
});

describe('HqOutletList (QA HQ-2 phone rows)', () => {
  it('stacks every figure under its label, with detail lines, tones and links, and passes axe', async () => {
    const root = render(HqOutletList, {
      label: 'Purchasing by outlet',
      testid: 'list',
      rows: [
        {
          id: 'b-1',
          name: 'Trendz Andheri',
          note: ['Warehouse'],
          fields: [
            { id: 'open', label: 'Open POs', value: '2', detail: ['₹1,200.00', '0 to approve'] },
            { id: 'overdue', label: 'Past due', value: '₹50.00', tone: 'warning' as const },
          ],
          actions: [
            { label: 'Payables', href: '/x/payables', ariaLabel: 'Payables, Trendz Andheri' },
          ],
        },
      ],
    });
    const list = root.querySelector('[data-testid="list"]')!;
    expect(list.getAttribute('aria-label')).toBe('Purchasing by outlet');
    expect(list.className).toContain('sm:hidden');
    const row = list.querySelector('[data-outlet="b-1"]')!;
    expect(row.textContent).toContain('Trendz Andheri');
    expect(row.textContent).toContain('Warehouse');
    const open = row.querySelector('[data-field="open"]')!;
    expect(open.querySelector('dt')!.textContent).toBe('Open POs');
    expect(open.querySelector('dd')!.textContent).toContain('₹1,200.00');
    expect(open.querySelector('dd')!.textContent).toContain('0 to approve');
    expect(row.querySelector('[data-field="overdue"] dd')!.className).toContain(
      'text-warning-soft-foreground',
    );
    const link = row.querySelector('a')!;
    expect(link.getAttribute('href')).toBe('/x/payables');
    expect(link.getAttribute('aria-label')).toBe('Payables, Trendz Andheri');
    await noAxeViolations(root);
  });
});
