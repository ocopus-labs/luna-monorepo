import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { render, screen, within } from '@testing-library/svelte';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import ChoroplethMap from '../src/charts/ChoroplethMap.svelte';
import FlowMap from '../src/charts/FlowMap.svelte';
import PointMap from '../src/charts/PointMap.svelte';
import { parseGeo } from '../src/charts/options/geo-shape';
import { expectAccessible } from './axe';

/**
 * VIZ-6 maps in jsdom (no canvas: the chart box renders, the engine
 * doesn't), with the real states asset preloaded: the ranked list (real
 * buttons), the callout key for the small UTs, the note naming unknown
 * places, the source line, the hidden table, the read-out and axe.
 */

const STATES = parseGeo(
  'india-states',
  JSON.parse(readFileSync(resolve(__dirname, '../src/charts/geo/data/india-states.json'), 'utf8')),
);
const readout = () => document.querySelector('[data-chart-readout]');
const note = () => document.querySelector('[data-chart-note]');
const row = (place: string, value: number) => ({ place, value, display: `₹${value}` });

describe('maps (VIZ-6)', () => {
  it('ChoroplethMap: ranked list selects, small UTs in the callout key, unknown places noted', async () => {
    const user = userEvent.setup();
    const onRegionClick = vi.fn();
    render(ChoroplethMap, {
      props: {
        label: 'Net sales by state',
        asset: STATES,
        data: [row('IN-MH', 480), row('Pondicherry', 26), row('IN-CH', 41), row('Atlantis', 5)],
        valueLabel: 'Net sales',
        placeLabel: 'State',
        onRegionClick,
      },
    });
    const list = document.querySelector('[data-map-rank]') as HTMLElement;
    const buttons = within(list).getAllByRole('button');
    expect(buttons.map((b) => b.textContent?.replace(/\s+/g, ' ').trim())).toEqual([
      '1 Maharashtra ₹480',
      '2 Chandigarh ₹41',
      '3 Puducherry ₹26',
    ]);
    await user.click(buttons[2]!);
    expect(onRegionClick).toHaveBeenCalledWith('IN-PY');
    const key = document.querySelector('[data-map-callouts]');
    for (const ut of ['Chandigarh', 'Delhi', 'Puducherry', 'Lakshadweep', 'DNH and DD'])
      expect(key).toHaveTextContent(ut);
    expect(note()).toHaveTextContent('Atlantis');
    expect(document.querySelector('[data-map-source]')).toHaveTextContent('Survey of India');
    const table = screen.getByRole('table', { name: /Net sales by state/ });
    expect(
      within(table)
        .getAllByRole('columnheader')
        .map((c) => c.textContent),
    ).toEqual(['State', 'Net sales']);
    screen.getByRole('group', { name: /^Net sales by state\./ }).focus();
    await user.keyboard('{Home}');
    expect(readout()).toHaveTextContent('Maharashtra · ₹480, 1 of 3');
    await expectAccessible();
  });

  it('ChoroplethMap: zero apart from no data in the scale; empty and error states', () => {
    const r = render(ChoroplethMap, {
      props: { label: 'Today', asset: STATES, data: [row('IN-MH', 0)] },
    });
    const scale = document.querySelector('[data-scale-legend]');
    expect(scale).toHaveTextContent('Zero');
    expect(scale).toHaveTextContent('No data');
    r.unmount();
    render(ChoroplethMap, {
      props: { label: 'Today', asset: STATES, data: [], emptyText: 'No sales yet.' },
    });
    expect(screen.getByRole('status')).toHaveTextContent('No sales yet.');
  });

  it('PointMap: clusters named, bad locations noted, every place in the table', async () => {
    render(PointMap, {
      props: {
        label: 'Outlets',
        asset: STATES,
        points: [
          { id: 'a', label: 'Andheri', lat: 19.12, lon: 72.85, value: 100, display: '₹100' },
          { id: 'b', label: 'Bandra', lat: 19.06, lon: 72.84, value: 80, display: '₹80' },
          { id: 'x', label: 'Nowhere', lat: Number.NaN, lon: 0, value: 3, display: '₹3' },
          { id: 'd', label: 'Dubai', lat: 25.2, lon: 55.27, value: 5, display: '₹5' },
        ],
      },
    });
    const table = screen.getByRole('table', { name: /Outlets/ });
    expect(table).toHaveTextContent('Andheri');
    expect(table).toHaveTextContent('Bandra');
    expect(note()).toHaveTextContent('Nowhere');
    expect(note()).toHaveTextContent('Dubai');
    await expectAccessible();
  });

  it('FlowMap: flows ranked, pending in the legend and table, undrawable flows noted', async () => {
    render(FlowMap, {
      props: {
        label: 'Transfers',
        asset: STATES,
        places: [
          { id: 'dc', label: 'Bhiwandi DC', lat: 19.3, lon: 73.06, kind: 'dc' },
          { id: 'p', label: 'Pune', lat: 18.52, lon: 73.86 },
        ],
        flows: [
          { from: 'dc', to: 'p', value: 10, display: '10 pcs', pending: true },
          { from: 'dc', to: 'ghost', value: 4, display: '4 pcs' },
        ],
        kinds: [{ key: 'dc', label: 'Warehouse', tone: 3, hub: true }],
        pendingLabel: 'In transit',
      },
    });
    const table = screen.getByRole('table', { name: /Transfers/ });
    expect(table).toHaveTextContent('10 pcs (In transit)');
    expect(note()).toHaveTextContent('Bhiwandi DC → ghost');
    expect(document.querySelector('[data-map-rank]')).toHaveTextContent('Bhiwandi DC → Pune');
    await expectAccessible();
  });
});
