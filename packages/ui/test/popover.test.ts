import { render, screen, waitFor } from '@testing-library/svelte';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import PopoverHarness from './fixtures/PopoverHarness.svelte';
import { expectAccessible } from './axe';

describe('Popover', () => {
  it('opens a labelled panel, takes input and closes on Escape with focus back', async () => {
    const user = userEvent.setup();
    render(PopoverHarness);
    const trigger = screen.getByRole('button', { name: 'Price range' });
    await user.click(trigger);
    const dialog = await screen.findByRole('dialog', { hidden: true });
    expect(dialog).toHaveAttribute('aria-label', 'Filter by price');
    const input = dialog.querySelector('input')!;
    await user.type(input, '100');
    expect(screen.getByTestId('value')).toHaveTextContent('100');
    await expectAccessible(dialog);
    await user.keyboard('{Escape}');
    await waitFor(() => expect(screen.queryByRole('dialog', { hidden: true })).toBeNull());
    expect(trigger).toHaveFocus();
  });
});
