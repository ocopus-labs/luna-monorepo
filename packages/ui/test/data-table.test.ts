import { render, screen } from '@testing-library/svelte';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import { mergeObjects } from '../src';
import DataTableHarness from './fixtures/DataTableHarness.svelte';
import { expectAccessible } from './axe';

const all = [
  { id: 'idli', name: 'Idli', price: '₹60.00' },
  { id: 'dosa', name: 'Masala dosa', price: '₹120.00' },
  { id: 'vada', name: 'Medu vada', price: '₹70.00' },
  { id: 'coffee', name: 'Filter coffee', price: '₹35.00' },
  { id: 'kesari', name: 'Kesari bath', price: '₹55.00' },
];

describe('mergeObjects', () => {
  it('keeps getters live and lets later sources win', () => {
    let n = 1;
    const merged = mergeObjects<{ a: number; b: string }>(
      { a: 0, b: 'x' },
      {
        get a() {
          return n;
        },
      },
    );
    expect(merged.a).toBe(1);
    n = 2;
    expect(merged.a).toBe(2);
    expect(merged.b).toBe('x');
  });
});

describe('createTable (server mode) under Table', () => {
  it('renders only the current page and counts pages from rowCount', async () => {
    render(DataTableHarness, { props: { all } });
    expect(screen.getAllByRole('row')).toHaveLength(3);
    expect(screen.getByTestId('page')).toHaveTextContent('Page 1 of 3');
    expect(screen.getByRole('button', { name: 'Previous' })).toBeDisabled();
    await userEvent.click(screen.getByRole('button', { name: 'Next' }));
    expect(screen.getByTestId('page')).toHaveTextContent('Page 2 of 3');
    expect(screen.getByRole('row', { name: 'Medu vada' })).toBeInTheDocument();
    await expectAccessible();
  });

  it('contains absolutely positioned cell content in its scroller (QA HQ-2)', () => {
    render(DataTableHarness, { props: { all } });
    // An `sr-only` label escaping a non-positioned scroller widened the page.
    const scroller = screen.getByRole('table', { name: 'Dishes' }).parentElement!;
    expect(scroller.className).toContain('overflow-x-auto');
    expect(scroller.className).toContain('relative');
  });

  it('keeps the selection across pages, keyed by row id', async () => {
    render(DataTableHarness, { props: { all } });
    await userEvent.click(screen.getByRole('checkbox', { name: 'Select Idli' }));
    await userEvent.click(screen.getByRole('button', { name: 'Next' }));
    await userEvent.click(screen.getByRole('checkbox', { name: 'Select page' }));
    expect(screen.getByTestId('selected')).toHaveTextContent('coffee,idli,vada');
    await userEvent.click(screen.getByRole('button', { name: 'Previous' }));
    expect(screen.getByRole('checkbox', { name: 'Select Idli' })).toBeChecked();
    expect(screen.getByRole('checkbox', { name: 'Select Masala dosa' })).not.toBeChecked();
    expect(screen.getByRole('row', { name: 'Idli' })).toHaveAttribute('data-selected');
  });

  it('keeps the row keyboard navigation of Table', async () => {
    render(DataTableHarness, { props: { all } });
    const first = screen.getByRole('row', { name: 'Idli' });
    expect(first).toHaveAttribute('tabindex', '0');
    first.focus();
    await userEvent.keyboard('{ArrowDown}');
    expect(screen.getByRole('row', { name: 'Masala dosa' })).toHaveFocus();
  });
});
