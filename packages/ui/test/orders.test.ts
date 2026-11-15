import { render, screen, within } from '@testing-library/svelte';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import OrdersHarness from './fixtures/OrdersHarness.svelte';
import ConnectionIndicator from '../src/connection-indicator/ConnectionIndicator.svelte';
import { expectAccessible } from './axe';

describe('orders and kitchen primitives', () => {
  it('render accessibly', async () => {
    render(OrdersHarness);
    expect(screen.getByRole('navigation', { name: 'Orders' })).toBeInTheDocument();
    await expectAccessible();
  });

  it('PageTabs: the current tab is aria-current and counts are text', () => {
    render(OrdersHarness);
    const nav = screen.getByRole('navigation', { name: 'Orders' });
    expect(within(nav).getByRole('link', { name: 'Overview' })).toHaveAttribute(
      'aria-current',
      'page',
    );
    expect(within(nav).getByRole('link', { name: /^Approval\s*3\s*waiting$/ })).toBeInTheDocument();
    expect(within(nav).getByRole('link', { name: /^Open\s*14$/ })).not.toHaveAttribute(
      'aria-current',
    );
  });

  it('StatStrip: a failed figure says so and retries; the delta is words', async () => {
    const onRetry = vi.fn();
    render(OrdersHarness, { props: { onRetry } });
    expect(screen.getByText('+4 vs yesterday')).toBeInTheDocument();
    expect(screen.getByText('—')).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Retry' }));
    expect(onRetry).toHaveBeenCalledTimes(1);
  });

  it('ConnectionIndicator: the state is always in words', () => {
    render(OrdersHarness);
    expect(screen.getByRole('status')).toHaveTextContent('Reconnecting · updating every 15 s');
  });

  it('ConnectionIndicator: a saved-data label replaces the state words', () => {
    render(ConnectionIndicator, { props: { state: 'offline', saved: 'Offline · saved 10:42' } });
    expect(screen.getByRole('status')).toHaveTextContent('Offline · saved 10:42');
  });

  it('SegmentedControl: counts sit inside the option name', () => {
    render(OrdersHarness);
    expect(screen.getByRole('radio', { name: /^New\s*5$/ })).toBeInTheDocument();
  });

  it('ActivityList: shows the newest entries and expands', async () => {
    render(OrdersHarness);
    expect(screen.queryByText('Order created by Ravi')).not.toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Show all 3' }));
    expect(screen.getByText('Order created by Ravi')).toBeInTheDocument();
  });

  it('KitchenTicket: a tap steps an actionable item; cancelled lines are not buttons', async () => {
    const onStep = vi.fn();
    const onMenu = vi.fn();
    render(OrdersHarness, { props: { onStep, onMenu } });
    const ticket = screen.getByRole('article', {
      name: /^Order C2D4, T4 · Dine-in, 12 min, late by 4 min$/,
    });
    await userEvent.click(
      within(ticket).getByRole('button', { name: /^2\s*Masala dosa\b.*Queued$/ }),
    );
    expect(onStep).toHaveBeenCalledWith('a');
    await userEvent.click(within(ticket).getByRole('button', { name: 'More for Paneer tikka' }));
    expect(onMenu).toHaveBeenCalledWith('b');
    expect(within(ticket).queryByRole('button', { name: /Filter coffee/ })).toBeNull();
    expect(within(ticket).getByText('LATE')).toBeInTheDocument();
    expect(within(ticket).getByText('urgent')).toBeInTheDocument();
  });

  it('KitchenTicket: an app order shows its app and id as a toned chip (AG-05)', () => {
    render(OrdersHarness);
    const ticket = screen.getByRole('article', { name: /^Order 6E93/ });
    const chip = within(ticket).getByText('Swiggy #4521').closest('[data-ticket-source-tone]');
    expect(chip).toHaveAttribute('data-ticket-source-tone', '2');
  });

  it('KitchenTicket: a later KOT round shows a Round badge; round 1 none (CQ-2)', () => {
    render(OrdersHarness);
    const later = screen.getByRole('article', { name: /^Order 6E93/ });
    expect(within(later).getByText('Round 2')).toHaveAttribute('data-ticket-round', '2');
    const first = screen.getByRole('article', { name: /^Order C2D4/ });
    expect(first.querySelector('[data-ticket-round]')).toBeNull();
  });

  it('KitchenTicket: a line carries its veg / non-veg mark, named, only when marked (CQ-20)', () => {
    render(OrdersHarness);
    const ticket = screen.getByRole('article', { name: /^Order C2D4/ });
    expect(within(ticket).getAllByRole('img', { name: 'Veg' })).toHaveLength(1);
    expect(within(ticket).queryByRole('img', { name: 'Non-veg' })).toBeNull();
  });

  it('KitchenTicket: view-only has nothing to press', () => {
    render(OrdersHarness, { props: { viewOnly: true } });
    const ticket = screen.getByRole('article', { name: /^Order C2D4/ });
    expect(within(ticket).queryAllByRole('button')).toHaveLength(0);
  });

  it('NumberBoard: labelled columns of numbers only, with Picked up (BE-ORD-07)', () => {
    render(OrdersHarness);
    expect(
      within(screen.getByRole('region', { name: 'Ready' })).getByText('9F21'),
    ).toBeInTheDocument();
    expect(
      within(screen.getByRole('region', { name: 'Preparing' })).getByText('C2D4'),
    ).toBeInTheDocument();
    expect(
      within(screen.getByRole('region', { name: 'Picked up' })).getByText('12'),
    ).toBeInTheDocument();
  });

  it('SoundGate: blocked until a tap', async () => {
    const onEnable = vi.fn();
    render(OrdersHarness, { props: { onEnable } });
    await userEvent.click(screen.getByRole('button', { name: /Sound is blocked — tap to enable/ }));
    expect(onEnable).toHaveBeenCalled();
  });

  it('ConfirmDialog: an alertdialog naming the outcome', async () => {
    const onConfirm = vi.fn();
    render(OrdersHarness, { props: { onConfirm, confirmOpen: true } });
    const dialog = await screen.findByRole('alertdialog', { name: 'Complete with ₹540.00 due?' });
    await userEvent.click(within(dialog).getByRole('button', { name: 'Complete unpaid' }));
    expect(onConfirm).toHaveBeenCalled();
    await expectAccessible();
  });
});
