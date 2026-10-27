import { render, screen, within } from '@testing-library/svelte';
import userEvent from '@testing-library/user-event';
import { flushSync } from 'svelte';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { BottomNav, Toaster, toast } from '../src';
import LayoutHarness from './fixtures/LayoutHarness.svelte';
import { expectAccessible } from './axe';

describe('Sidebar, Card, Badge, StatusBadge, Skeleton, EmptyState, ErrorState', () => {
  it('renders an accessible shell', async () => {
    render(LayoutHarness);
    const nav = screen.getByRole('navigation', { name: 'Main' });
    expect(within(nav).getByRole('link', { name: 'Dashboard' })).toHaveAttribute(
      'aria-current',
      'page',
    );
    expect(within(nav).getByRole('link', { name: /Orders/ })).toHaveAccessibleName(
      'Orders 3 awaiting approval',
    );
    expect(within(nav).getByRole('link', { name: /Kitchen display/ })).toHaveTextContent(
      '(Upgrade required)',
    );
    expect(screen.getByRole('list', { name: 'Operations' })).toBeInTheDocument();
    for (const link of within(nav).getAllByRole('link')) expect(link).toHaveClass('min-h-11');
    expect(screen.getByText('Paid')).toBeInTheDocument();
    expect(document.querySelector('[data-skeleton]')).toHaveAttribute('aria-hidden', 'true');
    expect(screen.getByRole('heading', { name: 'No orders yet' })).toBeInTheDocument();
    const start = screen
      .getByRole('heading', { name: 'No categories yet' })
      .closest('[data-align]');
    expect(start).toHaveAttribute('data-align', 'start');
    expect(start).toHaveClass('text-left');
    expect(start).not.toHaveClass('border-dashed');
    await expectAccessible();
  });

  it('error state offers Retry and is announced', async () => {
    const onRetry = vi.fn();
    render(LayoutHarness, { props: { onRetry } });
    const alert = screen.getByRole('alert');
    expect(alert).toHaveTextContent("Can't reach the server.");
    await userEvent.click(within(alert).getByRole('button', { name: 'Retry' }));
    expect(onRetry).toHaveBeenCalledOnce();
  });
});

describe('BottomNav (FND-FR-118)', () => {
  const items = [
    { href: '/x/dashboard', label: 'Dashboard', icon: 'dashboard' as const, active: true },
    { href: '/x/orders', label: 'Orders', icon: 'orders' as const },
    { href: '/x/pos', label: 'POS' },
    { href: '/x/tables', label: 'Tables' },
  ];

  it('renders at most three slots plus More, with 44 px+ targets', async () => {
    const onMore = vi.fn();
    render(BottomNav, { props: { items, onMore } });
    const nav = screen.getByRole('navigation', { name: 'Primary' });
    const entries = within(nav).getAllByRole('listitem');
    expect(entries).toHaveLength(4);
    expect(within(nav).queryByRole('link', { name: 'Tables' })).toBeNull();
    expect(within(nav).getByRole('link', { name: 'Dashboard' })).toHaveAttribute(
      'aria-current',
      'page',
    );
    const more = within(nav).getByRole('button', { name: 'More' });
    expect(more).toHaveAttribute('aria-haspopup', 'dialog');
    expect(more).toHaveClass('min-h-14');
    await userEvent.click(more);
    expect(onMore).toHaveBeenCalledOnce();
    await expectAccessible();
  });
});

describe('Toast', () => {
  afterEach(() => toast.clear());

  it('announces info politely and errors assertively, and dismisses', async () => {
    render(Toaster);
    flushSync(() => {
      toast.success('Saved');
      toast.error('Payment failed', { description: 'The gateway declined it.' });
    });
    const region = screen.getByRole('region', { name: 'Notifications' });
    const [polite, assertive] = within(region).getAllByRole('list');
    expect(polite).toHaveAttribute('aria-live', 'polite');
    expect(polite).toHaveTextContent('Saved');
    expect(assertive).toHaveAttribute('aria-live', 'assertive');
    expect(assertive).toHaveTextContent('Payment failed');
    await expectAccessible();
    await userEvent.click(within(polite!).getByRole('button', { name: 'Dismiss' }));
    expect(region).not.toHaveTextContent('Saved');
  });

  it('a decision toast: a Reload button, a named close that reports dismissal, top on every screen (QA ONB-8)', async () => {
    const onClick = vi.fn();
    const onDismiss = vi.fn();
    render(Toaster);
    flushSync(() => {
      toast.info('New version available', {
        duration: 0,
        action: { label: 'Reload', onClick, style: 'button' },
        dismissLabel: 'Later',
        onDismiss,
        placement: 'top',
      });
    });
    const region = screen.getByRole('region', { name: 'Notifications' });
    // Top on phones and top-right on desktop: clear of every bottom action bar.
    expect(region.className).toContain('md:top-4');
    expect(region.className).toContain('md:bottom-auto');
    expect(region.className).not.toContain('md:bottom-4');
    await expectAccessible();
    await userEvent.click(within(region).getByRole('button', { name: 'Later' }));
    expect(onDismiss).toHaveBeenCalledOnce();
    expect(onClick).not.toHaveBeenCalled();
    expect(region).not.toHaveTextContent('New version available');
    expect(region.className).not.toContain('md:top-4');
    expect(region.className).toContain('md:bottom-4');

    flushSync(() => {
      toast.info('New version available', {
        duration: 0,
        action: { label: 'Reload', onClick, style: 'button' },
        onDismiss,
      });
    });
    await userEvent.click(within(region).getByRole('button', { name: 'Reload' }));
    expect(onClick).toHaveBeenCalledOnce();
    expect(onDismiss).toHaveBeenCalledOnce();
  });

  it('expires after its duration', () => {
    vi.useFakeTimers();
    render(Toaster);
    flushSync(() => toast.info('Heads up', { duration: 1000 }));
    expect(screen.getByText('Heads up')).toBeInTheDocument();
    vi.advanceTimersByTime(1000);
    flushSync();
    expect(screen.queryByText('Heads up')).toBeNull();
    vi.useRealTimers();
  });
});
