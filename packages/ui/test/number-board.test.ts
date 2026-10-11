import { render, screen, within } from '@testing-library/svelte';
import { describe, expect, it } from 'vitest';
import NumberBoard from '../src/number-board/NumberBoard.svelte';
import { expectAccessible } from './axe';

// The order board's columns (public-display-tracking-brief §4.1): numbers
// only, the ready takeover band, empty columns, stale dimming, and the
// portrait / stacked layouts for counter-top TVs and phones.
describe('NumberBoard', () => {
  const preparing = [
    { id: '1', label: '42' },
    { id: '2', label: '43' },
  ];
  const ready = [{ id: '3', label: '41', fresh: true }];

  it('labels its columns and is accessible', async () => {
    render(NumberBoard, { props: { preparing, ready, scale: 'kiosk' } });
    expect(
      within(screen.getByRole('region', { name: 'Ready' })).getByText('41'),
    ).toBeInTheDocument();
    expect(
      within(screen.getByRole('region', { name: 'Preparing' })).getByText('43'),
    ).toBeInTheDocument();
    // Two columns unless the staff board asks for Picked up.
    expect(screen.queryByRole('region', { name: 'Picked up' })).toBeNull();
    await expectAccessible();
  });

  it('shows the ready takeover inside the Ready region (announced politely)', () => {
    render(NumberBoard, { props: { preparing, ready, callout: '41' } });
    const region = screen.getByRole('region', { name: 'Ready' });
    expect(region).toHaveAttribute('aria-live', 'polite');
    const band = region.querySelector('[data-board-callout]');
    expect(band).not.toBeNull();
    expect(band).toHaveAttribute('aria-hidden', 'true');
    expect(band?.textContent?.replace(/\s+/g, ' ').trim()).toBe('Ready 41');
  });

  it('says so when a column is empty', () => {
    render(NumberBoard, {
      props: {
        preparing: [],
        ready: [],
        emptyPreparing: 'Nothing preparing',
        emptyReady: 'Nothing ready yet',
      },
    });
    expect(
      within(screen.getByRole('region', { name: 'Preparing' })).getByText('Nothing preparing'),
    ).toBeInTheDocument();
    expect(
      within(screen.getByRole('region', { name: 'Ready' })).getByText('Nothing ready yet'),
    ).toBeInTheDocument();
  });

  it('dims stale numbers: 75 % on light, 60 % on dark (both keep 3:1)', () => {
    render(NumberBoard, { props: { preparing, ready, dimmed: true } });
    for (const list of screen.getAllByRole('list')) {
      expect(list).toHaveClass('opacity-75', 'dark:opacity-60');
      expect(list).not.toHaveClass('opacity-40');
      expect(list).not.toHaveClass('opacity-60');
    }
  });

  it('a callout fades the Ready list fully, even when dimmed', () => {
    render(NumberBoard, { props: { preparing, ready, dimmed: true, callout: ready[0]!.label } });
    const list = screen.getByRole('region', { name: 'Ready' }).querySelector('ul')!;
    expect(list).toHaveClass('opacity-15');
    expect(list).not.toHaveClass('dark:opacity-60');
  });

  it('puts Ready first when stacked or portrait, and drops Picked up there', () => {
    for (const orientation of ['stacked', 'portrait'] as const) {
      const { unmount } = render(NumberBoard, {
        props: { preparing, ready, pickedUp: [{ id: '9', label: '7' }], orientation },
      });
      expect(screen.getByRole('region', { name: 'Ready' })).toHaveClass('order-1');
      expect(screen.getByRole('region', { name: 'Preparing' })).toHaveClass('order-2');
      expect(screen.queryByRole('region', { name: 'Picked up' })).toBeNull();
      unmount();
    }
  });

  it('marks a fresh number for the pulse (a static ring under reduced motion)', () => {
    render(NumberBoard, { props: { preparing, ready } });
    expect(screen.getByText('41')).toHaveClass('animate-ticket-in', 'motion-reduce:ring-primary');
    expect(screen.getByText('42')).not.toHaveClass('animate-ticket-in');
  });
});
