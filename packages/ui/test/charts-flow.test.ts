import { render, screen, within } from '@testing-library/svelte';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import ChordChart from '../src/charts/ChordChart.svelte';
import NetworkGraph from '../src/charts/NetworkGraph.svelte';
import SankeyChart from '../src/charts/SankeyChart.svelte';
import StreamChart from '../src/charts/StreamChart.svelte';
import TreeChart from '../src/charts/TreeChart.svelte';
import type { FlowLink, FlowNode } from '../src/charts/options/flow';
import type { ChartSeries, SeriesDatum } from '../src/charts/options/cartesian';
import { expectAccessible } from './axe';

/**
 * VIZ-4 components in jsdom (no canvas: the chart box renders, the engine
 * doesn't): the text equivalent, the legend, the note naming what was left
 * out, the keyboard read-out, the states and axe.
 */

const NODES: FlowNode[] = [
  { id: 'dine', label: 'Dine-in' },
  { id: 'take', label: 'Takeaway' },
  { id: 'upi', label: 'UPI' },
  { id: 'cash', label: 'Cash' },
];
const LINKS: FlowLink[] = [
  { source: 'dine', target: 'upi', value: 600, display: '₹600' },
  { source: 'dine', target: 'cash', value: 400, display: '₹400' },
  { source: 'take', target: 'upi', value: 100, display: '₹100', pending: true },
  { source: 'upi', target: 'dine', value: 50, display: '₹50' },
  { source: 'take', target: 'cash', value: Number.NaN },
];
const readout = () => document.querySelector('[data-chart-readout]');

describe('flow and hierarchy charts (VIZ-4)', () => {
  it('SankeyChart: every flow in the table with its share, the loop and bad rows named, accessible', async () => {
    render(SankeyChart, {
      props: { label: 'Channel to payment', nodes: NODES, links: LINKS, pendingLabel: 'To verify' },
    });
    const table = screen.getByRole('table', { name: 'Channel to payment' });
    expect(
      within(table)
        .getAllByRole('rowheader')
        .map((r) => r.textContent),
    ).toEqual(['Dine-in', 'Dine-in', 'Takeaway']);
    expect(table).toHaveTextContent('60% of Dine-in');
    expect(table).toHaveTextContent('₹100 (To verify)');
    const note = document.querySelector('[data-chart-note]');
    expect(note).toHaveTextContent('Takeaway → Cash');
    expect(note).toHaveTextContent(/loop back.*UPI → Dine-in/);
    // Hatched flows have their own legend entry.
    expect(screen.getByText('To verify')).toBeInTheDocument();
    await expectAccessible();
  });

  it('SankeyChart: reads each flow from the keyboard; no flows is the empty state', async () => {
    const user = userEvent.setup();
    const { unmount } = render(SankeyChart, {
      props: { label: 'Flows', nodes: NODES, links: LINKS },
    });
    screen.getByRole('group', { name: /^Flows\./ }).focus();
    await user.keyboard('{Home}');
    expect(readout()).toHaveTextContent('Dine-in → UPI · ₹600 · 60% of Dine-in');
    unmount();
    render(SankeyChart, {
      props: { label: 'Flows', nodes: NODES, links: [], emptyText: 'No sales yet.' },
    });
    expect(screen.getByRole('status')).toHaveTextContent('No sales yet.');
  });

  it('TreeChart: every node with the path above it, missing figures named, lime in the legend', async () => {
    render(TreeChart, {
      props: {
        label: 'Menu',
        root: {
          id: 'menu',
          label: 'Menu',
          children: [
            {
              id: 'mains',
              label: 'Mains',
              children: [
                { id: 'bc', label: 'Butter chicken', value: 600, display: '₹600' },
                { id: 'x', label: 'Refunds', value: -20, display: '−₹20' },
              ],
            },
          ],
        },
        highlight: ['bc'],
        highlightLabel: 'Best seller',
      },
    });
    const table = screen.getByRole('table', { name: 'Menu' });
    expect(
      within(table)
        .getAllByRole('rowheader')
        .map((r) => r.textContent),
    ).toEqual(['Menu', 'Mains', 'Butter chicken', 'Refunds']);
    expect(within(table).getAllByRole('row')[3]).toHaveTextContent('Menu › Mains');
    expect(document.querySelector('[data-chart-note]')).toHaveTextContent(
      'No figure shown (missing or below zero): Refunds',
    );
    expect(screen.getByText('Best seller')).toBeInTheDocument();
    await expectAccessible();
  });

  it('StreamChart: every band in the legend ("Other" says how many), the table has every series', async () => {
    const series: ChartSeries[] = Array.from({ length: 10 }, (_, i) => ({
      key: `s${i}`,
      label: `Cat ${i}`,
      tone: 1,
    }));
    const data: SeriesDatum[] = Array.from({ length: 4 }, (_, w) => ({
      id: `w${w}`,
      label: `W${w + 1}`,
      values: Object.fromEntries(series.map((s, i) => [s.key, (10 - i) * 10])),
      display: Object.fromEntries(series.map((s, i) => [s.key, `₹${(10 - i) * 10}`])),
    }));
    const user = userEvent.setup();
    render(StreamChart, { props: { label: 'Category mix', data, series } });
    expect(screen.getByText('Other · 3 items')).toBeInTheDocument();
    const table = screen.getByRole('table', { name: 'Category mix' });
    expect(within(table).getAllByRole('columnheader')).toHaveLength(11);
    screen.getByRole('group', { name: /^Category mix\./ }).focus();
    await user.keyboard('{Home}');
    expect(readout()).toHaveTextContent('W1 · Cat 0 ₹100');
    await expectAccessible();
  });

  it('ChordChart: every place in the legend with what it sent and received', async () => {
    render(ChordChart, {
      props: {
        label: 'Transfers',
        nodes: NODES.slice(0, 2),
        links: [
          { source: 'dine', target: 'take', value: 30, display: '₹30' },
          { source: 'take', target: 'dine', value: 10, display: '₹10' },
        ],
        scale: { kind: 'money', currency: 'INR' },
      },
    });
    const legend = document.querySelector('[data-chord-legend]');
    expect(legend?.closest('[aria-hidden="true"]')).not.toBeNull();
    expect(legend).toHaveTextContent(/Dine-in\s*Out\s*₹30\s*In\s*₹10/);
    expect(screen.getByRole('table', { name: 'Transfers' })).toHaveTextContent('100% of Dine-in');
    await expectAccessible();
  });

  it('NetworkGraph: each node with what it links to; groups in the legend; states', async () => {
    const { unmount } = render(NetworkGraph, {
      props: {
        label: 'Ordered together',
        nodes: [
          { id: 'cb', label: 'Biryani', value: 40, display: '40 orders', group: 'm' },
          { id: 'r', label: 'Raita', value: 20, display: '20 orders', group: 's' },
          { id: 'c', label: 'Coke', value: 10, display: '10 orders', group: 's' },
        ],
        links: [
          { source: 'cb', target: 'r', value: 12, display: '12 bills' },
          { source: 'c', target: 'cb', value: 5, display: '5 bills' },
        ],
        groups: [
          { id: 'm', label: 'Mains' },
          { id: 's', label: 'Sides' },
        ],
      },
    });
    const table = screen.getByRole('table', { name: 'Ordered together' });
    expect(within(table).getAllByRole('row')[1]).toHaveTextContent('Biryani');
    expect(within(table).getAllByRole('row')[1]).toHaveTextContent('Raita 12 bills, Coke 5 bills');
    expect(screen.getAllByText('Sides').length).toBeGreaterThan(1);
    await expectAccessible();
    unmount();
    render(NetworkGraph, {
      props: { label: 'Ordered together', nodes: [], links: [], loading: true },
    });
    expect(document.querySelector('[aria-busy="true"]')).not.toBeNull();
  });
});
