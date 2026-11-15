import { render, screen } from '@testing-library/svelte';
import userEvent from '@testing-library/user-event';
import { tick } from 'svelte';
import { describe, expect, it } from 'vitest';
import ComboboxResetHarness from './fixtures/ComboboxResetHarness.svelte';
import { expectAccessible } from './axe';

const settle = async () => {
  await tick();
  await new Promise((r) => setTimeout(r, 0));
  await tick();
};

describe('Combobox input text follows the value (CQ-27)', () => {
  it('an add-a-line picker clears its text after each pick', async () => {
    const user = userEvent.setup();
    render(ComboboxResetHarness);
    const input = screen.getByRole('combobox', { name: 'Add ingredient' });
    await user.click(input);
    await user.type(input, 'mil');
    // A server-searched list isn't filtered here: the first row is Milk.
    await user.keyboard('{Enter}');
    await settle();
    expect(screen.getByTestId('added')).toHaveTextContent(/^milk$/);
    expect(input).toHaveValue('');
    // The server search is reset too, so the next pick isn't filtered by "mil".
    expect(screen.getByTestId('searched').textContent?.split(',').at(-1)).toBe('');
    await expectAccessible();
  });

  it('a caller resetting the value clears the text; setting it shows the label', async () => {
    const user = userEvent.setup();
    render(ComboboxResetHarness);
    const zone = screen.getByRole('combobox', { name: 'Time zone' });
    expect(zone).toHaveValue('Asia/Kolkata');
    await user.click(screen.getByRole('button', { name: 'Clear zone' }));
    await settle();
    expect(zone).toHaveValue('');
    await user.click(screen.getByRole('button', { name: 'London' }));
    await settle();
    expect(zone).toHaveValue('Europe/London');
  });

  it('typed text that was never picked is dropped on close', async () => {
    const user = userEvent.setup();
    render(ComboboxResetHarness);
    const input = screen.getByRole('combobox', { name: 'Add ingredient' });
    await user.click(input);
    await user.type(input, 'xyz');
    expect(input).toHaveValue('xyz');
    await user.keyboard('{Escape}');
    await settle();
    expect(input).toHaveValue('');
  });
});
