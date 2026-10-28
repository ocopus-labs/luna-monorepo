import { render, screen, waitFor, within } from '@testing-library/svelte';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import DataTableV2Fixture, { type Outlet } from './fixtures/DataTableV2Fixture.svelte';
import { expectAccessible } from './axe';

const outlet = (id: string, name: string, owed: string, overdue: string, pos: number): Outlet => ({
  id,
  name,
  city: 'Mumbai',
  currency: 'INR',
  owed,
  overdue,
  pos,
});

const rows: Outlet[] = [
  outlet('a', 'Andheri', '742044.00', '0.00', 2),
  outlet('b', 'Bandra', '1250000.00', '125000.00', 3),
  outlet('c', 'Colaba', '0.00', '0.00', 0),
  outlet('d', 'Dadar', '0.00', '0.00', 0),
  outlet('e', 'Powai', '0.00', '0.00', 0),
  outlet('f', 'Thane', '0.00', '0.00', 0),
];

describe('DataTable v2', () => {
  it('one value + sub-line per cell, whole rupees, numbers right-aligned, zeros quiet', async () => {
    const { container } = render(DataTableV2Fixture, { props: { rows } });
    const bandra = screen.getByRole('row', { name: 'Bandra' });
    expect(within(bandra).getByText('₹12,50,000')).toBeTruthy();
    expect(within(bandra).getByText('3 POs', { selector: 'span.text-xs' })).toBeTruthy();
    const andheri = screen.getByRole('row', { name: 'Andheri' });
    // past due is zero on a row with other figures: a quiet dash read as "none"
    expect(within(andheri).getAllByText('none').length).toBeGreaterThan(0);
    const owedHead = screen.getByRole('columnheader', { name: /Owed/ });
    expect(owedHead.className).toContain('text-right');
    expect(container.textContent).not.toMatch(/12\.5L/); // never compact in a table
    await expectAccessible(container);
  });

  it('the first column is sticky with the select column', () => {
    const { container } = render(DataTableV2Fixture, { props: { rows } });
    const first = container.querySelector('tbody tr td:nth-child(2)');
    expect(first?.className).toContain('sticky');
    expect(container.querySelector('tbody tr td:first-child')?.className).toContain('sticky');
  });

  it('folds all-zero rows into one sentence under the table', () => {
    render(DataTableV2Fixture, { props: { rows, fold: true } });
    expect(screen.queryByRole('row', { name: 'Colaba' })).toBeNull();
    expect(
      screen.getByText('Nothing open at 4 outlets: Colaba, Dadar, Powai and 1 more'),
    ).toBeTruthy();
    expect(screen.getAllByRole('row')).toHaveLength(3); // header + 2
  });

  it('row menu: a labelled button whose link items navigate', async () => {
    render(DataTableV2Fixture, { props: { rows } });
    document.body.style.removeProperty('pointer-events');
    await userEvent
      .setup()
      .pointer({
        keys: '[MouseLeft>]',
        target: screen.getByRole('button', { name: 'Actions for Bandra' }),
      });
    const link = await waitFor(() => {
      const match = screen
        .queryAllByRole('menuitem', { hidden: true })
        .find((el) => el.textContent?.trim() === 'Open purchase orders');
      if (!match) throw new Error('no item');
      return match;
    });
    await userEvent.click(link);
    expect(window.location.hash).toBe('#po-b');
  });

  it('selection: the bulk bar replaces the toolbar in place', async () => {
    const { container } = render(DataTableV2Fixture, { props: { rows, placement: 'toolbar' } });
    await userEvent.click(screen.getByRole('checkbox', { name: /Andheri/ }));
    const bar = container.querySelector('[data-selection-bar]');
    expect(bar).toBeTruthy();
    expect(bar?.className).toContain('bg-accent');
    expect(bar?.className).not.toContain('sticky');
    expect(container.firstElementChild?.firstElementChild).toBe(bar);
    await userEvent.click(within(bar as HTMLElement).getByRole('button', { name: 'Clear' }));
    expect(container.querySelector('[data-selection-bar]')).toBeNull();
  });

  it('selection: the default bulk bar floats', async () => {
    const { container } = render(DataTableV2Fixture, { props: { rows } });
    await userEvent.click(screen.getByRole('checkbox', { name: /Bandra/ }));
    expect(container.querySelector('[data-selection-bar]')?.className).toContain('sticky');
  });

  it('sortable headers are 40 px tall', () => {
    render(DataTableV2Fixture, { props: { rows } });
    const sort = screen.getByRole('button', { name: /Owed/ });
    expect(sort.className).toContain('h-10');
  });

  it('density compact uses 40 px rows; loading rows mirror the columns', () => {
    const compact = render(DataTableV2Fixture, { props: { rows, density: 'compact' } });
    expect(compact.container.querySelector('tbody td')?.className).toContain('h-10');
    compact.unmount();
    const loading = render(DataTableV2Fixture, { props: { rows, status: 'loading' } });
    expect(loading.container.querySelector('[aria-busy=true]')).toBeTruthy();
    expect(loading.container.querySelectorAll('thead th')).toHaveLength(6);
  });
});
