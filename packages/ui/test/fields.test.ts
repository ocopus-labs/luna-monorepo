import { render, screen } from '@testing-library/svelte';
import userEvent from '@testing-library/user-event';
import { tick } from 'svelte';
import { describe, expect, it } from 'vitest';
import FieldHarness from './fixtures/FieldHarness.svelte';
import SegmentFieldHarness from './fixtures/SegmentFieldHarness.svelte';
import { expectAccessible } from './axe';

describe('Field + Input + PasswordInput + Checkbox', () => {
  it('labels every control and wires the description', async () => {
    render(FieldHarness);
    await tick();
    const email = screen.getByLabelText('Email');
    expect(email.tagName).toBe('INPUT');
    expect(email).toHaveAccessibleDescription('We never share it.');
    expect(email).not.toHaveAttribute('aria-invalid');
    expect(screen.getByLabelText('Password')).toHaveAttribute('type', 'password');
    expect(screen.getByRole('checkbox', { name: 'Remember me' })).not.toBeChecked();
    await expectAccessible();
  });

  it('links the error to the control and marks it invalid', async () => {
    render(FieldHarness, { props: { error: 'Enter a valid email', required: true } });
    await tick();
    const email = screen.getByRole('textbox', { name: /Email/ });
    expect(email).toHaveAttribute('aria-invalid', 'true');
    expect(email).toBeRequired();
    expect(email).toHaveAccessibleDescription('We never share it. Enter a valid email');
    await expectAccessible();
  });

  it('binds values, reveals the password and toggles the checkbox from its label', async () => {
    const user = userEvent.setup();
    render(FieldHarness);
    await user.type(screen.getByLabelText('Email'), 'a@b.co');
    await user.type(screen.getByLabelText('Password'), 'secret');
    const reveal = screen.getByRole('button', { name: 'Show password' });
    expect(reveal).toHaveAttribute('aria-pressed', 'false');
    await user.click(reveal);
    expect(screen.getByLabelText('Password')).toHaveAttribute('type', 'text');
    expect(screen.getByRole('button', { name: 'Hide password' })).toHaveAttribute(
      'aria-pressed',
      'true',
    );
    await user.click(screen.getByText('Remember me'));
    expect(screen.getByRole('checkbox', { name: 'Remember me' })).toBeChecked();
    expect(screen.getByTestId('values')).toHaveTextContent('a@b.co|secret|true');
  });

  it('keeps the checkbox hit area at 44 px (FND-FR-89)', () => {
    render(FieldHarness);
    // 20 px box + 12 px invisible extension on every side.
    expect(screen.getByRole('checkbox')).toHaveClass('size-5', 'after:-inset-3');
  });
});

describe('SegmentedControl inside a Field', () => {
  it('is named by the label and described by the description and the error', async () => {
    render(SegmentFieldHarness, { props: { error: 'These are live keys.' } });
    await tick();
    const group = screen.getByRole('radiogroup', { name: 'Mode' });
    expect(group).toHaveAttribute('aria-invalid', 'true');
    expect(group).toHaveAccessibleDescription('Test keys take no real money. These are live keys.');
    await expectAccessible();
  });
});
