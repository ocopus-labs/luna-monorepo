import { fireEvent, render, screen } from '@testing-library/svelte';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import TablesHarness from './fixtures/TablesHarness.svelte';
import { expectAccessible } from './axe';

describe('tables primitives', () => {
  it('render accessibly', async () => {
    render(TablesHarness);
    expect(screen.getByRole('group', { name: 'Main hall floor plan' })).toBeInTheDocument();
    await expectAccessible();
  });

  it('FloorPlan: tables are buttons named with their status; click selects', async () => {
    const onselect = vi.fn();
    render(TablesHarness, { props: { onselect } });
    await userEvent.click(screen.getByRole('button', { name: 'T2, seated 42 minutes, ₹540 running' }));
    expect(onselect).toHaveBeenCalledWith('t2');
  });

  it('FloorPlan: arrows move focus to the nearest table in that direction', async () => {
    render(TablesHarness);
    const t1 = screen.getByRole('button', { name: /^T1,/ });
    t1.focus();
    await userEvent.keyboard('{ArrowRight}');
    expect(screen.getByRole('button', { name: /^T2,/ })).toHaveFocus();
    await userEvent.keyboard('{ArrowLeft}{ArrowDown}');
    expect(screen.getByRole('button', { name: /^T4,/ })).toHaveFocus();
  });

  it('FloorPlan seat mode: only fitting tables select', async () => {
    const onselect = vi.fn();
    render(TablesHarness, { props: { mode: 'seat', onselect } });
    await userEvent.click(screen.getByRole('button', { name: /^T2,/ }));
    expect(onselect).not.toHaveBeenCalled();
    await userEvent.click(screen.getByRole('button', { name: /^T1,/ }));
    expect(onselect).toHaveBeenCalledWith('t1');
  });

  it('FloorPlan edit mode: Space picks up, arrows move a grid step, Enter drops once', async () => {
    const onmove = vi.fn();
    render(TablesHarness, { props: { mode: 'edit', onmove } });
    const t1 = screen.getByRole('button', { name: /^T1,/ });
    t1.focus();
    await userEvent.keyboard(' ');
    expect(screen.getByText(/Picked up T1/)).toBeInTheDocument();
    await userEvent.keyboard('{ArrowDown}{ArrowDown}{ArrowDown}');
    await userEvent.keyboard('{Enter}');
    expect(onmove).toHaveBeenCalledTimes(1);
    expect(onmove).toHaveBeenCalledWith('t1', 200, 260);
    expect(screen.getByText('T1 moved to row 13, column 10')).toBeInTheDocument();
  });

  it('FloorPlan edit mode: Escape cancels with no move; overlaps are refused', async () => {
    const onmove = vi.fn();
    render(TablesHarness, { props: { mode: 'edit', onmove } });
    const t1 = screen.getByRole('button', { name: /^T1,/ });
    t1.focus();
    await userEvent.keyboard(' {ArrowRight}{Escape}');
    expect(onmove).not.toHaveBeenCalled();
    // T1 → toward T2 (300 units right): five Shift steps of 100 lands on top of it.
    await userEvent.keyboard(' {Shift>}{ArrowRight}{ArrowRight}{ArrowRight}{/Shift}{Enter}');
    expect(onmove).not.toHaveBeenCalled();
    expect(screen.getByText("T1 can't go there; it went back")).toBeInTheDocument();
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

  it('TableTile: a booked tile says so in words', () => {
    render(TablesHarness);
    expect(screen.getByRole('button', { name: /T6, Booked,/ })).toBeInTheDocument();
  });
});
