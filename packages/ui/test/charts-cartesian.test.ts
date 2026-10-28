import { render, screen, within } from '@testing-library/svelte';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import AreaChart from '../src/charts/AreaChart.svelte';
import BarChart from '../src/charts/BarChart.svelte';
import ComboChart from '../src/charts/ComboChart.svelte';
import LineChart from '../src/charts/LineChart.svelte';
import RangeChart from '../src/charts/RangeChart.svelte';
import ScatterChart from '../src/charts/ScatterChart.svelte';
import WaterfallChart from '../src/charts/WaterfallChart.svelte';
import type { ChartSeries, SeriesDatum } from '../src/charts/options/cartesian';
import { expectAccessible } from './axe';

/**
 * VIZ-2 components in jsdom (no canvas: the chart box renders, the engine
 * doesn't): the text equivalent, the states the page parts use, the keyboard
 * read-out and axe.
 */

const SERIES: ChartSeries[] = [
  { key: 'dine', label: 'Dine-in', tone: 1 },
  { key: 'online', label: 'Online', tone: 2, pending: true },
];
const DATA: SeriesDatum[] = [
  {
    id: '1',
    label: '1 Oct',
    longLabel: 'Wed, 1 Oct',
    values: { dine: 3, online: 1 },
    display: { dine: '₹3,000', online: '₹1,000' },
  },
  {
    id: '2',
    label: '2 Oct',
    values: { dine: 4, online: 2 },
    display: { dine: '₹4,000', online: '₹2,000' },
  },
  {
    id: '3',
    label: '3 Oct',
    values: { dine: 5, online: 2 },
    display: { dine: '₹5,000', online: '₹2,000' },
    forecast: true,
  },
];

describe('cartesian charts (VIZ-2)', () => {
  it('LineChart: a table per series, pending and forecast said in words, and accessible', async () => {
    render(LineChart, { props: { label: 'Sales by channel', data: DATA, series: SERIES } });
    const table = screen.getByRole('table', { name: 'Sales by channel' });
    expect(
      within(table).getByRole('columnheader', { name: 'Online, pending' }),
    ).toBeInTheDocument();
    expect(within(table).getByRole('rowheader', { name: 'Wed, 1 Oct' })).toBeInTheDocument();
    expect(within(table).getByRole('rowheader', { name: '3 Oct, forecast' })).toBeInTheDocument();
    expect(document.querySelector('[data-echart]')?.closest('[aria-hidden="true"]')).not.toBeNull();
    await expectAccessible();
  });

  it('the legend shows each series and a hatched Forecast entry, hidden from assistive tech', () => {
    render(AreaChart, { props: { label: 'Mix', data: DATA, series: SERIES } });
    const legend = document.querySelector('figure > ul');
    expect(legend).toHaveAttribute('aria-hidden', 'true');
    expect(legend).toHaveTextContent('Dine-in');
    expect(legend).toHaveTextContent('Forecast');
  });

  it('reads each category from the keyboard', async () => {
    const user = userEvent.setup();
    render(ComboChart, {
      props: { label: 'Sales and average', data: DATA, bars: [SERIES[0]!], lines: [SERIES[1]!] },
    });
    screen.getByRole('group', { name: /^Sales and average\./ }).focus();
    await user.keyboard('{Home}');
    expect(document.querySelector('[data-chart-readout]')).toHaveTextContent(
      'Wed, 1 Oct · Dine-in ₹3,000 · Online ₹1,000',
    );
    await user.keyboard('{End}');
    expect(document.querySelector('[data-chart-readout]')).toHaveTextContent('3 Oct, forecast');
  });

  it('loading: a busy skeleton the chart height, said once', () => {
    render(BarChart, { props: { label: 'Spend', data: DATA, series: SERIES, loading: true } });
    const frame = document.querySelector('[data-chart-frame]');
    expect(frame).toHaveAttribute('aria-busy', 'true');
    expect(screen.getByText('Loading Spend')).toHaveClass('sr-only');
    expect(screen.queryByRole('table')).toBeNull();
  });

  it('error: the page parts ErrorState with Retry, instead of the chart', async () => {
    const onRetry = vi.fn();
    const user = userEvent.setup();
    render(LineChart, {
      props: {
        label: 'Sales',
        data: DATA,
        series: SERIES,
        error: { message: 'The server did not answer.', onRetry },
      },
    });
    expect(screen.getByRole('alert')).toHaveTextContent('The server did not answer.');
    await user.click(screen.getByRole('button', { name: /retry/i }));
    expect(onRetry).toHaveBeenCalled();
    expect(document.querySelector('[data-echart]')).toBeNull();
  });

  it('empty: one quiet sentence, the caller words or the default', () => {
    render(LineChart, { props: { label: 'Sales', data: [], series: SERIES } });
    expect(screen.getByRole('status')).toHaveTextContent('Nothing to show for this period yet.');
    render(ScatterChart, {
      props: {
        label: 'Dishes',
        points: [],
        groups: [],
        xLabel: 'Price',
        yLabel: 'Sold',
        emptyText: 'No dishes sold yet.',
      },
    });
    expect(screen.getByText('No dishes sold yet.')).toBeInTheDocument();
  });

  it('ScatterChart: a row per item with group and bubble size', async () => {
    render(ScatterChart, {
      props: {
        label: 'Price against units sold',
        description: 'Each dot is a dish.',
        points: [
          {
            id: 'a',
            label: 'Paneer tikka',
            x: 320,
            y: 41,
            size: 5,
            display: { x: '₹320', y: '41', size: '₹13,120' },
          },
          { id: 'b', label: 'Dal', x: 260, y: 70, group: 'veg', display: { x: '₹260', y: '70' } },
        ],
        groups: [
          { key: 'grill', label: 'Grill', tone: 1 },
          { key: 'veg', label: 'Curries', tone: 2 },
        ],
        xLabel: 'Price',
        yLabel: 'Sold',
        sizeLabel: 'Revenue',
        itemLabel: 'Dish',
      },
    });
    const table = screen.getByRole('table', { name: 'Price against units sold' });
    const row = within(table).getByRole('row', { name: /Dal/ });
    expect(row).toHaveTextContent('Curries');
    expect(within(table).getByRole('columnheader', { name: 'Revenue' })).toBeInTheDocument();
    expect(
      screen.getByRole('group', { name: /^Price against units sold\./ }),
    ).toHaveAccessibleDescription('Each dot is a dish.');
    await expectAccessible();
  });

  it('WaterfallChart: each step says increase, decrease or total, and the running figure', async () => {
    render(WaterfallChart, {
      props: {
        label: 'From gross to net',
        steps: [
          { id: 'g', label: 'Gross', value: 1000, total: true, display: '₹1,000' },
          { id: 'd', label: 'Discounts', value: -150, display: '−₹150', runningDisplay: '₹850' },
          {
            id: 't',
            label: 'Tips',
            value: 80,
            pending: true,
            display: '₹80',
            runningDisplay: '₹930',
          },
        ],
      },
    });
    const table = screen.getByRole('table', { name: 'From gross to net' });
    expect(within(table).getByRole('row', { name: /Discounts/ })).toHaveTextContent(
      'Decrease: −₹150',
    );
    expect(within(table).getByRole('row', { name: /Discounts/ })).toHaveTextContent('₹850');
    expect(within(table).getByRole('rowheader', { name: 'Tips, pending' })).toBeInTheDocument();
    expect(within(table).getByRole('columnheader', { name: 'Running total' })).toBeInTheDocument();
    // The hatched (pending) step is explained in the legend.
    expect(document.querySelector('figure > ul')).toHaveTextContent('Pending');
    await expectAccessible();
  });

  it('RangeChart: low, middle and high per period; a gap says "No data"', async () => {
    render(RangeChart, {
      props: {
        label: 'Bill size by day',
        lowLabel: 'Smallest',
        highLabel: 'Largest',
        midLabel: 'Median',
        data: [
          {
            id: '1',
            label: 'Mon',
            low: 80,
            high: 2400,
            mid: 420,
            display: { low: '₹80', high: '₹2,400', mid: '₹420' },
          },
          { id: '2', label: 'Tue', low: null, high: null, display: { low: '', high: '' } },
        ],
      },
    });
    const table = screen.getByRole('table', { name: 'Bill size by day' });
    expect(within(table).getByRole('row', { name: /Mon/ })).toHaveTextContent('Mon₹80 ₹420 ₹2,400');
    expect(within(table).getByRole('row', { name: /Tue/ })).toHaveTextContent('No data');
    await expectAccessible();
  });

  it('RangeChart with every period empty shows the empty sentence', () => {
    render(RangeChart, {
      props: {
        label: 'Bill size',
        lowLabel: 'a',
        highLabel: 'b',
        data: [{ id: '1', label: 'Mon', low: null, high: null, display: { low: '', high: '' } }],
      },
    });
    expect(screen.getByRole('status')).toHaveTextContent('Nothing to show');
  });
});
