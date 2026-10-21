import { render } from '@testing-library/svelte';
import { describe, expect, it } from 'vitest';
import Keypad from '../src/keypad/Keypad.svelte';
import MoneyInput from '../src/money-input/MoneyInput.svelte';
import NumberBoard from '../src/number-board/NumberBoard.svelte';
import OtpInput from '../src/otp-input/OtpInput.svelte';
import PasswordInput from '../src/password-input/PasswordInput.svelte';

// PostHog plan §1.10 (PR 4): what a session recording must never see is
// marked with the neutral `data-private` attribute, which the recorder's
// block selector drops. The keypad also pauses the recording while it is on
// screen (`data-private="pause"`): its digits are buttons, so a tap would
// still show which key it landed on.
describe('data-private: kept out of session recordings', () => {
  it('Keypad: blocked and pauses recording', () => {
    const { container } = render(Keypad, { props: { label: 'PIN', pin: true, onKey: () => {} } });
    const root = container.querySelector('[role="group"]')!;
    expect(root).toHaveAttribute('data-private', 'pause');
    // Every key is inside the private element.
    for (const key of container.querySelectorAll('button')) {
      expect(key.closest('[data-private]')).toBe(root);
    }
  });

  it('OtpInput: the code cells and the input are inside a private element', () => {
    const { container } = render(OtpInput, { props: { value: '123' } });
    const input = container.querySelector('input')!;
    expect(input.closest('[data-private]')).not.toBeNull();
    expect(container.textContent).toContain('1');
    for (const cell of container.querySelectorAll('[data-pin-input-cell]')) {
      expect(cell.closest('[data-private]')).not.toBeNull();
    }
  });

  it('PasswordInput: the field and its reveal button are private', () => {
    const { container } = render(PasswordInput, {
      props: { value: 'secret', 'aria-label': 'Password' },
    });
    const input = container.querySelector('input')!;
    const wrapper = input.closest('[data-private]');
    expect(wrapper).not.toBeNull();
    expect(container.querySelector('button')!.closest('[data-private]')).toBe(wrapper);
  });

  it('MoneyInput: the amount and its symbol are private', () => {
    const { container } = render(MoneyInput, { props: { value: '1200', 'aria-label': 'Cash' } });
    const wrapper = container.querySelector('input')!.closest('[data-private]');
    expect(wrapper).not.toBeNull();
    expect(container.querySelector('[data-money-symbol]')!.closest('[data-private]')).toBe(wrapper);
  });

  it('NumberBoard: the order numbers are private', () => {
    const { getByText } = render(NumberBoard, {
      props: { preparing: [{ id: '1', label: '42' }], ready: [{ id: '2', label: '41' }] },
    });
    expect(getByText('42').closest('[data-private]')).not.toBeNull();
    expect(getByText('41').closest('[data-private]')).not.toBeNull();
  });
});
