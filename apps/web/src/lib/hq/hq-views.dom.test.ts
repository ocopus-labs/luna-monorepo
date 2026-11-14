// @vitest-environment jsdom
import axe from 'axe-core';
import { flushSync, mount, unmount, type Component } from 'svelte';
import { afterEach, describe, expect, it, vi } from 'vitest';
// client-core's root pulls the ESC/POS encoder, which wants a canvas global.
vi.hoisted(() => {
  const g = globalThis as { ImageData?: unknown };
  g.ImageData ??= class {};
});
import type { HqComparison, HqPurchasingOutlet, HqStock } from '@ocopus/client-core';
import { PageEmpty } from '@ocopus/ui';
import HqCompareView from './HqCompareView.svelte';
import HqStockView from './HqStockView.svelte';
import {
  brandVertical,
  countingFromTexts,
  hqMeta,
  notIncludedText,
  roFirstRun,
  shortOutletName,
} from './page';
import {
  actionHref,
  isQuiet,
  leadOf,
  poSegments,
  puCounts,
  receiptSegments,
  visibleOutlets,
} from './purchasing';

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
    countingFrom: [],
    coverage: { covered: 2, grace: 1, uncovered: 1, writable: true },
    notCovered: [{ businessId: 'b4', name: 'Thane' }],
  };
}

describe('HqCompareView', () => {
  const props = (money: boolean) => ({
    data: comparison(money),
    vs: 'vs this time last week',
    changeHeader: 'vs last week',
    brandName: 'Trendz Fashion',
  });

  it('one summary and table per currency, nothing summed across currencies', async () => {
    const root = render(HqCompareView, props(true));
    const blocks = root.querySelectorAll<HTMLElement>('[data-currency]');
    expect([...blocks].map((b) => b.dataset.currency)).toEqual(['INR', 'AED']);
    expect(blocks[0]!.textContent).toContain('₹3,000');
    expect(blocks[1]!.textContent).toContain('AED');
    expect(blocks[1]!.textContent).not.toContain('₹');
    // No grand total of ₹3,000 + AED 700 anywhere.
    expect(root.textContent).not.toMatch(/3,700/);
    // Each outlet's net sales in its own currency, whole units in the table.
    const rows = [...blocks[0]!.querySelectorAll('tbody tr')].map((r) =>
      r.textContent?.replace(/\s+/g, ' '),
    );
    expect(rows.some((r) => r?.includes('Nashik') && r.includes('₹2,000'))).toBe(true);
    // The grace outlet says so; the partial mark is only on the outlet whose
    // window differs (Nashik), never a chip on every row.
    expect(root.textContent).toContain('Read only');
    expect(root.textContent?.match(/Joined during this period/g)).toHaveLength(1);
    // A change with no basis is no change: never "New".
    expect(root.textContent).not.toContain('New');
    // Outlets the plan leaves out are named once, in the footnote.
    expect(root.querySelector('[data-testid="hq-compare-folded"]')).toBeNull();
    await noAxeViolations(root);
  });

  it('without revenue visibility only order counts show', async () => {
    const root = render(HqCompareView, props(false));
    expect(root.textContent).not.toMatch(/₹|AED 700/);
    expect(root.textContent).toContain('Orders');
    await noAxeViolations(root);
  });

  it('folds outlets with no sale into one sentence under the table', () => {
    const d = comparison(true);
    const quiet = { ...outlet('b9', 'Trendz Nagpur', 0), orders: 0 };
    quiet.sales = figures(0, 0);
    d.currencies[0]!.outlets.push(quiet);
    const root = render(HqCompareView, { ...props(true), data: d });
    const folded = root.querySelector('[data-testid="hq-compare-folded"]')!;
    expect(folded.textContent).toContain('No sales at 1 outlet: Nagpur.');
    expect(root.querySelectorAll('[data-currency="INR"] tbody tr')).toHaveLength(2);
  });

  it('CQ-25: names an outlet counted only from its join, once, under the last table', async () => {
    const d = comparison(true);
    d.countingFrom = [
      {
        businessId: 'b2',
        name: 'Mehta Fashions Nashik',
        relation: 'company',
        joinedAt: '2026-10-21T04:30:00.000Z',
        timeZone: 'Asia/Kolkata',
        from: '2026-10-21',
        clip: 'instant',
      },
    ];
    const root = render(HqCompareView, { ...props(true), data: d });
    const notes = root.querySelectorAll('[data-testid="hq-counting-from"]');
    expect(notes).toHaveLength(1);
    expect(notes[0]!.textContent).toContain('when Mehta Fashions Nashik joined the brand');
    await noAxeViolations(root);
  });
});

describe('HQ page words (lib/hq/page)', () => {
  it('the header meta line names outlets and the time, never the plan', () => {
    const parts = hqMeta({ covered: 7, grace: 1, uncovered: 1, writable: true }, null);
    expect(parts).toEqual(['9 outlets', '1 read only']);
    expect(parts.join(' ')).not.toMatch(/Enterprise/);
  });

  it('names the outlets a report leaves out, once', () => {
    expect(notIncludedText([])).toBeNull();
    expect(notIncludedText([{ name: 'Thane' }])).toContain('Thane isn’t included');
    expect(notIncludedText([{ name: 'Thane' }, { name: 'Pune' }])).toContain('aren’t included');
  });

  it('drops the brand word from folded names only', () => {
    expect(shortOutletName('Trendz Andheri', 'Trendz Fashion (ui4a)')).toBe('Andheri');
    expect(shortOutletName('Trendz', 'Trendz Fashion')).toBe('Trendz');
    expect(shortOutletName('Andheri Store', 'Trendz Fashion')).toBe('Andheri Store');
  });

  it('CQ-25: keeps the full name unless a remainder of its own is left', () => {
    // An outlet named like the brand never loses the brand's first word.
    expect(shortOutletName('Mehta Fashions', 'Mehta Fashions')).toBe('Mehta Fashions');
    expect(shortOutletName('Mehta Fashions', 'Mehta Fashions Group')).toBe('Mehta Fashions');
    expect(shortOutletName('Mehta Fashions Andheri', 'Mehta Fashions')).toBe('Andheri');
    expect(shortOutletName('Mehta Fashions Andheri', 'Mehta Fashions Group')).toBe('Andheri');
    expect(shortOutletName('Trendz Andheri', 'Trendz Fashion')).toBe('Andheri');
    expect(shortOutletName('Tandoor Tales', 'Tandoor Tales')).toBe('Tandoor Tales');
    expect(shortOutletName('Tandoor Tales Bandra', 'Tandoor Tales')).toBe('Bandra');
    // A remainder made only of brand words is not its own.
    expect(shortOutletName('Tandoor Tales Kitchen', 'Tandoor Tales Kitchen Co')).toBe(
      'Tandoor Tales Kitchen',
    );
  });

  it('CQ-25: HQ words by the outlets’ business types', () => {
    expect(brandVertical(['restaurant', 'cafe'])).toBe('restaurant');
    expect(brandVertical(['retail', 'retail'])).toBe('retail');
    expect(brandVertical(['retail', 'restaurant'])).toBe('default');
    expect(brandVertical([])).toBe('default');
  });

  it('CQ-25: counting-from notes on the outlet’s clock', () => {
    const note = {
      businessId: 'b1',
      name: 'Mehta Fashions Andheri',
      joinedAt: '2026-11-10T06:30:00.000Z',
      timeZone: 'Asia/Kolkata',
      from: '2026-11-10',
      clip: 'instant' as const,
    };
    const [sales] = countingFromTexts([note]);
    expect(sales!.text).toMatch(
      /^Counting from 10 Nov 2026, 12:00(\s?pm)?, when Mehta Fashions Andheri joined the brand\.$/i,
    );
    const [books] = countingFromTexts([{ ...note, clip: 'books', from: '2026-11-11' }], 'books');
    expect(books!.text).toBe(
      'Counting Mehta Fashions Andheri from 11 Nov 2026, its first full day in the brand.',
    );
    const [year] = countingFromTexts([{ ...note, clip: 'books', from: '2026-11-11' }], 'year');
    expect(year!.text).toContain(
      'This year’s profit counts Mehta Fashions Andheri from 11 Nov 2026',
    );
  });
});

describe('HQ purchasing view model', () => {
  const po = (o: Partial<HqPurchasingOutlet>): HqPurchasingOutlet => ({
    businessId: 'x',
    name: 'X',
    kind: 'store',
    currency: 'INR',
    coverage: 'covered',
    graceUntil: null,
    link: { type: 'retail', slug: 'x' },
    draftPos: 0,
    awaitingApproval: 0,
    openPos: 0,
    overduePos: 0,
    openPoValue: '0.00',
    receiptsToBill: 0,
    receiptsToBillValue: '0.00',
    oldestReceiptToBill: null,
    posByState: { awaiting: 0, sent: 0, partlyReceived: 0, late: 0 },
    receiptsByAge: { thisWeek: 0, weeks1to4: 0, older: 0 },
    suppliersOwed: 0,
    suppliersOverdue: 0,
    balance: '0.00',
    open: '0.00',
    credit: '0.00',
    advances: '0.00',
    advancesOver30Days: '0.00',
    overdue: '0.00',
    ageing: null,
    ...o,
  });
  const currency = {
    currency: 'INR',
    outlets: 2,
    openPoValue: '300.00',
    receiptsToBillValue: '50.00',
    balance: '0.00',
    open: '0.00',
    credit: '0.00',
    advances: '0.00',
    advancesOver30Days: '0.00',
    overdue: '0.00',
    ageing: { not_due: '0.00', d0_30: '0.00', d31_60: '0.00', d61_90: '0.00', d90_plus: '0.00' },
    posByState: { awaiting: '100.00', sent: '0.00', partlyReceived: '0.00', late: '200.00' },
    receiptsByAge: { thisWeek: '0.00', weeks1to4: '0.00', older: '50.00' },
  };

  it('folds quiet outlets and filters the rest', () => {
    const late = po({ businessId: 'a', openPos: 2, overduePos: 1, kind: 'warehouse' });
    const quiet = po({ businessId: 'b' });
    expect(isQuiet(quiet)).toBe(true);
    expect(visibleOutlets([late, quiet], 'all').map((o) => o.businessId)).toEqual(['a']);
    expect(visibleOutlets([late, quiet], 'attention')).toHaveLength(1);
    expect(visibleOutlets([quiet], 'warehouses')).toHaveLength(0);
  });

  it('leads with what is owed, else what waits for a bill, never a lone ₹0', () => {
    expect(leadOf(currency)).toBe('toBill');
    expect(leadOf({ ...currency, balance: '10.00' })).toBe('owed');
    expect(leadOf({ ...currency, receiptsToBillValue: '0.00' })).toBe('onOrder');
  });

  it('context bars: the server’s money parts, or counts for counts-only roles', () => {
    const a = po({ posByState: { awaiting: 1, sent: 0, partlyReceived: 0, late: 1 } });
    const k = puCounts([a, po({ receiptsByAge: { thisWeek: 0, weeks1to4: 2, older: 1 } })]);
    expect(poSegments(currency, k).map((s) => [s.id, s.value])).toEqual([
      ['awaiting', 100],
      ['sent', 0],
      ['partly', 0],
      ['late', 200],
    ]);
    expect(poSegments(null, k).map((s) => s.value)).toEqual([1, 0, 0, 1]);
    expect(receiptSegments(null, k).map((s) => s.value)).toEqual([0, 2, 1]);
    expect(receiptSegments(null, k).every((s) => !/₹/.test(s.display))).toBe(true);
  });

  it('a tile opens the one outlet that has the thing, else the table', () => {
    const one = [po({ businessId: 'a', receiptsToBill: 2 }), po({ businessId: 'b' })];
    expect(actionHref(one, (o) => o.receiptsToBill > 0, '/inventory/bills')).toBe(
      '/retail/x/inventory/bills',
    );
    const two = one.map((o) => ({ ...o, receiptsToBill: 1 }));
    expect(actionHref(two, (o) => o.receiptsToBill > 0, '/inventory/bills')).toBe('#by-outlet');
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
        name: 'Trendz Bhiwandi WH',
        currency: 'INR',
        kind: 'warehouse',
        coverage: 'covered',
        graceUntil: null,
      },
      {
        businessId: 's1',
        name: 'Trendz Pune',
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
      displayUnit: 'piece',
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

  it('one column per outlet, warehouses marked, goods on the road, sizes as sub-rows', async () => {
    const root = render(HqStockView, { data: stock, rows, brandName: 'Trendz Fashion' });
    const heads = [...root.querySelectorAll('thead th')].map((h) => h.textContent?.trim());
    expect(heads.some((h) => h?.includes('Pune'))).toBe(true);
    expect(root.textContent).toContain('Warehouse');
    expect(root.textContent).toContain('+3 pc on the way');
    // CQ-25: outlet columns carry the full outlet name.
    expect(heads.some((h) => h?.includes('Trendz Pune'))).toBe(true);
    expect(root.textContent).toContain('M / Navy');
    // Quantities only: the matrix never shows money.
    expect(root.textContent).not.toContain('₹');
    await noAxeViolations(root);
  });

  it('CQ-25: grams show in the display unit, with the unit', async () => {
    const paneer = {
      key: 'item-2',
      name: 'Paneer',
      sku: 'PAN',
      styleCode: null,
      baseUnit: 'g',
      displayUnit: 'kg',
      onHand: '4780.000',
      inTransit: '0.000',
      totals: [],
      cells: [
        {
          businessId: 's1',
          onHand: '4780.000',
          inTransit: '0.000',
          value: null,
          inTransitValue: null,
        },
      ],
    };
    const root = render(HqStockView, { data: { ...stock, by: 'sku' as const }, rows: [paneer] });
    expect(root.textContent).toContain('4.78 kg');
    expect(root.textContent).not.toContain('4,780');
    await noAxeViolations(root);
  });
});

describe('HQ Replenish first run (CQ-25: reorder rules, not levels)', () => {
  const base = {
    unruledItems: 0,
    unruledOutlets: 0,
    setRulesHref: null,
    stockHref: '/franchise/tt/stock',
  };

  it('an outlet with par levels only is told rules make suggestions, with a link to set them', async () => {
    const r = roFirstRun({
      ...base,
      parOnly: 1,
      setRulesHref: '/restaurant/tt-andheri/inventory/reorder',
    });
    const root = render(PageEmpty, {
      kind: 'first-run',
      level: 2,
      icon: 'inventory',
      title: 'Nothing is suggested yet: no outlet has reorder rules',
      ...r,
    } as never);
    expect(root.textContent).toContain('par levels but no reorder rules');
    expect(root.textContent).toContain('only a reorder rule creates a suggestion');
    expect(root.textContent).not.toMatch(/reorder levels?/);
    const link = root.querySelector<HTMLAnchorElement>('a[href$="/inventory/reorder"]');
    expect(link?.textContent).toContain('Set reorder rules');
    await noAxeViolations(root);
  });

  it('without par levels it speaks of rules and links to stock', () => {
    const r = roFirstRun({ ...base, parOnly: 0, unruledItems: 3, unruledOutlets: 2 });
    expect(r.description).toContain('reorder rules');
    expect(r.description).not.toMatch(/reorder levels?/);
    expect(r.action.href).toBe('/franchise/tt/stock');
  });
});
