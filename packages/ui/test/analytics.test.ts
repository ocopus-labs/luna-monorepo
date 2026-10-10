import { render, screen, within } from '@testing-library/svelte';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import AnalyticsHarness from './fixtures/AnalyticsHarness.svelte';
import { expectAccessible } from './axe';

describe('analytics kit (analytics-brief §5.2)', () => {
  it('renders accessibly: strip with delta and spark, charts, live list', async () => {
    render(AnalyticsHarness);
    await expectAccessible();
  });

  it('DeltaText says the direction in words, a zero base is "New"', () => {
    render(AnalyticsHarness);
    const strip = screen.getByRole('region', { name: 'Sales, Today' });
    expect(within(strip).getByText('Up by')).toHaveClass('sr-only');
    expect(within(strip).getByText('vs last Sat by 14:05')).toBeInTheDocument();
    expect(document.querySelector('[data-delta="new"]')).toHaveTextContent('New');
    expect(document.querySelector('[data-delta="down"]')).toHaveTextContent('Down by 4.5%');
  });

  it('the sparkline is decorative: hidden from assistive tech', () => {
    render(AnalyticsHarness);
    const spark = document.querySelector('[data-sparkline]');
    expect(spark).toHaveAttribute('aria-hidden', 'true');
  });

  it('a loading strip draws no delta or spark', () => {
    render(AnalyticsHarness, { props: { loading: true } });
    const strip = screen.getByRole('region', { name: 'Sales, Today' });
    expect(within(strip).queryByText('vs last Sat by 14:05')).toBeNull();
    expect(strip.querySelector('[data-sparkline]')).toBeNull();
  });

  it('ComparisonBars carries both series in a table, the current hour "so far"', () => {
    render(AnalyticsHarness);
    const table = screen.getByRole('table', { name: 'Orders by hour, today vs last Sat' });
    expect(within(table).getByRole('columnheader', { name: 'Last Sat' })).toBeInTheDocument();
    expect(within(table).getByRole('rowheader', { name: '13:00' })).toBeInTheDocument();
    expect(within(table).getByText('4 orders, so far')).toBeInTheDocument();
    expect(within(table).getByText('11 orders')).toBeInTheDocument();
  });

  it('TrendChart states every value, negatives included, and the open tail', () => {
    render(AnalyticsHarness);
    const table = screen.getByRole('table', { name: 'Net sales by day' });
    expect(within(table).getByText('−₹300.00')).toBeInTheDocument();
    expect(within(table).getByText('₹400.00, so far')).toBeInTheDocument();
    expect(
      within(table).getByRole('columnheader', { name: 'Previous 7 days' }),
    ).toBeInTheDocument();
  });

  it('LiveList: links, status in words, a failed line offers Retry', async () => {
    const onRetry = vi.fn();
    render(AnalyticsHarness, { props: { onRetry } });
    const list = screen.getByRole('list', { name: 'Now' });
    const kitchen = within(list).getByRole('link', { name: /In the kitchen/ });
    expect(kitchen).toHaveAttribute('href', '/kitchen-display');
    expect(within(kitchen).getByText('Late')).toBeInTheDocument();
    expect(within(list).getByText('—')).toBeInTheDocument();
    await userEvent.click(within(list).getByRole('button', { name: /Retry/ }));
    expect(onRetry).toHaveBeenCalledOnce();
  });

  it('LiveList loading mirrors its rows with skeletons', () => {
    render(AnalyticsHarness);
    const loading = screen.getByRole('list', { name: 'Loading now' });
    expect(loading.querySelectorAll('[data-skeleton-row]')).toHaveLength(3);
  });

  it('Heatmap: arrow keys move one tab stop through the cells and read "Fri 20:00 · 34 orders"', async () => {
    const user = userEvent.setup();
    render(AnalyticsHarness);
    const grid = screen.getByRole('grid', { name: 'Orders by weekday and hour' });
    const cells = within(grid).getAllByRole('gridcell');
    expect(cells).toHaveLength(9);
    // One tab stop: only the active cell is focusable.
    expect(cells.filter((c) => c.getAttribute('tabindex') === '0')).toHaveLength(1);
    cells[0]!.focus();
    expect(cells[0]).toHaveAccessibleName('Mon 19:00 · No orders');
    await user.keyboard('{ArrowDown}{ArrowDown}{ArrowRight}');
    expect(document.activeElement).toHaveAccessibleName('Fri 20:00 · 34 orders');
    expect(document.activeElement).toHaveAttribute('tabindex', '0');
    expect(cells[0]).toHaveAttribute('tabindex', '-1');
    expect(document.querySelector('[data-heatmap-tooltip]')).toHaveTextContent(
      'Fri 20:00 · 34 orders',
    );
    await user.keyboard('{End}');
    expect(document.activeElement).toHaveAccessibleName('Fri 21:00 · 12 orders');
    await user.keyboard('{Control>}{Home}{/Control}');
    expect(document.activeElement).toHaveAccessibleName('Mon 19:00 · No orders');
  });

  it('Heatmap: the empty cell is explicit, the busiest is the full tone, the table carries every value', () => {
    render(AnalyticsHarness);
    const grid = screen.getByRole('grid', { name: 'Orders by weekday and hour' });
    const steps = within(grid)
      .getAllByRole('gridcell')
      .map((c) => c.getAttribute('data-step'));
    expect(steps[0]).toBe('0');
    expect(steps[7]).toBe('8');
    const table = screen.getByRole('table', { name: 'Orders by weekday and hour' });
    expect(within(table).getByRole('rowheader', { name: 'Friday' })).toBeInTheDocument();
    expect(within(table).getByText('34 orders')).toBeInTheDocument();
    expect(within(table).getAllByText('No orders')).toHaveLength(1);
  });

  it('TrendChart and ComparisonBars read values from the keyboard', async () => {
    const user = userEvent.setup();
    render(AnalyticsHarness);
    const trend = screen.getByRole('group', { name: /^Net sales by day\./ });
    trend.focus();
    await user.keyboard('{Home}');
    expect(document.querySelector('[data-trend-chart] [data-chart-readout]')).toHaveTextContent(
      '7 Oct · Net sales ₹1,000.00 · Previous 7 days ₹900.00',
    );
    await user.keyboard('{End}');
    expect(document.querySelector('[data-trend-chart] [data-chart-readout]')).toHaveTextContent(
      '9 Oct · Net sales ₹400.00, so far',
    );
    const bars = screen.getByRole('group', { name: /^Orders by hour, today vs last Sat\./ });
    bars.focus();
    await user.keyboard('{ArrowRight}{ArrowRight}');
    expect(
      document.querySelector('[data-comparison-bars] [data-chart-readout]'),
    ).toHaveTextContent('13:00 · Today 4 orders, so far · Last Sat 11 orders');
  });
});
