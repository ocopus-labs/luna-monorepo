import { render, screen, within } from '@testing-library/svelte';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import BulletChart from '../src/charts/BulletChart.svelte';
import DonutChart from '../src/charts/DonutChart.svelte';
import FunnelChart from '../src/charts/FunnelChart.svelte';
import GaugeChart from '../src/charts/GaugeChart.svelte';
import MiniDonut from '../src/charts/MiniDonut.svelte';
import ProgressRing from '../src/charts/ProgressRing.svelte';
import RadarChart from '../src/charts/RadarChart.svelte';
import RadialBar from '../src/charts/RadialBar.svelte';
import RoseChart from '../src/charts/RoseChart.svelte';
import SunburstChart from '../src/charts/SunburstChart.svelte';
import TreemapChart from '../src/charts/TreemapChart.svelte';
import WaffleChart from '../src/charts/WaffleChart.svelte';
import type { PartDatum } from '../src/charts/options/parts';
import { expectAccessible } from './axe';

/**
 * VIZ-3 components in jsdom (no canvas: the chart box renders, the engine
 * doesn't): the text equivalent, the legend, the states, the keyboard
 * read-out, the Kpi-slot parts and axe.
 */

const PAY: PartDatum[] = [
  { id: 'upi', label: 'UPI', value: 600, display: '₹600' },
  { id: 'card', label: 'Card', value: 300, display: '₹300' },
  { id: 'cash', label: 'Cash', value: 100, display: '₹100' },
  { id: 'refund', label: 'Refunds', value: -50, display: '−₹50' },
];
const INR = { kind: 'money', currency: 'INR' } as const;
const readout = () => document.querySelector('[data-chart-readout]');

describe('part-of-whole charts (VIZ-3)', () => {
  it('DonutChart: total in the centre, every slice in the legend and the table, accessible', async () => {
    render(DonutChart, {
      props: { label: 'Payment mix', data: PAY, scale: INR, centerLabel: 'Collected' },
    });
    expect(document.querySelector('[data-donut-centre]')).toHaveTextContent(/Collected\s*₹1,000/);
    const legend = document.querySelector('[data-part-legend]');
    expect(legend?.closest('[aria-hidden="true"]')).not.toBeNull();
    expect(legend).toHaveTextContent(/UPI\s*₹600\s*60%/);
    const table = screen.getByRole('table', { name: 'Payment mix' });
    expect(
      within(table)
        .getAllByRole('rowheader')
        .map((r) => r.textContent),
    ).toEqual(['UPI', 'Card', 'Cash', 'Total']);
    // What was left out is said, visibly.
    expect(document.querySelector('[data-chart-note]')).toHaveTextContent('Refunds');
    await expectAccessible();
  });

  it('reads each slice from the keyboard', async () => {
    const user = userEvent.setup();
    render(DonutChart, { props: { label: 'Payment mix', data: PAY, scale: INR } });
    screen.getByRole('group', { name: /^Payment mix\./ }).focus();
    await user.keyboard('{Home}');
    expect(readout()).toHaveTextContent('UPI · ₹600 · 60%');
    await user.keyboard('{End}');
    expect(readout()).toHaveTextContent('Cash · ₹100 · 10%');
  });

  it('folds many slices into Other and says so in the table', () => {
    const data = Array.from({ length: 10 }, (_, i) => ({
      id: `c${i}`,
      label: `Cat ${i}`,
      value: 100 - i,
      display: `${100 - i}`,
    }));
    render(DonutChart, { props: { label: 'Categories', data } });
    expect(document.querySelector('[data-part-legend]')).toHaveTextContent(/Other\s*· 5 items/);
    const table = screen.getByRole('table', { name: 'Categories' });
    expect(within(table).getByRole('rowheader', { name: 'Cat 9, in Other' })).toBeInTheDocument();
  });

  it('a zero total is the empty state, loading is busy, an error offers Retry', () => {
    const { unmount } = render(DonutChart, {
      props: {
        label: 'Mix',
        data: [{ id: 'a', label: 'A', value: 0, display: '₹0' }],
        emptyText: 'No payments yet.',
      },
    });
    expect(screen.getByRole('status')).toHaveTextContent('No payments yet.');
    unmount();
    render(TreemapChart, {
      props: { label: 'Stock', items: [], error: { message: 'Did not load.', onRetry: () => {} } },
    });
    expect(screen.getByRole('button', { name: /retry/i })).toBeInTheDocument();
  });

  it('WaffleChart says what a square is', () => {
    render(WaffleChart, { props: { label: 'Takings', data: PAY.slice(0, 3), scale: INR } });
    expect(document.querySelector('[data-chart-frame]')).toHaveTextContent(
      'Each square is 1% of ₹1,000',
    );
  });

  it('MiniDonut (Kpi slot) is one figure for assistive tech', async () => {
    render(MiniDonut, { props: { label: 'Payment mix', data: PAY, scale: INR } });
    expect(
      screen.getByRole('img', { name: 'Payment mix: UPI 60%, Card 30%, Cash 10%' }),
    ).toBeInTheDocument();
    await expectAccessible();
  });

  it('FunnelChart names every step with its conversion; the table adds the share of the first', () => {
    render(FunnelChart, {
      props: {
        label: 'Online funnel',
        steps: [
          { id: 'v', label: 'Viewed', value: 1000, display: '1,000' },
          { id: 'p', label: 'Paid', value: 250, display: '250' },
        ],
      },
    });
    expect(document.querySelector('[data-chart-frame]')).toHaveTextContent(
      '25% of the step before',
    );
    const table = screen.getByRole('table', { name: 'Online funnel' });
    expect(
      within(table)
        .getAllByRole('cell')
        .map((c) => c.textContent),
    ).toEqual(['1,000', '—', '100%', '250', '25%', '25%']);
  });

  it('TreemapChart and SunburstChart list every item with its group', () => {
    const items = [
      {
        id: 'd',
        label: 'Dairy',
        children: [{ id: 'p', label: 'Paneer', value: 3, display: '₹3' }],
      },
      {
        id: 'm',
        label: 'Meat',
        children: [{ id: 'c', label: 'Chicken', value: 1, display: '₹1' }],
      },
    ];
    const { unmount } = render(TreemapChart, { props: { label: 'Stock value', items } });
    let table = screen.getByRole('table', { name: 'Stock value' });
    expect(
      within(table).getByRole('rowheader', { name: 'Paneer' }).closest('tr'),
    ).toHaveTextContent('DairyPaneer₹375%');
    unmount();
    render(SunburstChart, { props: { label: 'Sales mix', items } });
    table = screen.getByRole('table', { name: 'Sales mix' });
    expect(within(table).getAllByRole('row')).toHaveLength(3);
    expect(document.querySelector('[data-part-legend]')).toHaveTextContent('Dairy');
  });

  it('RoseChart names the highlight in the legend and the read-out', async () => {
    const user = userEvent.setup();
    const data = ['Mon', 'Tue'].map((d, i) => ({
      id: d,
      label: d,
      value: i + 1,
      display: `${i + 1}`,
    }));
    render(RoseChart, {
      props: { label: 'Covers', data, highlight: ['Tue'], highlightLabel: 'Busiest day' },
    });
    screen.getByRole('group', { name: /^Covers\./ }).focus();
    await user.keyboard('{End}');
    expect(readout()).toHaveTextContent('Tue · 2 · Busiest day');
  });
});

describe('radial and KPI charts (VIZ-3)', () => {
  it('GaugeChart says the figure, the share of the target and the band in words', async () => {
    render(GaugeChart, {
      props: {
        label: 'Sales to target',
        value: 40,
        max: 60,
        target: 50,
        display: '₹40',
        targetDisplay: '₹50',
        bands: [
          { to: 30, tone: 'destructive', label: 'Behind' },
          { to: 60, tone: 'primary', label: 'On track' },
        ],
      },
    });
    const centre = document.querySelector('[data-gauge-centre]');
    expect(centre).toHaveTextContent(/₹40\s*80% of target\s*Target ₹50\s*On track/);
    expect(document.querySelector('figcaption')).toHaveTextContent(
      'Sales to target · ₹40 · 80% of target · Target ₹50 · On track',
    );
    await expectAccessible();
  });

  it('ProgressRing is one figure; past 100 % it says the true share', async () => {
    render(ProgressRing, {
      props: {
        label: 'Sales to target',
        value: 58,
        max: 50,
        display: '₹58',
        maxDisplay: '₹50',
        size: 'kpi',
      },
    });
    expect(
      screen.getByRole('img', { name: 'Sales to target: ₹58 of ₹50, 116%' }),
    ).toBeInTheDocument();
    await expectAccessible();
  });

  it('RadialBar and BulletChart say reached or below in the table (colour is never the only signal)', () => {
    const items = [
      {
        id: 'a',
        label: 'Andheri',
        value: 110,
        target: 100,
        display: '₹110',
        targetDisplay: '₹100',
      },
      { id: 'b', label: 'Bandra', value: 50, target: 100, display: '₹50', targetDisplay: '₹100' },
    ];
    const { unmount } = render(RadialBar, { props: { label: 'Outlets', items } });
    let table = screen.getByRole('table', { name: 'Outlets' });
    expect(
      within(table).getByRole('rowheader', { name: 'Andheri' }).closest('tr'),
    ).toHaveTextContent('Reached target');
    unmount();
    render(BulletChart, {
      props: { label: 'Outlets to target', rows: items, bandLabels: ['Behind'] },
    });
    table = screen.getByRole('table', { name: 'Outlets to target' });
    expect(
      within(table).getByRole('rowheader', { name: 'Bandra' }).closest('tr'),
    ).toHaveTextContent('50%Below target');
    const legend = document.querySelector('figure > ul');
    expect(legend).toHaveTextContent(/Below target\s*Reached target\s*Target\s*Behind/);
  });

  it('RadarChart: a row per axis, a column per profile, and the scale said', () => {
    render(RadarChart, {
      props: {
        label: 'Scorecard',
        axes: [
          { key: 'a', label: 'Speed' },
          { key: 'b', label: 'Rating' },
          { key: 'c', label: 'Waste' },
        ],
        series: [
          {
            key: 'x',
            label: 'Andheri',
            tone: 1,
            values: { a: 1, b: 2, c: 3 },
            display: { a: '1', b: '2', c: '3' },
          },
        ],
      },
    });
    const table = screen.getByRole('table', { name: 'Scorecard' });
    expect(
      within(table)
        .getAllByRole('rowheader')
        .map((r) => r.textContent),
    ).toEqual(['Speed', 'Rating', 'Waste']);
    expect(document.querySelector('[data-chart-note]')).toHaveTextContent('Each axis runs from 0');
  });
});
