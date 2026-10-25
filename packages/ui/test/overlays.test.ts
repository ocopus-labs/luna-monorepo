import { fireEvent, render, screen, waitFor, within } from '@testing-library/svelte';
import userEvent from '@testing-library/user-event';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import OverlayHarness from './fixtures/OverlayHarness.svelte';
import RadioMenuHarness from './fixtures/RadioMenuHarness.svelte';
import DrawerHarness from './fixtures/DrawerHarness.svelte';
import { expectAccessible } from './axe';

describe('Dialog', () => {
  it('opens labelled, closes on Escape and returns focus to the trigger', async () => {
    const user = userEvent.setup();
    render(OverlayHarness);
    const trigger = screen.getByRole('button', { name: 'Open dialog' });
    await user.click(trigger);
    const dialog = await screen.findByRole('dialog', { name: 'Delete item' });
    expect(dialog).toHaveAccessibleDescription("This can't be undone.");
    expect(screen.getByRole('button', { name: 'Close' })).toBeInTheDocument();
    await expectAccessible();
    await user.keyboard('{Escape}');
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    await waitFor(() => expect(trigger).toHaveFocus());
  });
});

describe('Dialog as a drawer (phones and tablets)', () => {
  async function swipe(handle: Element, dy: number) {
    await fireEvent.pointerDown(handle, {
      pointerId: 1,
      clientY: 100,
      button: 0,
      pointerType: 'touch',
    });
    await fireEvent.pointerMove(handle, { pointerId: 1, clientY: 100 + dy, pointerType: 'touch' });
    await fireEvent.pointerUp(handle, { pointerId: 1, clientY: 100 + dy, pointerType: 'touch' });
  }

  it('is one surface that switches by CSS and never scrolls sideways', async () => {
    const user = userEvent.setup();
    render(DrawerHarness);
    await user.click(screen.getByRole('button', { name: 'Open payment' }));
    const dialog = await screen.findByRole('dialog', { name: 'Take payment' });
    expect(dialog).toHaveAttribute('data-slot', 'dialog-content');
    // One shrinkable column, wrapping text, and the overflow-x guard (both modes).
    expect(dialog).toHaveClass('grid-cols-[minmax(0,1fr)]', 'wrap-break-word', 'overflow-x-hidden');
    // Centred by default, a bottom drawer under the `drawer` media rule.
    expect(dialog).toHaveClass(
      'top-1/2',
      'drawer:bottom-0',
      'drawer:max-h-[90dvh]',
      'drawer:rounded-t-2xl',
    );
    const handle = dialog.querySelector('[data-drawer-handle]');
    expect(handle).toHaveAttribute('aria-hidden', 'true');
    expect(handle).toHaveClass('hidden', 'drawer:flex');
    const footer = within(dialog).getByRole('button', { name: 'Record ₹780.00' }).parentElement;
    expect(footer).toHaveClass('dialog-drawer:sticky', 'dialog-drawer:bottom-0', 'sm:flex-wrap');
    expect(screen.getByRole('button', { name: 'Close' })).toHaveClass('size-11');
    await expectAccessible();
  });

  it('closes on a swipe down the handle and returns focus', async () => {
    const onOpenChange = vi.fn();
    const user = userEvent.setup();
    render(DrawerHarness, { props: { onOpenChange } });
    const trigger = screen.getByRole('button', { name: 'Open payment' });
    await user.click(trigger);
    const dialog = await screen.findByRole('dialog', { name: 'Take payment' });
    await swipe(dialog.querySelector('[data-drawer-handle]')!, 160);
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(onOpenChange).toHaveBeenCalledWith(false);
  });

  it('springs back instead of closing when the dialog ignores outside taps and Escape', async () => {
    const user = userEvent.setup();
    render(DrawerHarness, { props: { behavior: 'ignore' } });
    await user.click(screen.getByRole('button', { name: 'Open payment' }));
    const dialog = await screen.findByRole('dialog', { name: 'Take payment' });
    await swipe(dialog.querySelector('[data-drawer-handle]')!, 400);
    await new Promise((r) => setTimeout(r, 50));
    expect(screen.getByRole('dialog', { name: 'Take payment' })).toBeInTheDocument();
    expect(dialog.style.translate).toBe('');
  });

  it('keeps a dialog open when its caller cancels outside taps', async () => {
    const user = userEvent.setup();
    render(DrawerHarness, { props: { blockOutside: true } });
    await user.click(screen.getByRole('button', { name: 'Open payment' }));
    const dialog = await screen.findByRole('dialog', { name: 'Take payment' });
    await swipe(dialog.querySelector('[data-drawer-handle]')!, 400);
    await new Promise((r) => setTimeout(r, 50));
    expect(screen.getByRole('dialog', { name: 'Take payment' })).toBeInTheDocument();
  });

  it('gives ConfirmDialog the same surface, without a swipe handle', async () => {
    const user = userEvent.setup();
    render(DrawerHarness);
    await user.click(screen.getByRole('button', { name: 'Delete table' }));
    const alert = await screen.findByRole('alertdialog', {
      name: 'Delete Garden pavilion table by the fountain?',
    });
    expect(alert).toHaveAttribute('data-slot', 'dialog-content');
    expect(alert).toHaveClass('grid-cols-[minmax(0,1fr)]', 'drawer:bottom-0', 'max-w-md');
    expect(alert.querySelector('[data-drawer-handle]')).toBeNull();
    await expectAccessible();
  });
});

describe('Sheet', () => {
  it('opens as a labelled dialog with a close button', async () => {
    const user = userEvent.setup();
    render(OverlayHarness);
    await user.click(screen.getByRole('button', { name: 'Open sheet' }));
    const sheet = await screen.findByRole('dialog', { name: 'Menu' });
    expect(sheet).toHaveClass('bottom-0');
    await expectAccessible();
    await user.click(screen.getByRole('button', { name: 'Close' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  });
});

describe('Modal scrim (dims the page in light and dark)', () => {
  /** The full-screen layer Bits UI renders behind a modal surface. */
  const scrims = () =>
    Array.from(document.querySelectorAll<HTMLElement>('.fixed.inset-0.z-50')).filter(
      (el) => !el.matches('[role="dialog"], [role="alertdialog"]'),
    );

  async function expectScrim(open: () => Promise<void>) {
    await open();
    await waitFor(() => expect(scrims().length).toBeGreaterThan(0));
    for (const el of scrims()) {
      expect(el).toHaveClass('bg-scrim');
      // `foreground/40` is near-white in dark mode: it lightened the page.
      expect(el.className).not.toMatch(/bg-foreground\//);
    }
  }

  it.each([
    ['Dialog', () => render(OverlayHarness), 'Open dialog'],
    ['Sheet', () => render(OverlayHarness), 'Open sheet'],
    ['ConfirmDialog', () => render(DrawerHarness), 'Delete table'],
  ] as const)('%s uses the scrim token', async (_name, mount, trigger) => {
    const user = userEvent.setup();
    mount();
    await expectScrim(() => user.click(screen.getByRole('button', { name: trigger })));
  });

  it('the token is near-black and translucent in both themes', () => {
    const css = readFileSync(resolve(__dirname, '../src/styles.css'), 'utf8');
    const block = (selector: string) => {
      const start = css.indexOf(`\n${selector} {`);
      expect(start).toBeGreaterThanOrEqual(0);
      return css.slice(start, css.indexOf('\n}', start));
    };
    for (const selector of [':root', '.dark']) {
      const m = /--scrim:\s*oklch\(([\d.]+) [\d.]+ [\d.]+ \/ ([\d.]+)\);/.exec(block(selector));
      expect(m, `${selector} defines --scrim`).not.toBeNull();
      const [lightness, alpha] = [Number(m![1]), Number(m![2])];
      expect(lightness).toBeLessThanOrEqual(0.2);
      expect(alpha).toBeGreaterThanOrEqual(0.4);
      expect(alpha).toBeLessThanOrEqual(0.6);
    }
    expect(css).toContain('--color-scrim: var(--scrim);');
  });
});

describe('DropdownMenu', () => {
  it('opens a menu of 44 px items and selects an item', async () => {
    const onSelect = vi.fn();
    const user = userEvent.setup();
    render(OverlayHarness, { props: { onSelect } });
    // Bits UI opens menus on pointerdown (and on Enter/Space/ArrowDown from a real keyboard).
    await user.pointer({
      keys: '[MouseLeft>]',
      target: screen.getByRole('button', { name: 'Account' }),
    });
    // jsdom has no layout, so Floating UI leaves the positioner `visibility: hidden`.
    const menu = await screen.findByRole('menu', { hidden: true });
    const items = within(menu).getAllByRole('menuitem', { hidden: true });
    expect(items.map((i) => i.textContent?.trim())).toEqual(['Settings', 'Sign out']);
    for (const item of items) expect(item).toHaveClass('min-h-11');
    await expectAccessible(menu);
    await user.click(items[1]!);
    expect(onSelect).toHaveBeenCalledWith('sign-out');
  });
});

describe('DropdownMenu radio items', () => {
  it('marks the chosen item with aria-checked and reports a new choice', async () => {
    const onChange = vi.fn();
    const user = userEvent.setup();
    render(RadioMenuHarness, { props: { onChange } });
    await user.pointer({
      keys: '[MouseLeft>]',
      target: screen.getByRole('button', { name: 'Salesperson' }),
    });
    const menu = await screen.findByRole('menu', { hidden: true });
    const items = within(menu).getAllByRole('menuitemradio', { hidden: true });
    expect(items.map((i) => i.textContent?.trim())).toEqual(['No salesperson', 'Priya', 'Arun']);
    expect(items.map((i) => i.getAttribute('aria-checked'))).toEqual(['false', 'true', 'false']);
    for (const item of items) expect(item).toHaveClass('min-h-11');
    await expectAccessible(menu);
    await user.click(items[2]!);
    expect(onChange).toHaveBeenCalledWith('arun');
  });
});

describe('Tooltip', () => {
  it('wraps a labelled trigger and stays accessible', async () => {
    render(OverlayHarness);
    const trigger = screen.getByRole('button', { name: 'Notifications' });
    expect(trigger).toHaveAttribute('data-state', 'closed');
    await expectAccessible();
  });
});
