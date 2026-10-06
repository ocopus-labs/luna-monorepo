import { render, screen } from '@testing-library/svelte';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import PosHarness from './fixtures/PosHarness.svelte';
import { expectAccessible } from './axe';

describe('POS primitives', () => {
  it('renders the till controls with no serious axe violations', async () => {
    render(PosHarness);
    expect(screen.getByRole('radiogroup', { name: 'Order type' })).toBeInTheDocument();
    expect(screen.getByRole('group', { name: 'Quantity of Masala chai' })).toBeInTheDocument();
    expect(screen.getByText('F10').tagName).toBe('KBD');
    await expectAccessible();
  });

  it('SegmentedControl: arrow keys move and select, disabled segments are skipped', async () => {
    const user = userEvent.setup();
    render(PosHarness);
    const takeaway = screen.getByRole('radio', { name: 'Takeaway' });
    expect(takeaway).toHaveAttribute('aria-checked', 'true');
    takeaway.focus();
    await user.keyboard('{ArrowLeft}');
    expect(screen.getByTestId('order-type')).toHaveTextContent('dine_in');
    expect(screen.getByRole('radio', { name: 'Delivery' })).toBeDisabled();
  });

  it('ItemTile: names the price and the bill count; a sold-out tile says so', async () => {
    const onAdd = vi.fn();
    const user = userEvent.setup();
    render(PosHarness, { props: { onAdd } });
    const chai = screen.getByRole('button', { name: /^Masala chai ₹40.00 Instant\s*\(2 on the bill\)$/ });
    await user.click(chai);
    expect(onAdd).toHaveBeenCalledWith('Masala chai');
    const soldOut = screen.getByRole('button', { name: 'Chicken 65 Sold out' });
    expect(soldOut).toHaveAttribute('aria-disabled', 'true');
    expect(screen.getByText('Sold out')).toBeInTheDocument();
  });

  it('QuantityStepper: steps within bounds, and the minus removes at the minimum', async () => {
    const user = userEvent.setup();
    render(PosHarness);
    const more = screen.getByRole('button', { name: 'One more Masala chai' });
    await user.click(more);
    await user.click(more);
    expect(more).toBeDisabled();
    expect(screen.getByRole('group', { name: 'Quantity of Masala chai' })).toHaveTextContent('3');
    await user.click(screen.getByRole('button', { name: 'One less Masala chai' }));
    await user.click(screen.getByRole('button', { name: 'One less Masala chai' }));
    await user.click(screen.getByRole('button', { name: 'Remove Masala chai' }));
    expect(screen.getByTestId('removed')).toBeInTheDocument();
  });
});
