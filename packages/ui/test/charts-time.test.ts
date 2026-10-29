import { render, screen, within } from '@testing-library/svelte';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import BoxPlot from '../src/charts/BoxPlot.svelte';
import CalendarHeatmap from '../src/charts/CalendarHeatmap.svelte';
import Candlestick from '../src/charts/Candlestick.svelte';
import GanttChart from '../src/charts/GanttChart.svelte';
import MatrixHeatmap from '../src/charts/MatrixHeatmap.svelte';
import ParallelChart from '../src/charts/ParallelChart.svelte';
import PictorialBar from '../src/charts/PictorialBar.svelte';
import ScatterMatrix from '../src/charts/ScatterMatrix.svelte';
import SparkArea from '../src/charts/SparkArea.svelte';
import SparkBar from '../src/charts/SparkBar.svelte';
import TimelineChart from '../src/charts/TimelineChart.svelte';
import WinLoss from '../src/charts/WinLoss.svelte';
import { zonedInstant } from '../src/charts/options/time';
import { expectAccessible } from './axe';

/**
 * VIZ-5 components in jsdom (no canvas: the chart box renders, the engine
 * doesn't): the text equivalent, the legend and colour scale, the note
 * naming what was left out, the keyboard read-out (↑/↓ a row in a grid),
 * the outlet's timezone, the states and axe.
 */

const readout = () => document.querySelector('[data-chart-readout]');
const note = () => document.querySelector('[data-chart-note]');
const IST = 'Asia/Kolkata';
const at = (h: number, m = 0) => zonedInstant(Date.UTC(2026, 9, 29, h, m), IST);

describe('time, multivariate and stats charts (VIZ-5)', () => {
  it('MatrixHeatmap: every cell in the table with its state; the scale names the states; ↑/↓ step a row', async () => {
    const user = userEvent.setup();
    render(MatrixHeatmap, {
      props: {
        label: 'Sell-through',
        rows: [
          { id: 's', label: 'S' },
          { id: 'm', label: 'M' },
        ],
        columns: [
          { id: 'red', label: 'Maroon' },
          { id: 'iv', label: 'Ivory' },
        ],
        cells: [
          [
            { value: 40, display: '40% sold' },
            { value: null, display: '', state: 'off' },
          ],
          [
            { value: 100, display: '10 of 10', state: 'out' },
            { value: Number.NaN, display: '' },
          ],
        ],
        offLabel: 'Not sold in this size',
        rowLabel: 'Size',
      },
    });
    const table = screen.getByRole('table', { name: 'Sell-through' });
    expect(
      within(table)
        .getAllByRole('columnheader')
        .map((c) => c.textContent),
    ).toEqual(['Size', 'Maroon', 'Ivory']);
    expect(table).toHaveTextContent('Not sold in this size');
    expect(table).toHaveTextContent('Sold out · 10 of 10');
    const scale = document.querySelector('[data-scale-legend]');
    expect(scale).toHaveTextContent('Sold out');
    expect(scale).toHaveTextContent('Not sold in this size');
    expect(scale).toHaveTextContent('No data');
    expect(note()).toHaveTextContent('M · Ivory');
    screen.getByRole('group', { name: /^Sell-through\./ }).focus();
    await user.keyboard('{Home}');
    expect(readout()).toHaveTextContent('S · Maroon · 40% sold');
    await user.keyboard('{ArrowDown}');
    expect(readout()).toHaveTextContent('M · Maroon · Sold out');
    await expectAccessible();
  });

  it("CalendarHeatmap: every day in the table; after the outlet's today is 'Not yet'", async () => {
    const user = userEvent.setup();
    render(CalendarHeatmap, {
      props: {
        label: 'Sales by day',
        days: [
          { date: '2026-10-27', value: 300, display: '₹300' },
          { date: '2026-10-28', value: 500, display: '₹500', closed: false },
          { date: '2026-10-29', value: 100, display: '₹100' },
        ],
        timeZone: 'America/New_York',
        from: '2026-10-27',
        to: '2026-10-30',
        // 08:30 IST on the 29th is still the 28th in New York.
        now: Date.UTC(2026, 9, 29, 3, 0),
        valueLabel: 'Net sales',
      },
    });
    const table = screen.getByRole('table', { name: 'Sales by day' });
    const rows = within(table).getAllByRole('row').slice(1);
    expect(rows.map((r) => r.textContent)).toEqual([
      'Tue, 27 Oct₹300',
      'Wed, 28 Oct₹500',
      'Thu, 29 OctNot yet',
      'Fri, 30 OctNot yet',
    ]);
    screen.getByRole('group', { name: /^Sales by day\./ }).focus();
    await user.keyboard('{End}');
    expect(readout()).toHaveTextContent('Fri, 30 Oct · Not yet');
    await expectAccessible();
  });

  it('GanttChart: every bar with lane, outlet times and length; hatch in the legend; bad rows named', async () => {
    render(GanttChart, {
      props: {
        label: 'Chairs',
        lanes: [{ id: 'c1', label: 'Chair 1' }],
        tasks: [
          { id: 'a', lane: 'c1', label: 'Haircut', start: at(10), end: at(10, 45) },
          { id: 'b', lane: 'c1', label: 'Colour', start: at(11), end: at(13, 30), pending: true },
          { id: 'c', lane: 'c9', label: 'Ghost', start: at(11), end: at(12) },
        ],
        timeZone: IST,
        pendingLabel: 'Not confirmed',
        laneLabel: 'Chair',
      },
    });
    const table = screen.getByRole('table', { name: 'Chairs' });
    expect(table).toHaveTextContent('10:00–10:45');
    expect(table).toHaveTextContent('Colour (Not confirmed)');
    expect(table).toHaveTextContent('2 h 30 min');
    expect(screen.getByText('Not confirmed')).toBeInTheDocument();
    expect(screen.getByText('Confirmed')).toBeInTheDocument();
    expect(note()).toHaveTextContent('Ghost');
    await expectAccessible();
  });

  it('TimelineChart: real buttons step the periods; the read-out reads the period shown', async () => {
    const user = userEvent.setup();
    render(TimelineChart, {
      props: {
        label: 'Top dishes',
        frames: [
          {
            id: 'a',
            label: 'Apr',
            items: [{ id: 'x', label: 'Dal', value: 5, display: '5 sold' }],
          },
          {
            id: 'b',
            label: 'May',
            items: [{ id: 'x', label: 'Dal', value: 9, display: '9 sold' }],
          },
        ],
      },
    });
    expect(screen.getByRole('button', { name: /Next/ })).toBeDisabled();
    await user.click(screen.getByRole('button', { name: /Previous/ }));
    expect(document.querySelector('[data-timeline-controls]')).toHaveTextContent('Apr');
    screen.getByRole('group', { name: /^Top dishes\./ }).focus();
    await user.keyboard('{Home}');
    expect(readout()).toHaveTextContent('Apr · 1. Dal · 5 sold');
    expect(screen.getByRole('table', { name: 'Top dishes' })).toHaveTextContent('9 sold');
    await expectAccessible();
  });

  it('BoxPlot: five figures, count and outliers per group; a group without bills named', async () => {
    render(BoxPlot, {
      props: {
        label: 'Bill size',
        groups: [
          { id: 'a', label: 'Andheri', samples: [10, 12, 13, 14, 15, 16, 18, 400] },
          { id: 'b', label: 'Bandra', samples: [] },
        ],
        scale: { kind: 'count' },
        countLabel: 'Bills',
      },
    });
    const table = screen.getByRole('table', { name: 'Bill size' });
    expect(table).toHaveTextContent('Median');
    expect(table).toHaveTextContent('1 (400)');
    expect(note()).toHaveTextContent('Bandra');
    expect(screen.getByText('Middle half')).toBeInTheDocument();
    await expectAccessible();
  });

  it('Candlestick: direction in words; a week that does not hold together is a gap', async () => {
    render(Candlestick, {
      props: {
        label: 'Tomato price',
        data: [
          {
            id: 'a',
            label: 'W1',
            open: 30,
            close: 34,
            low: 29,
            high: 35,
            display: { open: '₹30', close: '₹34', low: '₹29', high: '₹35' },
          },
          {
            id: 'b',
            label: 'W2',
            open: 34,
            close: 31,
            low: 36,
            high: 35,
            display: { open: '₹34', close: '₹31', low: '₹36', high: '₹35' },
          },
        ],
        riseLabel: 'Price rose',
        fallLabel: 'Price fell',
      },
    });
    const table = screen.getByRole('table', { name: 'Tomato price' });
    expect(table).toHaveTextContent('Price rose');
    expect(note()).toHaveTextContent('W2');
    expect(screen.getByText('Price fell')).toBeInTheDocument();
    await expectAccessible();
  });

  it('PictorialBar, ParallelChart, ScatterMatrix: tables, legends and notes', async () => {
    const axes = [
      { key: 'a', label: 'Sales' },
      { key: 'b', label: 'Rating' },
      { key: 'c', label: 'Covers' },
    ];
    const items = [
      {
        id: 'x',
        label: 'Andheri',
        group: 'm',
        values: { a: 1, b: 4, c: 90 },
        display: { a: '₹1L', b: '4.0', c: '90' },
      },
      {
        id: 'y',
        label: 'New outlet',
        group: 'm',
        values: { a: 2, b: null, c: 20 },
        display: { a: '₹2L', b: '', c: '20' },
      },
    ];
    const groups = [{ key: 'm', label: 'Mall', tone: 3 as const }];
    const { unmount } = render(PictorialBar, {
      props: {
        label: 'Floor staff',
        data: [
          { id: 'l', label: 'Lunch', value: 4, target: 5, display: '4 of 5' },
          { id: 'b', label: 'Bar', value: Number.NaN, display: '' },
        ],
        targetLabel: 'Still needed',
        unitText: 'Each figure is one person.',
      },
    });
    expect(screen.getByText('Still needed')).toBeInTheDocument();
    expect(note()).toHaveTextContent('Bar');
    expect(note()).toHaveTextContent('Each figure is one person.');
    await expectAccessible();
    unmount();
    const p = render(ParallelChart, { props: { label: 'Outlets', axes, items, groups } });
    expect(note()).toHaveTextContent('New outlet');
    expect(screen.getByRole('table', { name: 'Outlets' })).toHaveTextContent('Andheri');
    await expectAccessible();
    p.unmount();
    render(ScatterMatrix, { props: { label: 'Pairs', axes, items, groups } });
    expect(screen.getByRole('table', { name: 'Pairs' })).toHaveTextContent('New outlet');
    await expectAccessible();
  });

  it('sparks: aria-hidden without a label, one sentence with one; win/loss counts', async () => {
    const { container } = render(SparkArea, { props: { values: [1, 2, 3] } });
    expect(container.querySelector('[data-spark-area]')).toHaveAttribute('aria-hidden', 'true');
    render(SparkBar, {
      props: { values: [1, 2, 3], pending: 1, label: 'Bills, today so far hatched' },
    });
    expect(screen.getByRole('img', { name: 'Bills, today so far hatched' })).toBeInTheDocument();
    render(WinLoss, { props: { values: [2, -1, 3, null], label: 'Days above target' } });
    expect(
      screen.getByRole('img', { name: 'Days above target: 2 up, 1 down of 3' }),
    ).toBeInTheDocument();
    await expectAccessible();
  });

  it('states: loading and empty keep the frame', () => {
    render(MatrixHeatmap, {
      props: { label: 'Grid', rows: [], columns: [], cells: [], loading: true },
    });
    expect(document.querySelector('[data-chart-frame]')).toHaveAttribute('data-state', 'loading');
    render(GanttChart, {
      props: {
        label: 'Shifts',
        lanes: [],
        tasks: [],
        timeZone: IST,
        emptyText: 'No shifts today.',
      },
    });
    expect(screen.getByRole('status')).toHaveTextContent('No shifts today.');
  });
});
