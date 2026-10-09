import { render, screen, within } from '@testing-library/svelte';
import userEvent from '@testing-library/user-event';
import { tick } from 'svelte';
import { describe, expect, it, vi } from 'vitest';
import { finishMoneyInput, moneyMinorDigits, sanitizeMoneyInput } from '../src';
import CatalogHarness from './fixtures/CatalogHarness.svelte';
import { expectAccessible } from './axe';

describe('sanitizeMoneyInput', () => {
  it('keeps digits and one point, drops grouping commas', () => {
    expect(sanitizeMoneyInput('1,23,456.50', 2, false)).toBe('123456.50');
    expect(sanitizeMoneyInput('12.3.4', 2, false)).toBe('12.34');
    expect(sanitizeMoneyInput('₹ 99abc', 2, false)).toBe('99');
  });

  it("caps the fraction at the currency's minor digits", () => {
    expect(sanitizeMoneyInput('12.345', 2, false)).toBe('12.34');
    expect(sanitizeMoneyInput('12.', 2, false)).toBe('12.');
    expect(moneyMinorDigits('JPY')).toBe(0);
    expect(sanitizeMoneyInput('1500.75', moneyMinorDigits('JPY'), false)).toBe('150075');
    expect(moneyMinorDigits('KWD')).toBe(3);
  });

  it('allows a leading minus only when negatives are allowed', () => {
    expect(sanitizeMoneyInput('-10.5', 2, false)).toBe('10.5');
    expect(sanitizeMoneyInput('-10.5', 2, true)).toBe('-10.5');
    expect(sanitizeMoneyInput('10-5', 2, true)).toBe('105');
  });

  it('drops a trailing point on blur, never pads', () => {
    expect(finishMoneyInput('12.')).toBe('12');
    expect(finishMoneyInput('12.5')).toBe('12.5');
  });
});

describe('MoneyInput', () => {
  it('is labelled by its field, shows the symbol and cleans typing', async () => {
    const user = userEvent.setup();
    render(CatalogHarness);
    const price = screen.getByLabelText('Price');
    expect(price).toHaveAttribute('inputmode', 'decimal');
    expect(price.parentElement?.querySelector('[data-money-symbol]')).toHaveTextContent('₹');
    await user.type(price, '1,234.567');
    expect(price).toHaveValue('1234.56');
    expect(screen.getByTestId('price')).toHaveTextContent('1234.56');
    expect(screen.getByRole('textbox', { name: 'Bulk price (INR)' })).toBeInTheDocument();
    await expectAccessible();
  });

  it('trims a trailing point on blur', async () => {
    const user = userEvent.setup();
    render(CatalogHarness);
    const price = screen.getByLabelText('Price');
    await user.type(price, '45.');
    await user.tab();
    expect(screen.getByTestId('price')).toHaveTextContent(/^45$/);
  });

  it('uses whole numbers for a 0-digit currency', async () => {
    const user = userEvent.setup();
    render(CatalogHarness, { props: { currency: 'JPY' } });
    const price = screen.getByLabelText('Price');
    expect(price).toHaveAttribute('inputmode', 'numeric');
    await user.type(price, '15.5');
    expect(price).toHaveValue('155');
  });
});

describe('Table (row navigation)', () => {
  it('has one tab stop, arrows between rows, Enter opens the row', async () => {
    const onOpen = vi.fn();
    render(CatalogHarness, { props: { onOpen } });
    await tick();
    const table = screen.getByRole('table', { name: 'Items' });
    const rows = within(table).getAllByRole('row').slice(1);
    expect(rows.map((r) => r.tabIndex)).toEqual([0, -1, -1]);
    expect(within(table).getAllByRole('columnheader')[2]).toHaveClass('text-right', 'tabular-nums');

    rows[0]!.focus();
    await userEvent.keyboard('{ArrowDown}');
    expect(rows[1]).toHaveFocus();
    expect(rows.map((r) => r.tabIndex)).toEqual([-1, 0, -1]);
    await userEvent.keyboard('{End}');
    expect(rows[2]).toHaveFocus();
    await userEvent.keyboard('{ArrowDown}');
    expect(rows[2]).toHaveFocus();
    await userEvent.keyboard('{Home}');
    expect(rows[0]).toHaveFocus();
    await userEvent.keyboard('{Enter}');
    expect(onOpen).toHaveBeenCalledWith('idli');
    await expectAccessible();
  });

  it("leaves keys inside a row's own controls alone", async () => {
    render(CatalogHarness);
    await tick();
    const toggle = screen.getByRole('switch', { name: 'Idli available' });
    toggle.focus();
    await userEvent.keyboard('{ArrowDown}');
    expect(toggle).toHaveFocus();
  });
});

describe('ReorderList', () => {
  const status = () => document.querySelector('[data-reorder-status]');
  const order = (onReorder: ReturnType<typeof vi.fn>) =>
    onReorder.mock.calls.at(-1)?.[0] as string[] | undefined;

  it('picks up, moves and drops with the keyboard, announcing each step', async () => {
    const onReorder = vi.fn();
    render(CatalogHarness, { props: { onReorder } });
    const list = screen.getByRole('list', { name: 'Categories' });
    const handle = within(list).getByRole('button', { name: 'Move Starters' });
    expect(handle).toHaveAccessibleDescription(/Press space to pick up/);
    handle.focus();
    await userEvent.keyboard(' ');
    expect(handle).toHaveAttribute('aria-pressed', 'true');
    expect(status()).toHaveTextContent('Picked up Starters. Position 1 of 3.');
    await userEvent.keyboard('{ArrowDown}');
    expect(order(onReorder)).toEqual(['mains', 'starters', 'desserts']);
    expect(status()).toHaveTextContent('Starters moved to position 2 of 3.');
    await tick();
    expect(within(list).getByRole('button', { name: 'Move Starters' })).toHaveFocus();
    await userEvent.keyboard(' ');
    expect(status()).toHaveTextContent('Starters dropped at position 2 of 3.');
    expect(
      within(list)
        .getAllByRole('listitem')
        .map((li) => li.textContent?.trim()),
    ).toEqual(['Mains', 'Starters', 'Desserts']);
    await expectAccessible();
  });

  it('Escape restores the original order', async () => {
    const onReorder = vi.fn();
    render(CatalogHarness, { props: { onReorder } });
    const handle = screen.getByRole('button', { name: 'Move Starters' });
    handle.focus();
    await userEvent.keyboard(' ');
    await userEvent.keyboard('{ArrowDown}');
    await tick();
    await userEvent.keyboard('{ArrowDown}');
    expect(order(onReorder)).toEqual(['mains', 'desserts', 'starters']);
    await tick();
    await userEvent.keyboard('{Escape}');
    expect(order(onReorder)).toEqual(['starters', 'mains', 'desserts']);
    expect(status()).toHaveTextContent('Reorder cancelled.');
  });

  it('Alt+Arrow moves without picking up', async () => {
    const onReorder = vi.fn();
    render(CatalogHarness, { props: { onReorder } });
    const handle = screen.getByRole('button', { name: 'Move Desserts' });
    handle.focus();
    await userEvent.keyboard('{Alt>}{ArrowUp}{/Alt}');
    expect(order(onReorder)).toEqual(['starters', 'desserts', 'mains']);
    expect(handle).toHaveAttribute('aria-pressed', 'false');
    // A plain arrow without picking up does nothing.
    onReorder.mockClear();
    await tick();
    await userEvent.keyboard('{ArrowUp}');
    expect(onReorder).not.toHaveBeenCalled();
  });
});

describe('MoneyInput decimals', () => {
  it('takes a 4 dp supplier price when decimals is set, the currency digits otherwise', async () => {
    const { MoneyInput } = await import('../src');
    const user = userEvent.setup();
    render(MoneyInput, { props: { currency: 'INR', decimals: 4, 'aria-label': 'Price per g' } });
    const box = screen.getByRole('textbox', { name: /Price per g/ });
    await user.type(box, '0.04257');
    expect(box).toHaveValue('0.0425');
  });
});
