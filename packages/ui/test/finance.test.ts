import { render, screen, within } from '@testing-library/svelte';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import FinanceHarness from './fixtures/FinanceHarness.svelte';
import DateStepper from '../src/date-stepper/DateStepper.svelte';
import { expectAccessible } from './axe';

describe('finance components (finance-brief §6)', () => {
  it('renders accessibly: strip, stepper, stacked bar, ledger, counter', async () => {
    render(FinanceHarness);
    const strip = screen.getByRole('region', { name: 'Payments, Today, 8 Oct' });
    expect(within(strip).getByText('₹48,250.00')).toBeInTheDocument();
    // A failed figure is "—", never a zero.
    expect(within(strip).getByText('—')).toBeInTheDocument();
    await expectAccessible();
  });

  it('FigureStrip loading draws skeletons, not values', () => {
    render(FinanceHarness, { props: { loading: true } });
    const strip = screen.getByRole('region', { name: 'Payments, Today, 8 Oct' });
    expect(within(strip).queryByText('₹48,250.00')).toBeNull();
    expect(strip.querySelectorAll('[data-skeleton]').length).toBeGreaterThan(3);
  });

  it('StackedBar has a text equivalent that says pending in words', () => {
    render(FinanceHarness);
    const figure = screen.getByRole('figure', { name: 'Payments by method' });
    expect(within(figure).getByText('Cash: ₹60.00, 60%')).toBeInTheDocument();
    expect(within(figure).getByText('Self-reports: ₹5.00, 5%, pending')).toBeInTheDocument();
  });

  it('BarList states every value and share in text', () => {
    render(FinanceHarness);
    const list = screen.getByRole('list', { name: 'Spend by category' });
    expect(within(list).getByText('₹700.00')).toBeInTheDocument();
    expect(within(list).getByText('70%')).toBeInTheDocument();
  });

  it('BarList shows a photo or the initial per row when items carry images', () => {
    render(FinanceHarness);
    const list = screen.getByRole('list', { name: 'Top items' });
    const thumbs = list.querySelectorAll('[data-thumb]');
    expect(thumbs).toHaveLength(2);
    expect(thumbs[0].querySelector('img')).toHaveAttribute('src', '/dosa.jpg');
    expect(thumbs[1]).toHaveTextContent('L');
    // Lists without images keep the tone swatch and no thumbnails.
    const spend = screen.getByRole('list', { name: 'Spend by category' });
    expect(spend.querySelectorAll('[data-thumb]')).toHaveLength(0);
  });

  it('BarChart carries its values in a table, pending said in words', () => {
    render(FinanceHarness);
    const table = screen.getByRole('table', { name: 'Spend by month' });
    expect(within(table).getByRole('rowheader', { name: 'September 2026' })).toBeInTheDocument();
    expect(within(table).getByRole('columnheader', { name: 'Pending' })).toBeInTheDocument();
    expect(within(table).getByText('₹900.00')).toBeInTheDocument();
  });

  it('StatusTimeline lists steps in order with the decision in words', () => {
    render(FinanceHarness);
    const steps = within(screen.getByRole('list', { name: 'Status history' })).getAllByRole(
      'listitem',
    );
    expect(steps).toHaveLength(2);
    expect(steps[1]).toHaveTextContent('Rejected: duplicate bill');
  });

  it('LedgerTable rules the total and keeps rows in a table', () => {
    render(FinanceHarness);
    const table = screen.getByRole('table', { name: 'Reconciliation' });
    expect(
      within(table).getByRole('rowheader', { name: 'Expected in drawer' }),
    ).toBeInTheDocument();
    expect(within(table).getByText('−₹600.00')).toBeInTheDocument();
  });

  it('LedgerTable with columns shows headings and a running balance, no total', () => {
    render(FinanceHarness);
    const table = screen.getByRole('table', { name: 'Points history' });
    expect(within(table).getByRole('columnheader', { name: 'Balance' })).toBeInTheDocument();
    expect(within(table).queryByRole('columnheader', { name: 'Count' })).not.toBeInTheDocument();
    const row = within(table).getByRole('row', { name: /Redeemed · Order 1050/ });
    expect(within(row).getByText('−200 pts')).toBeInTheDocument();
    expect(within(row).getByText('1,050 pts')).toBeInTheDocument();
    expect(table.querySelector('tfoot')).toBeNull();
  });

  it('PeriodStepper reports steps and presets; next is disabled at today', async () => {
    const onPrev = vi.fn();
    const onPreset = vi.fn();
    const user = userEvent.setup();
    render(FinanceHarness, { props: { onPrev, onPreset } });
    await user.click(screen.getByRole('button', { name: 'Previous period' }));
    expect(onPrev).toHaveBeenCalledOnce();
    expect(screen.getByRole('button', { name: 'Next period' })).toBeDisabled();
    await user.click(screen.getByRole('button', { name: /Today, 8 Oct/ }));
    const dialog = await screen.findByRole('dialog', { hidden: true });
    await user.click(within(dialog).getByText('Yesterday').closest('button')!);
    expect(onPreset).toHaveBeenCalledWith('yesterday');
  });

  it('PeriodStepper refuses a reversed custom range', async () => {
    const onCustom = vi.fn();
    const user = userEvent.setup();
    render(FinanceHarness, { props: { onCustom } });
    await user.click(screen.getByRole('button', { name: /Today, 8 Oct/ }));
    const dialog = await screen.findByRole('dialog', { hidden: true });
    const [from] = Array.from(dialog.querySelectorAll('input'));
    await user.clear(from!);
    await user.type(from!, '2026-10-09');
    await user.click(within(dialog).getByText('Apply').closest('button')!);
    expect(onCustom).not.toHaveBeenCalled();
    expect(dialog).toHaveTextContent(/on or before|can’t be in the future/);
  });

  it('DenominationCounter: −/+, typing and arrow keys, never below 0', async () => {
    render(FinanceHarness);
    const counts = () => JSON.parse(screen.getByTestId('counts').textContent ?? '{}');
    await userEvent.click(screen.getByRole('button', { name: 'One more ₹500 notes' }));
    expect(counts().note_500).toBe(3);
    const field = screen.getByRole('textbox', { name: 'Number of ₹100 notes' });
    await userEvent.type(field, '12');
    expect(counts().note_100).toBe(12);
    await userEvent.type(field, '{ArrowDown}');
    expect(counts().note_100).toBe(11);
    expect(screen.getByRole('button', { name: 'One fewer ₹5 coins' })).toBeDisabled();
    for (const b of screen.getAllByRole('button', { name: /One (more|fewer)/ })) {
      expect(b.className).toMatch(/size-12|h-12/);
    }
  });

  it('DateStepper: next is disabled at max (finance: today)', async () => {
    const onchange = vi.fn();
    render(DateStepper, {
      props: {
        value: '2026-10-08',
        today: '2026-10-08',
        max: '2026-10-08',
        format: (k: string) => k,
        onchange,
      },
    });
    expect(screen.getByRole('button', { name: 'Next day' })).toBeDisabled();
    await userEvent.click(screen.getByRole('button', { name: 'Previous day' }));
    expect(onchange).toHaveBeenCalledWith('2026-10-07');
  });
});
