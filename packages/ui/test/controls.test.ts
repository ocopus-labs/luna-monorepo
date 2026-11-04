import { render, screen } from '@testing-library/svelte';
import userEvent from '@testing-library/user-event';
import { tick } from 'svelte';
import { describe, expect, it } from 'vitest';
import ControlsHarness from './fixtures/ControlsHarness.svelte';
import { expectAccessible } from './axe';

const values = () => screen.getByTestId('values').textContent?.split('|') ?? [];

describe('OtpInput, RadioGroup, Select, Combobox, Textarea, Switch, TimeInput, Stepper', () => {
  it('renders every control labelled, with no serious axe violations', async () => {
    render(ControlsHarness);
    await tick();
    const otp = screen.getByLabelText('Verification code');
    expect(otp).toHaveAttribute('autocomplete', 'one-time-code');
    expect(otp).toHaveAttribute('inputmode', 'numeric');
    expect(otp).toHaveAccessibleDescription('It expires in 5 minutes.');
    expect(screen.getByRole('radiogroup', { name: 'Business type' })).toBeInTheDocument();
    expect(screen.getByRole('switch', { name: 'Collect GST' })).not.toBeChecked();
    expect(screen.getByLabelText('Opens at')).toHaveValue('09:30');
    expect(screen.getByRole('progressbar', { name: 'Setup progress' })).toHaveAttribute(
      'aria-valuetext',
      '2 of 6 steps done',
    );
    expect(screen.getByRole('alert')).toHaveTextContent('That code has expired.');
    await expectAccessible();
  });

  it('OtpInput: pasting fills the code and keeps only digits', async () => {
    const user = userEvent.setup();
    render(ControlsHarness);
    await user.click(screen.getByLabelText('Verification code'));
    await user.paste('123-456');
    await tick();
    expect(values()[0]).toBe('123456');
    expect(values()[1]).toBe('123456');
  });

  it('OtpInput: an error marks the field invalid and describes it', async () => {
    render(ControlsHarness, { props: { otpError: "That code isn't right." } });
    await tick();
    const otp = screen.getByLabelText('Verification code');
    expect(otp).toHaveAttribute('aria-invalid', 'true');
    expect(otp).toHaveAccessibleDescription("It expires in 5 minutes. That code isn't right.");
    await expectAccessible();
  });

  it('RadioGroup: choosing a card updates the value; disabled options stay disabled', async () => {
    const user = userEvent.setup();
    render(ControlsHarness);
    expect(screen.getByRole('radio', { name: 'Cafe' })).toHaveAttribute('aria-checked', 'true');
    await user.click(screen.getByRole('radio', { name: /Restaurant/ }));
    expect(values()[2]).toBe('restaurant');
    expect(screen.getByRole('radio', { name: 'Bar' })).toBeDisabled();
  });

  it('Textarea shows a character count tied to the field', async () => {
    const user = userEvent.setup();
    render(ControlsHarness);
    await user.type(screen.getByLabelText('Description'), 'Filter coffee');
    expect(screen.getByText('13 / 20')).toBeInTheDocument();
    expect(screen.getByLabelText('Description')).toHaveAccessibleDescription('13 / 20');
  });

  it('Switch toggles from its label', async () => {
    const user = userEvent.setup();
    render(ControlsHarness);
    await user.click(screen.getByText('Collect GST'));
    expect(screen.getByRole('switch', { name: 'Collect GST' })).toBeChecked();
    expect(values()[6]).toBe('true');
  });

  it('Select and Combobox are named by their field labels', () => {
    render(ControlsHarness);
    expect(screen.getByRole('button', { name: 'State Choose a state…' })).toHaveAttribute(
      'aria-haspopup',
      'listbox',
    );
    expect(screen.getByRole('combobox', { name: 'Time zone' })).toHaveValue('Asia/Kolkata');
  });

  it('Stepper marks the current step; reached steps are buttons, upcoming are not', async () => {
    const user = userEvent.setup();
    render(ControlsHarness);
    const nav = screen.getByRole('navigation', { name: 'Setup steps' });
    const items = nav.querySelectorAll('li');
    expect(items[2]).toHaveAttribute('aria-current', 'step');
    expect(items[0]).toHaveTextContent('Done');
    expect(items[1]).toHaveTextContent('Skipped');
    expect(items[3]).toHaveTextContent('Not started');
    expect(screen.queryByRole('button', { name: /Review & launch/ })).toBeNull();
    await user.click(screen.getByRole('button', { name: /Essentials/ }));
    expect(values()[8]).toBe('essentials');
  });

  it('FileButton opens a labelled file input and hands over the file', async () => {
    const user = userEvent.setup();
    render(ControlsHarness);
    const input = screen.getByLabelText('Upload a .csv file');
    expect(input).toHaveAttribute('type', 'file');
    await user.upload(input, new File(['name,price'], 'menu.csv', { type: 'text/csv' }));
    expect(screen.getByTestId('file')).toHaveTextContent('menu.csv');
  });

  it('FileButton can ask for the back camera (a phone or tablet opens it directly)', () => {
    render(ControlsHarness);
    expect(screen.getByLabelText('Take photo')).toHaveAttribute('capture', 'environment');
  });
});
