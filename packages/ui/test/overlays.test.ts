import { render, screen, waitFor, within } from '@testing-library/svelte';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import OverlayHarness from './fixtures/OverlayHarness.svelte';
import { expectAccessible } from './axe';

describe('Dialog', () => {
  it('opens labelled, closes on Escape and returns focus to the trigger', async () => {
    const user = userEvent.setup();
    render(OverlayHarness);
    const trigger = screen.getByRole('button', { name: 'Open dialog' });
    await user.click(trigger);
    const dialog = await screen.findByRole('dialog', { name: 'Delete item' });
    expect(dialog).toHaveAccessibleDescription("This can't be undone.");
    expect(screen.getByRole('button', { name: 'Close' })).toBeInTheDocument();
    await expectAccessible();
    await user.keyboard('{Escape}');
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    await waitFor(() => expect(trigger).toHaveFocus());
  });
});

describe('Sheet', () => {
  it('opens as a labelled dialog with a close button', async () => {
    const user = userEvent.setup();
    render(OverlayHarness);
    await user.click(screen.getByRole('button', { name: 'Open sheet' }));
    const sheet = await screen.findByRole('dialog', { name: 'Menu' });
    expect(sheet).toHaveClass('bottom-0');
    await expectAccessible();
    await user.click(screen.getByRole('button', { name: 'Close' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  });
});

describe('DropdownMenu', () => {
  it('opens a menu of 44 px items and selects an item', async () => {
    const onSelect = vi.fn();
    const user = userEvent.setup();
    render(OverlayHarness, { props: { onSelect } });
    // Bits UI opens menus on pointerdown (and on Enter/Space/ArrowDown from a real keyboard).
    await user.pointer({
      keys: '[MouseLeft>]',
      target: screen.getByRole('button', { name: 'Account' }),
    });
    // jsdom has no layout, so Floating UI leaves the positioner `visibility: hidden`.
    const menu = await screen.findByRole('menu', { hidden: true });
    const items = within(menu).getAllByRole('menuitem', { hidden: true });
    expect(items.map((i) => i.textContent?.trim())).toEqual(['Settings', 'Sign out']);
    for (const item of items) expect(item).toHaveClass('min-h-11');
    await expectAccessible(menu);
    await user.click(items[1]!);
    expect(onSelect).toHaveBeenCalledWith('sign-out');
  });
});

describe('Tooltip', () => {
  it('wraps a labelled trigger and stays accessible', async () => {
    render(OverlayHarness);
    const trigger = screen.getByRole('button', { name: 'Notifications' });
    expect(trigger).toHaveAttribute('data-state', 'closed');
    await expectAccessible();
  });
});
