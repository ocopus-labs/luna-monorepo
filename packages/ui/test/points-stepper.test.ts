import { render, screen } from '@testing-library/svelte';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import PointsStepperHarness from './fixtures/PointsStepperHarness.svelte';
import { expectAccessible } from './axe';

describe('PointsStepper', () => {
  it('is named by its field label, with no serious axe violations', async () => {
    render(PointsStepperHarness);
    expect(screen.getByRole('spinbutton', { name: 'Points to redeem' })).toHaveValue('500');
    expect(screen.getByRole('group', { name: 'Points to redeem' })).toBeInTheDocument();
    await expectAccessible();
  });

  it('steps by `step` and stops at the bounds', async () => {
    const user = userEvent.setup();
    render(PointsStepperHarness, { props: { initial: 1200 } });
    const more = screen.getAllByRole('button', { name: 'More points' })[0]!;
    await user.click(more);
    expect(screen.getByTestId('points')).toHaveTextContent('1250');
    expect(more).toBeDisabled();
    const fewer = screen.getAllByRole('button', { name: 'Fewer points' })[0]!;
    await user.click(fewer);
    expect(screen.getByTestId('points')).toHaveTextContent('1200');
  });

  it('takes typed digits only and keeps them within the bounds', async () => {
    const user = userEvent.setup();
    render(PointsStepperHarness);
    const field = screen.getByRole('spinbutton', { name: 'Points to redeem' });
    await user.clear(field);
    await user.type(field, '9x99{Enter}');
    expect(screen.getByTestId('points')).toHaveTextContent('999');
    await user.clear(field);
    await user.type(field, '99999');
    await user.tab();
    expect(screen.getByTestId('points')).toHaveTextContent('1250');
    expect(field).toHaveValue('1250');
    await user.clear(field);
    await user.type(field, '5{Enter}');
    expect(screen.getByTestId('points')).toHaveTextContent('100');
  });

  it('arrow keys, Home and End move the number', async () => {
    const user = userEvent.setup();
    render(PointsStepperHarness);
    const field = screen.getByRole('spinbutton', { name: 'Points to redeem' });
    field.focus();
    await user.keyboard('{ArrowUp}');
    expect(screen.getByTestId('points')).toHaveTextContent('550');
    await user.keyboard('{End}');
    expect(screen.getByTestId('points')).toHaveTextContent('1250');
    await user.keyboard('{Home}');
    expect(screen.getByTestId('points')).toHaveTextContent('100');
  });

  it('a disabled stepper offers nothing', () => {
    render(PointsStepperHarness);
    expect(screen.getByRole('button', { name: 'More spare points' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Fewer spare points' })).toBeDisabled();
  });
});
