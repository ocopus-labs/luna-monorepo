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
});
