import { render, screen } from '@testing-library/svelte';
import { describe, expect, it } from 'vitest';
import UsageMeter, { usageHeadline, usageTone } from '../src/assistant/UsageMeter.svelte';
import { expectAccessible } from './axe';

describe('UsageMeter (assistant brief §7.4)', () => {
  it('states the numbers first, then the period and reset', () => {
    render(UsageMeter, {
      props: {
        mode: 'count',
        used: 412,
        limit: 1000,
        periodLabel: '1 Oct – 31 Oct',
        resetsLabel: '1 Nov',
      },
    });
    expect(screen.getByText('412 of 1,000 messages')).toBeInTheDocument();
    expect(screen.getByText('1 Oct – 31 Oct · resets 1 Nov')).toBeInTheDocument();
    expect(screen.getByTestId('usage-meter')).toHaveAttribute('data-tone', 'primary');
  });

  it('warns from 80 % and says "Used up" at 100 %, with the word', () => {
    const { unmount } = render(UsageMeter, { props: { mode: 'count', used: 850, limit: 1000 } });
    expect(screen.getByTestId('usage-meter')).toHaveAttribute('data-tone', 'warning');
    expect(screen.getByText('Running low')).toBeInTheDocument();
    unmount();
    render(UsageMeter, { props: { mode: 'count', used: 1000, limit: 1000 } });
    expect(screen.getByTestId('usage-meter')).toHaveAttribute('data-tone', 'destructive');
    expect(screen.getByText('Used up')).toBeInTheDocument();
  });

  it('shows added messages, a percent-only mode and unlimited', () => {
    const { unmount } = render(UsageMeter, {
      props: { mode: 'count', used: 10, limit: 1200, bonus: 200 },
    });
    expect(screen.getByText('Includes 200 added messages')).toBeInTheDocument();
    unmount();
    const r = render(UsageMeter, { props: { mode: 'percent', percent: 41 } });
    expect(screen.getByText('41% used')).toBeInTheDocument();
    expect(screen.queryByText(/of .* messages/)).toBeNull();
    r.unmount();
    render(UsageMeter, { props: { mode: 'unlimited' } });
    expect(screen.getByText('Unlimited on this plan')).toBeInTheDocument();
    expect(screen.queryByRole('progressbar')).toBeNull();
  });

  it('never shows money', () => {
    const { container } = render(UsageMeter, { props: { mode: 'count', used: 5, limit: 10 } });
    expect(container.textContent).not.toMatch(/₹|INR/);
  });

  it('pure helpers', () => {
    expect(usageTone(null)).toBe('primary');
    expect(usageTone(79)).toBe('primary');
    expect(usageTone(80)).toBe('warning');
    expect(usageTone(100)).toBe('destructive');
    expect(usageHeadline({ mode: 'count', used: 1234, limit: 5000 })).toBe(
      '1,234 of 5,000 messages',
    );
  });

  it('renders accessibly', async () => {
    render(UsageMeter, {
      props: {
        mode: 'count',
        used: 900,
        limit: 1000,
        periodLabel: '1 Oct – 31 Oct',
        resetsLabel: '1 Nov',
      },
    });
    await expectAccessible();
  });
});
