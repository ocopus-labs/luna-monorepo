import { render, screen, within } from '@testing-library/svelte';
import { describe, expect, it } from 'vitest';
import InventoryHarness from './fixtures/InventoryHarness.svelte';
import { expectAccessible } from './axe';

describe('inventory components (inventory-brief §5.4, §5.5)', () => {
  it('renders accessibly: verdicts and the diverging bar list', async () => {
    render(InventoryHarness);
    await expectAccessible();
  });

  it('ToleranceVerdict says the verdict in words; outside is the loud one', () => {
    render(InventoryHarness);
    const list = screen.getByRole('list', { name: 'Verdicts' });
    expect(within(list).getByText('Within tolerance')).toBeInTheDocument();
    const outside = within(list).getByText('Outside tolerance');
    expect(outside.closest('[data-verdict]')?.className).toMatch(/bg-destructive-soft/);
    expect(within(list).getByText('Not counted')).toBeInTheDocument();
    expect(within(list).getByText('· band ±193 g')).toBeInTheDocument();
  });

  it('a diverging BarList puts negatives left of centre and shows the aside, not a share', () => {
    render(InventoryHarness);
    const list = screen.getByRole('list', { name: 'Variance by category' });
    expect(within(list).getByText('−₹200.00')).toBeInTheDocument();
    expect(within(list).getByText('−2.3%')).toBeInTheDocument();
    expect(within(list).queryByText('100%')).toBeNull();
    const [dairy, bev] = Array.from(list.querySelectorAll('[data-diverging]'));
    // Dairy (−200) fills the left half fully; Beverages (+100) half the right.
    expect((dairy!.children[0]!.firstElementChild as HTMLElement).style.width).toBe('100%');
    expect(dairy!.children[1]!.children).toHaveLength(0);
    expect((bev!.children[1]!.firstElementChild as HTMLElement).style.width).toBe('50%');
  });
});
