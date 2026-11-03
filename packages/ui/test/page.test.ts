import { render, screen } from '@testing-library/svelte';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import {
  TILE_MIN,
  allZero,
  cellMoneyText,
  countText,
  currencySymbol,
  deltaText,
  foldRows,
  isZero,
  kpiGridLayout,
  moneyText,
  namesText,
} from '../src/page';
import ActionList from '../src/page/ActionList.svelte';
import BucketBar from '../src/page/BucketBar.svelte';
import Cell from '../src/page/Cell.svelte';
import FactList from '../src/page/FactList.svelte';
import FilterBar from '../src/page/FilterBar.svelte';
import FormFooter from '../src/page/FormFooter.svelte';
import Kpi from '../src/page/Kpi.svelte';
import PageEmpty from '../src/page/PageEmpty.svelte';
import PageHeader from '../src/page/PageHeader.svelte';
import TableSkeleton from '../src/page/TableSkeleton.svelte';
import KpiHarness from './fixtures/KpiHarness.svelte';
import SectionHarness from './fixtures/SectionHarness.svelte';
import SettingsGroupHarness from './fixtures/SettingsGroupHarness.svelte';
import { expectAccessible } from './axe';

const NBSP = String.fromCharCode(0xa0);

describe('moneyText: cached formatters say exactly what toLocaleString did (VIZ-7)', () => {
  const old = (abs: number, d: number) =>
    abs.toLocaleString('en-IN', { minimumFractionDigits: d, maximumFractionDigits: d });
  const DIGITS = { INR: 2, USD: 2, AED: 2, JPY: 0, KWD: 3 } as const;
  const VALUES = [0, 0.5, 1, 99.99, 98_450, 98_450.5, 1_841_206.5, 12_34_56_789.125, -2_500.75];
  it.each(Object.entries(DIGITS))('%s', (currency, d) => {
    for (const v of VALUES) {
      const t = cellMoneyText(v, currency);
      const abs = Math.abs(v);
      expect(t?.exact).toContain(old(abs, d));
      expect(moneyText(v, currency, { compactFrom: Infinity, minor: true })?.exact).toBe(t?.exact);
    }
  });
});

describe('moneyText: compact from one lakh in summaries', () => {
  it('compacts INR in lakh and crore and keeps the exact amount', () => {
    expect(moneyText('2112506.50', 'INR')).toMatchObject({
      short: '₹21.1L',
      exact: '₹21,12,506.50',
      compacted: true,
    });
    expect(moneyText(100000, 'INR')?.short).toBe('₹1L');
    expect(moneyText(99999, 'INR')?.short).toBe('₹99,999');
    expect(moneyText(34000000, 'INR')?.short).toBe('₹3.4Cr');
    expect(moneyText(18400000, 'INR')?.short).toBe('₹1.8Cr');
    expect(moneyText(18400000000, 'INR')?.short).toBe('₹1840Cr');
    expect(moneyText(12500000, 'INR')?.short).toBe('₹1.3Cr');
  });

  it('shows whole units below the threshold, minor units only when asked', () => {
    expect(moneyText(98450, 'INR')).toMatchObject({ short: '₹98,450', compacted: true });
    expect(moneyText(98450, 'INR')?.exact).toBe('₹98,450.00');
    expect(moneyText(2104.13, 'INR')?.short).toBe('₹2,104');
    expect(moneyText(2104.13, 'INR', { minor: true })?.short).toBe('₹2,104.13');
    expect(moneyText(2104, 'INR', { minor: true })?.short).toBe('₹2,104');
  });

  it('uses the outlet currency, never assuming rupees', () => {
    expect(moneyText(250000, 'USD')).toMatchObject({ short: '$250K', exact: '$2,50,000.00' });
    expect(moneyText(1_250_000, 'USD')?.short).toBe('$1.3M');
    expect(moneyText(3_400_000_000, 'EUR')?.short).toBe('€3.4B');
    expect(moneyText(98000, 'AED')?.short).toBe(['AED', '98,000'].join(NBSP));
    expect(moneyText(150000, 'AED')?.short).toBe(['AED', '150K'].join(NBSP));
    expect(moneyText(1234.5, 'JPY')?.exact).toBe('JP¥1,235');
    expect(moneyText(12.345, 'KWD')?.exact).toBe(['KWD', '12.345'].join(NBSP));
    expect(currencySymbol('INR')).toBe('₹');
  });

  it('signs negatives with a real minus and passes unknowns through', () => {
    expect(moneyText(-150000, 'INR')?.short).toBe('−₹1.5L');
    expect(moneyText(-150000, 'INR')).toMatchObject({ negative: true });
    expect(moneyText(null, 'INR')).toBeNull();
    expect(moneyText('', 'INR')).toBeNull();
    expect(moneyText('abc', 'INR')).toBeNull();
    expect(moneyText(0, 'INR')).toMatchObject({ short: '₹0', zero: true });
  });
});

describe('table and zero rules', () => {
  it('a table cell is whole units, never compact', () => {
    expect(cellMoneyText('7402044.00', 'INR')?.short).toBe('₹74,02,044');
    expect(cellMoneyText('7402044.60', 'INR')?.short).toBe('₹74,02,045');
    expect(cellMoneyText(1_250_000, 'USD')?.short).toBe('$12,50,000');
  });

  it('counts, zeros and all-zero checks', () => {
    expect(countText(1812)).toBe('1,812');
    expect(countText('125000')).toBe('1,25,000');
    expect(countText(null)).toBe('—');
    expect(isZero('0.00')).toBe(true);
    expect(isZero(null)).toBe(false);
    expect(allZero(['0.00', 0, null])).toBe(true);
    expect(allZero(['0.00', '12.00'])).toBe(false);
  });

  it('folds rows with nothing in them and names them once', () => {
    const rows = ['A', 'B', 'C', 'D', 'E', 'F'].map((name, i) => ({ name, v: i % 2 }));
    const { rows: kept, folded } = foldRows(rows, (r) => r.v === 0);
    expect(kept.map((r) => r.name)).toEqual(['B', 'D', 'F']);
    expect(folded.map((r) => r.name)).toEqual(['A', 'C', 'E']);
    expect(namesText(['Andheri', 'Bandra'])).toBe('Andheri, Bandra');
    expect(namesText(['Andheri', 'Bandra', 'Colaba', 'Dadar', 'Powai'])).toBe(
      'Andheri, Bandra, Colaba and 2 more',
    );
  });

  it('deltas: words, sign and tone; no basis means no delta', () => {
    expect(deltaText(118, 100, { vs: 'vs last Wed' })).toEqual({
      text: '+18% vs last Wed',
      tone: 'success',
      direction: 'up',
    });
    expect(deltaText(97, 100, { vs: 'vs ₹2,159' })).toMatchObject({
      text: '−3% vs ₹2,159',
      tone: 'destructive',
      direction: 'down',
    });
    expect(deltaText(120, 100, { vs: 'vs last month', higherIsBetter: false })?.tone).toBe(
      'destructive',
    );
    expect(deltaText(100.2, 100, { vs: 'vs x' })).toMatchObject({ direction: 'flat' });
    expect(deltaText(50, 0, { vs: 'vs x' })).toBeNull();
    expect(deltaText(50, null, { vs: 'vs x' })).toBeNull();
  });
});

describe('KpiGrid layout rules (kpi-layout.ts)', () => {
  it('lead beside only with a breakdown and an even tile count, from 44 rem', () => {
    const at1280 = 890 - 96; // content column at 1280 with the sidebar, minus page padding
    expect(
      kpiGridLayout({ width: at1280, tiles: 4, hasLead: true, leadBreakdown: true }),
    ).toMatchObject({
      leadBeside: true,
      columns: 2,
    });
    expect(
      kpiGridLayout({ width: at1280, tiles: 3, hasLead: true, leadBreakdown: true }).leadBeside,
    ).toBe(false);
    expect(
      kpiGridLayout({ width: at1280, tiles: 4, hasLead: true, leadBreakdown: false }).leadBeside,
    ).toBe(false);
    expect(
      kpiGridLayout({ width: at1280, tiles: 4, hasLead: true, leadBreakdown: true, stack: true })
        .leadBeside,
    ).toBe(false);
    expect(
      kpiGridLayout({ width: 700, tiles: 4, hasLead: true, leadBreakdown: true }).leadBeside,
    ).toBe(false);
  });

  it('a tile is never under 240 px', () => {
    const widths = [480, 560, 704, 794, 890, 1000, 1184, 1400];
    const cases = widths.flatMap((width) =>
      [1, 2, 3, 4, 5, 6].flatMap((tiles) =>
        [true, false].map((leadBreakdown) => ({ width, tiles, hasLead: true, leadBreakdown })),
      ),
    );
    for (const input of cases) {
      const l = kpiGridLayout(input);
      expect(l.cellsWidth / l.columns).toBeGreaterThanOrEqual(TILE_MIN);
    }
  });

  it('band layout: as many columns as tiles when they fit; four go 2 × 2 under 60 rem', () => {
    expect(
      kpiGridLayout({ width: 1184, tiles: 3, hasLead: true, leadBreakdown: false }).columns,
    ).toBe(3);
    expect(
      kpiGridLayout({ width: 794, tiles: 3, hasLead: true, leadBreakdown: false }).columns,
    ).toBe(3);
    expect(
      kpiGridLayout({ width: 900, tiles: 4, hasLead: false, leadBreakdown: false }).columns,
    ).toBe(2);
    expect(
      kpiGridLayout({ width: 1184, tiles: 4, hasLead: false, leadBreakdown: false }).columns,
    ).toBe(4);
  });

  it('odd tiles: the last spans the row in a two-column grid', () => {
    expect(
      kpiGridLayout({ width: 600, tiles: 3, hasLead: true, leadBreakdown: false }),
    ).toMatchObject({
      columns: 2,
      spanLast: true,
    });
    expect(
      kpiGridLayout({ width: 600, tiles: 4, hasLead: true, leadBreakdown: false }).spanLast,
    ).toBe(false);
    expect(
      kpiGridLayout({ width: 1184, tiles: 3, hasLead: true, leadBreakdown: false }).spanLast,
    ).toBe(false);
  });
});

describe('Kpi', () => {
  it('money: compact figure, exact amount for screen readers and on focus', async () => {
    const { container } = render(Kpi, {
      props: {
        label: 'Owed to suppliers',
        amount: '2112506.50',
        currency: 'INR',
        emphasis: 'lead',
      },
    });
    const figure = container.querySelector('[tabindex="0"]');
    expect(figure?.textContent).toContain('₹21.1L');
    expect(figure?.querySelector('.sr-only')?.textContent).toBe('₹21,12,506.50');
    await expectAccessible(container);
  });

  it('below a lakh the figure is exact and needs no tooltip', () => {
    const { container } = render(Kpi, {
      props: { label: 'Advances', amount: 50000, currency: 'INR' },
    });
    expect(container.textContent).toContain('₹50,000');
    expect(container.querySelector('[tabindex="0"]')).toBeTruthy(); // exact keeps paise
  });

  it('a zero that needs nothing is one quiet line, never a big figure', () => {
    const { container } = render(Kpi, {
      props: { label: 'Waiting for your approval', value: '0', quietLine: 'Nothing to approve' },
    });
    expect(container.querySelector('[data-quiet]')).toBeTruthy();
    expect(container.textContent).toContain('Nothing to approve');
    expect(container.textContent).not.toMatch(/0/);
  });

  it('restricted: counts-only roles see who can, not a dash', () => {
    const { container } = render(Kpi, {
      props: { label: 'Owed', amount: '120000', currency: 'INR', restricted: 'Shown to owners' },
    });
    expect(container.querySelector('[data-restricted]')).toBeTruthy();
    expect(container.textContent).toContain('Shown to owners');
    expect(container.textContent).not.toContain('₹');
  });

  it('its own failed load: "—", Couldn’t load and a labelled Retry', async () => {
    const onRetry = vi.fn();
    render(Kpi, { props: { label: 'Net sales', value: null, onRetry } });
    expect(screen.getByText('—')).toBeTruthy();
    await userEvent.click(screen.getByRole('button', { name: 'Retry Net sales' }));
    expect(onRetry).toHaveBeenCalledOnce();
  });

  it('loading draws a skeleton, not a figure', () => {
    const { container } = render(Kpi, { props: { label: 'Bills', value: '42', loading: true } });
    expect(container.querySelectorAll('[data-skeleton]').length).toBeGreaterThan(0);
    expect(container.textContent).not.toContain('42');
  });

  it('a delta reads as words with an arrow; an action is a link at the bottom', () => {
    const { getByRole, container } = render(Kpi, {
      props: {
        label: 'On order',
        value: '₹4.8L',
        delta: { text: '+4 vs last Wed', tone: 'success', direction: 'up' },
        action: { href: '#pos', label: 'Open purchase orders' },
      },
    });
    expect(container.textContent).toContain('+4 vs last Wed');
    expect(getByRole('link', { name: /Open purchase orders/ }).getAttribute('href')).toBe('#pos');
  });
});

describe('KpiGrid', () => {
  it('is one labelled surface of terms and figures, busy while loading', async () => {
    const { container } = render(KpiHarness, { props: { loading: true } });
    const grid = container.querySelector('[data-slot=kpi-grid]');
    expect(grid?.getAttribute('aria-busy')).toBe('true');
    expect(grid?.getAttribute('aria-label')).toBe('Purchasing summary');
    expect(container.querySelector('dl')).toBeTruthy();
    await expectAccessible(container);
  });

  it('loaded: lead with a breakdown and four tiles; quiet tiles span', async () => {
    const { container } = render(KpiHarness, { props: {} });
    expect(container.querySelector('[data-lead] [data-breakdown]')).toBeTruthy();
    expect(
      container.querySelectorAll('.kpi-cells > [data-slot=kpi]:not([data-quiet])'),
    ).toHaveLength(4);
    expect(container.querySelectorAll('.kpi-cells > [data-quiet]')).toHaveLength(1);
    await expectAccessible(container);
  });

  it('a whole-summary error is one ErrorState with Retry', async () => {
    const onRetry = vi.fn();
    render(KpiHarness, { props: { error: { message: 'Server down', onRetry } } });
    expect(screen.getByText('Server down')).toBeTruthy();
    await userEvent.click(screen.getByRole('button', { name: /Retry/ }));
    expect(onRetry).toHaveBeenCalledOnce();
  });
});

describe('page parts', () => {
  it('PageHeader: one h1, back link, actions on the title line', async () => {
    const { container } = render(PageHeader, {
      props: {
        title: 'Purchasing',
        description: 'What every outlet owes and has on order.',
        back: { href: '/hq', label: 'HQ' },
      },
    });
    expect(screen.getByRole('heading', { level: 1, name: 'Purchasing' })).toBeTruthy();
    expect(screen.getByRole('link', { name: 'HQ' }).getAttribute('href')).toBe('/hq');
    await expectAccessible(container);
  });

  it('Section: titled region; partial error keeps the rest; busy while loading', async () => {
    const { container, rerender } = render(SectionHarness, { props: {} });
    expect(screen.getByRole('region', { name: /By outlet/ })).toBeTruthy();
    expect(screen.getByText('Nothing open at 6 outlets')).toBeTruthy();
    await expectAccessible(container);
    await rerender({ loading: true });
    expect(container.querySelector('[data-slot=section]')?.getAttribute('aria-busy')).toBe('true');
    await rerender({ loading: false, error: { message: 'Timed out', onRetry: () => {} } });
    expect(screen.getByText('Timed out')).toBeTruthy();
    expect(screen.queryByText('Rows here')).toBeNull();
    expect(screen.queryByText('Nothing open at 6 outlets')).toBeNull();
  });

  it('PageEmpty: first-run action, filtered Clear, locked and restricted', async () => {
    const onClear = vi.fn();
    const first = render(PageEmpty, {
      props: {
        kind: 'first-run',
        title: 'No purchase orders yet',
        description: 'Orders you send to suppliers appear here.',
        action: { label: 'New purchase order', href: '/po/new' },
      },
    });
    expect(screen.getByRole('link', { name: 'New purchase order' })).toBeTruthy();
    await expectAccessible(first.container);
    first.unmount();

    render(PageEmpty, { props: { kind: 'filtered', title: 'No products match “silk”', onClear } });
    expect(screen.getByRole('status')).toBeTruthy();
    await userEvent.click(screen.getByRole('button', { name: /Clear filters/ }));
    expect(onClear).toHaveBeenCalledOnce();
  });

  it('PageEmpty restricted has no action', () => {
    const { container } = render(PageEmpty, {
      props: { kind: 'restricted', title: 'Stock counts are shown to managers and owners.' },
    });
    expect(container.querySelector('[data-kind=restricted]')).toBeTruthy();
    expect(container.querySelector('button, a')).toBeNull();
  });

  it('Cell: money in whole units, zero quiet but read as none, sub-line', async () => {
    const one = render(Cell, { props: { amount: '7402044.40', currency: 'INR', sub: '2 POs' } });
    expect(one.container.textContent).toContain('₹74,02,044');
    expect(one.container.textContent).toContain('2 POs');
    one.unmount();
    const zero = render(Cell, { props: { amount: '0.00', currency: 'INR' } });
    expect(zero.container.textContent).toContain('—');
    expect(zero.container.querySelector('.sr-only')?.textContent).toBe('none');
    zero.unmount();
    const shown = render(Cell, { props: { count: 0, showZero: true } });
    expect(shown.container.textContent?.trim()).toBe('0');
    shown.unmount();
    const pcs = render(Cell, { props: { count: 38, unit: 'pcs' } });
    expect(pcs.container.textContent).toContain('38 pcs');
    expect(pcs.container.firstElementChild?.className).toContain('text-right');
  });

  it('BucketBar says every amount in text and leaves empty buckets out', async () => {
    const { container, getByRole } = render(BucketBar, {
      props: {
        label: 'What is owed, by days past due',
        total: 100,
        buckets: [
          { id: 'a', label: 'Not due yet', value: 60, display: '₹60', tone: 1, hatched: true },
          { id: 'b', label: '1–30 days late', value: 40, display: '₹40', tone: 'warning' },
          { id: 'c', label: 'Over 90 days', value: 0, display: '₹0', tone: 4 },
        ],
      },
    });
    expect(getByRole('figure', { name: 'What is owed, by days past due' })).toBeTruthy();
    const values = [...container.querySelectorAll('dd')].map((d) => d.textContent?.trim());
    expect(values).toHaveLength(2);
    expect(values[0]).toContain('₹60');
    expect(container.textContent).not.toContain('Over 90 days');
    await expectAccessible(container);
  });

  it('BucketBar with one bucket left draws the bar alone, no legend', () => {
    const { container } = render(BucketBar, {
      props: {
        label: 'Owed',
        total: 100,
        buckets: [
          { id: 'a', label: 'Not due yet', value: 100, display: '₹100', tone: 1, hatched: true },
          { id: 'b', label: '1–30 days late', value: 0, display: '₹0', tone: 'warning' },
        ],
      },
    });
    expect(container.querySelector('dl')).toBeNull();
    expect(container.querySelector('[data-breakdown]')).toBeNull();
  });

  it('FactList renders pairs, exact on focus, skeleton while loading', async () => {
    const { container, rerender } = render(FactList, {
      props: {
        label: 'Product facts',
        facts: [
          { id: 'p', label: 'Price', value: '₹2,499' },
          { id: 'v', label: 'Sold in 30 days', value: '₹1.2L', exact: '₹1,20,450.00' },
          { id: 's', label: 'In stock', value: '52 pcs', sub: '3 sold out', tone: 'warning' },
        ],
      },
    });
    expect(container.querySelectorAll('dt')).toHaveLength(3);
    expect(container.textContent).toContain('3 sold out');
    expect(container.querySelector('.sr-only')?.textContent).toBe('₹1,20,450.00');
    await expectAccessible(container);
    await rerender({ loading: true });
    expect(container.querySelectorAll('dt')).toHaveLength(0);
    expect(container.querySelector('dl')?.getAttribute('aria-busy')).toBe('true');
  });

  it('ActionList: rows are links with their verb; loading and calm empty', async () => {
    const items = [
      {
        id: 'stock',
        icon: 'inventory' as const,
        title: '48 products are out of stock',
        detail: 'No reorder levels are set.',
        tone: 'attention' as const,
        href: '#stock',
        action: 'Set levels',
      },
    ];
    const list = render(ActionList, { props: { label: 'Needs you', items } });
    expect(screen.getByRole('list', { name: 'Needs you' })).toBeTruthy();
    expect(screen.getByRole('link', { name: /48 products.*Set levels/ })).toBeTruthy();
    await expectAccessible(list.container);
    list.unmount();
    const empty = render(ActionList, {
      props: { label: 'Needs you', items: [], empty: 'Nothing needs you' },
    });
    expect(empty.container.textContent).toContain('Nothing needs you');
    empty.unmount();
    const loading = render(ActionList, { props: { label: 'Needs you', items, loading: true } });
    expect(loading.container.querySelector('[aria-busy=true]')).toBeTruthy();
    expect(loading.container.textContent).not.toContain('48 products');
  });

  it('FilterBar turns into the bulk bar while rows are selected', async () => {
    const onClear = vi.fn();
    const { container } = render(FilterBar, {
      props: { count: '350 products', selected: 3, onClearSelection: onClear },
    });
    expect(container.querySelector('[data-selection]')).toBeTruthy();
    expect(screen.getByRole('region', { name: /selected/i })).toBeTruthy();
    expect(container.textContent).not.toContain('350 products');
    await userEvent.click(screen.getByRole('button', { name: 'Clear' }));
    expect(onClear).toHaveBeenCalledOnce();
  });

  it('SettingsGroup puts its aside status beside the title (UI-4f)', async () => {
    const { container } = render(SettingsGroupHarness);
    const heading = screen.getByRole('heading', { name: 'PIN' });
    expect(heading.parentElement?.contains(screen.getByTestId('aside'))).toBe(true);
    expect(screen.getByRole('region', { name: 'PIN' })).toBeTruthy();
    await expectAccessible(container);
  });

  it('FormFooter states the change count in words', () => {
    render(FormFooter, { props: { changes: 2 } });
    expect(screen.getByText(/2 unsaved changes/)).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Save' })).not.toBeDisabled();
  });

  it('TableSkeleton mirrors the real header, busy when labelled, hidden otherwise', async () => {
    const labelled = render(TableSkeleton, {
      props: { label: 'Loading businesses', headers: ['Business', 'Plan', 'Created'], rows: 3 },
    });
    expect(labelled.container.textContent).toContain('Plan');
    expect(labelled.container.querySelectorAll('tbody tr')).toHaveLength(3);
    expect(labelled.container.querySelector('[aria-busy=true]')).toBeTruthy();
    await expectAccessible(labelled.container);
    labelled.unmount();
    const hidden = render(TableSkeleton, {
      props: { columns: [{}, { numeric: true }, { numeric: true }], rows: 2 },
    });
    expect(hidden.container.querySelector('[aria-hidden=true]')).toBeTruthy();
    expect(hidden.container.querySelectorAll('th.text-right')).toHaveLength(2);
  });
});
