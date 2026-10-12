import { fireEvent, render, screen } from '@testing-library/svelte';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import TablesHarness from './fixtures/TablesHarness.svelte';
import { expectAccessible } from './axe';

const table = (name: RegExp) => screen.getByRole('button', { name });

describe('tables primitives', () => {
  it('render accessibly', async () => {
    render(TablesHarness);
    expect(screen.getByRole('group', { name: 'Main hall floor plan' })).toBeInTheDocument();
    await expectAccessible();
  });

  it('FloorCanvas: tables are buttons named with their status and seats drawn one per cover', async () => {
    const onactivate = vi.fn();
    const { container } = render(TablesHarness, { props: { onactivate } });
    await userEvent.click(table(/^T2, seated 42 minutes/));
    expect(onactivate).toHaveBeenCalledWith('t2');
    // T3 is a 6-top rectangle: six chairs.
    const t3 = container.querySelector('[data-table-id="t3"]')!;
    expect(t3.querySelectorAll('g[transform^="translate"] > rect[rx="7"]')).toHaveLength(6);
  });

  it('FloorCanvas: room fixtures are not interactive in service', () => {
    const { container } = render(TablesHarness);
    expect(container.querySelectorAll('[data-object]').length).toBe(4);
  });

  it('FloorCanvas: arrows move focus to the nearest table', async () => {
    render(TablesHarness);
    table(/^T1,/).focus();
    await userEvent.keyboard('{ArrowRight}');
    expect(table(/^T2,/)).toHaveFocus();
    await userEvent.keyboard('{ArrowLeft}{ArrowDown}');
    expect(table(/^T4,/)).toHaveFocus();
  });

  it('FloorCanvas seat mode: only fitting tables activate', async () => {
    const onactivate = vi.fn();
    render(TablesHarness, { props: { mode: 'seat', onactivate } });
    await userEvent.click(table(/^T2,/));
    expect(onactivate).not.toHaveBeenCalled();
    await userEvent.click(table(/^T1,/));
    expect(onactivate).toHaveBeenCalledWith('t1');
  });

  it('FloorCanvas editor: Space picks up, arrows move a grid step, Enter commits once', async () => {
    const ontransform = vi.fn();
    render(TablesHarness, { props: { mode: 'edit', ontransform } });
    table(/^T1,/).focus();
    await userEvent.keyboard(' ');
    expect(screen.getByText(/Picked up T1/)).toBeInTheDocument();
    await userEvent.keyboard('{ArrowDown}{ArrowDown}{ArrowDown}{Enter}');
    expect(ontransform).toHaveBeenCalledTimes(1);
    expect(ontransform).toHaveBeenCalledWith([{ id: 't1', x: 200, y: 260 }]);
    expect(screen.getByText('T1 moved to row 13, column 10')).toBeInTheDocument();
  });

  it('FloorCanvas editor: Escape cancels a keyboard move; arrows nudge the selection', async () => {
    const ontransform = vi.fn();
    render(TablesHarness, { props: { mode: 'edit', ontransform, selected: ['t1', 't2'] } });
    table(/^T1,/).focus();
    await userEvent.keyboard(' {ArrowRight}{Escape}');
    expect(ontransform).not.toHaveBeenCalled();
    await userEvent.keyboard('{Shift>}{ArrowRight}{/Shift}');
    expect(ontransform).toHaveBeenCalledWith([
      { id: 't1', x: 250, y: 200 },
      { id: 't2', x: 550, y: 200 },
    ]);
  });

  it('FloorCanvas editor: one object selected shows resize and rotate handles', () => {
    const { container } = render(TablesHarness, { props: { mode: 'edit', selected: ['t3'] } });
    expect(container.querySelectorAll('[data-handle]')).toHaveLength(9);
  });

  it('Timeline: bars open, empty cells create, the grid has a keyboard cursor', async () => {
    const onbar = vi.fn();
    const oncell = vi.fn();
    render(TablesHarness, { props: { onbar, oncell } });
    await userEvent.click(screen.getByRole('button', { name: 'Priya, 4 guests, 19:00 to 20:30, confirmed' }));
    expect(onbar).toHaveBeenCalledWith('r1');
    expect(screen.getByRole('button', { name: 'Seated walk-in' })).toBeDisabled();
    const grid = screen.getByRole('grid', { name: 'Bookings on Tue 7 Oct' });
    grid.focus();
    await fireEvent.keyDown(grid, { key: 'ArrowDown' });
    await fireEvent.keyDown(grid, { key: 'Enter' });
    expect(oncell).toHaveBeenCalledWith('t2', 19 * 60 + 30);
  });

  it('DateStepper: steps a day and offers Today when away', async () => {
    const onday = vi.fn();
    render(TablesHarness, { props: { onday } });
    await userEvent.click(screen.getByRole('button', { name: 'Next day' }));
    expect(onday).toHaveBeenCalledWith('2026-10-09');
    await userEvent.click(screen.getByRole('button', { name: 'Today' }));
    expect(onday).toHaveBeenCalledWith('2026-10-07');
  });

  it('TableTile: a guest call is read with the name and drawn as a badge', () => {
    const { container } = render(TablesHarness);
    expect(
      screen.getByRole('button', { name: /T7, Occupied, Water, waiting 40 seconds,/ }),
    ).toBeInTheDocument();
    const badge = container.querySelector('button [data-call-badge]')!;
    expect(badge).toHaveTextContent('0:40');
    expect(badge).toHaveAttribute('aria-hidden', 'true');
  });

  it('FloorCanvas: a call draws a decorative badge on the table', () => {
    const { container } = render(TablesHarness);
    const badge = container.querySelector('[data-call-badge]:not(button *)')!;
    expect(badge).toHaveTextContent('2:10');
    expect(badge).toHaveAttribute('aria-hidden', 'true');
  });

  it('TableTile: a booked tile says so in words', () => {
    render(TablesHarness);
    expect(screen.getByRole('button', { name: /T6, Booked,/ })).toBeInTheDocument();
  });
});
