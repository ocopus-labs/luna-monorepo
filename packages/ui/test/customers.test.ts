import { render, screen, within } from '@testing-library/svelte';
import { describe, expect, it } from 'vitest';
import CustomersHarness from './fixtures/CustomersHarness.svelte';
import { expectAccessible } from './axe';

describe('customers components (customers-brief §5.2)', () => {
  it('renders accessibly', async () => {
    render(CustomersHarness);
    await expectAccessible();
  });

  it('ConsentRow always writes the state as a word beside the dot', () => {
    render(CustomersHarness);
    const list = screen.getByRole('list', { name: 'Consent states' });
    expect(within(list).getAllByText('Subscribed')).toHaveLength(2);
    expect(within(list).getByText('Withdrawn')).toBeInTheDocument();
    expect(within(list).getByText('Unsubscribed')).toBeInTheDocument();
    expect(within(list).getByText('No consent')).toBeInTheDocument();
    expect(within(list).getByText('since 3 Oct 2026 · by Asha')).toBeInTheDocument();
  });

  it('colours the dot by state with tokens only', () => {
    const { container } = render(CustomersHarness);
    const dot = (state: string) =>
      container.querySelector(`[data-consent="${state}"] [aria-hidden="true"]`)!.className;
    expect(dot('granted')).toMatch(/bg-success/);
    expect(dot('withdrawn')).toMatch(/bg-warning/);
    expect(dot('unsubscribed')).toMatch(/bg-destructive/);
    expect(dot('none')).toMatch(/border/);
  });
});
