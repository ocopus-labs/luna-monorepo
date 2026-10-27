import { fireEvent, render, screen } from '@testing-library/svelte';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import TillHarness from './fixtures/TillHarness.svelte';
import OptionGroup from '../src/option-group/OptionGroup.svelte';
import { expectAccessible } from './axe';

describe('till primitives', () => {
  it('renders the rail, tiles, tenders, options, keypad and tables accessibly', async () => {
    render(TillHarness);
    expect(screen.getByRole('navigation', { name: 'Till' })).toBeInTheDocument();
    expect(screen.getByRole('group', { name: 'Cash received keypad' })).toBeInTheDocument();
    await expectAccessible();
  });

  it('CategoryChip: the name and count are its text; selection is a tint, not an outline', async () => {
    render(TillHarness);
    const all = screen.getByRole('tab', { name: /^All\s*58 items$/ });
    const mains = screen.getByRole('tab', { name: /^Mains\s*1 item$/ });
    expect(all).toHaveAttribute('aria-selected', 'true');
    expect(all.className).toContain('bg-accent');
    expect(mains.className).toContain('bg-card');
    await userEvent.click(mains);
    expect(mains).toHaveAttribute('aria-selected', 'true');
    expect(mains.className).toContain('bg-accent');
    expect(screen.getByRole('tab', { name: /^Drinks\s*16$/ }).className).toContain('rounded-full');
  });

  it('TillRail: names the badge and runs the item', async () => {
    const onRail = vi.fn();
    render(TillHarness, { props: { onRail } });
    await userEvent.click(screen.getByRole('button', { name: 'Open orders, 3' }));
    expect(onRail).toHaveBeenCalledWith('open');
    expect(screen.getByRole('button', { name: 'Till' })).toHaveAttribute('aria-current', 'page');
  });

  it('ItemTile: the name is its text; count inside; long press does not add', async () => {
    const onAdd = vi.fn();
    const onLong = vi.fn();
    render(TillHarness, { props: { onAdd, onLong } });
    const chai = screen.getByRole('button', { name: /^Masala chai ₹40.00\s*\(2 on the order\)$/ });
    await userEvent.click(chai);
    expect(onAdd).toHaveBeenCalledWith('chai');
    vi.useFakeTimers();
    await fireEvent.pointerDown(chai, { button: 0 });
    vi.advanceTimersByTime(520);
    await fireEvent.pointerUp(chai);
    await fireEvent.click(chai);
    vi.useRealTimers();
    expect(onLong).toHaveBeenCalledOnce();
    expect(onAdd).toHaveBeenCalledTimes(1);
    expect(screen.getByRole('button', { name: 'Chicken 65 Sold out' })).toHaveAttribute(
      'aria-disabled',
      'true',
    );
  });

  it('TenderTiles: a radio group; arrows choose, disabled is skipped', async () => {
    render(TillHarness);
    const cash = screen.getByRole('radio', { name: 'Cash' });
    expect(cash).toHaveAttribute('aria-checked', 'true');
    cash.focus();
    await userEvent.keyboard('{ArrowRight}');
    expect(screen.getByTestId('tender')).toHaveTextContent('upi');
    expect(screen.getByRole('radio', { name: 'Split' })).toBeDisabled();
  });

  it('OptionGroup: single picks one; multi toggles; an option off is disabled', async () => {
    render(TillHarness);
    await userEvent.click(screen.getByRole('radio', { name: 'Large, +₹40' }));
    await userEvent.click(screen.getByRole('button', { name: 'Mint' }));
    expect(screen.getByRole('button', { name: 'Mint' })).toHaveAttribute('aria-pressed', 'true');
    expect(screen.getByRole('button', { name: 'Garlic, Not today' })).toBeDisabled();
    expect(screen.getByTestId('opts')).toHaveTextContent('large|mint');
  });

  it('Keypad emits keys; TableTile says its status in words', async () => {
    const onKey = vi.fn();
    render(TillHarness, { props: { onKey } });
    await userEvent.click(screen.getByRole('button', { name: '5' }));
    await userEvent.click(screen.getByRole('button', { name: '00' }));
    await userEvent.click(screen.getByRole('button', { name: 'Delete last digit' }));
    expect(onKey.mock.calls.map((c) => c[0])).toEqual(['5', '00', 'back']);
    expect(
      screen.getByRole('button', { name: /^T3\W+Occupied\W+₹1,240.00\s*Seated 18 min$/ }),
    ).toBeEnabled();
    expect(
      screen.getByRole('button', { name: /^P2\W+Unavailable\W+Out of service$/ }),
    ).toBeDisabled();
  });

  it('OptionGroup warning tone: an out option stays pickable but looks different', async () => {
    const onChange = vi.fn();
    render(OptionGroup, {
      props: {
        mode: 'single',
        'aria-label': 'Variant',
        value: '',
        onChange,
        options: [
          { value: 'm', label: 'M / Black', detail: '₹1,299.00' },
          { value: 'l', label: 'L / Black', detail: 'Out · ₹1,299.00', tone: 'warning' },
        ],
      },
    });
    const out = screen.getByRole('radio', { name: 'L / Black, Out · ₹1,299.00' });
    const ok = screen.getByRole('radio', { name: 'M / Black, ₹1,299.00' });
    expect(out).toBeEnabled();
    expect(out.className).toContain('border-dashed');
    expect(ok.className).not.toContain('border-dashed');
    await userEvent.click(out);
    expect(onChange).toHaveBeenCalledWith('l');
    await expectAccessible();
  });

  it('OptionGroup swatches: the colour is drawn, the label is the radio name', async () => {
    const onChange = vi.fn();
    render(OptionGroup, {
      props: {
        mode: 'single',
        size: 'round',
        'aria-label': 'Colour',
        value: 'chart-1',
        onChange,
        options: [
          { value: 'chart-1', label: 'Lime', swatch: 'bg-chart-1' },
          { value: 'chart-3', label: 'Blue', swatch: 'bg-chart-3' },
        ],
      },
    });
    expect(screen.getByRole('radio', { name: 'Lime' })).toHaveAttribute('aria-checked', 'true');
    await userEvent.click(screen.getByRole('radio', { name: 'Blue' }));
    expect(onChange).toHaveBeenCalledWith('chart-3');
    await expectAccessible();
  });
});
