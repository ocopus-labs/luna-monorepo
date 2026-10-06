import { render, screen } from '@testing-library/svelte';
import userEvent from '@testing-library/user-event';
import Bell from '@lucide/svelte/icons/bell';
import { createRawSnippet } from 'svelte';
import { describe, expect, it, vi } from 'vitest';
import { Button, IconButton, Spinner } from '../src';
import { buttonVariants } from '../src/button/variants';
import { expectAccessible } from './axe';

const text = (value: string) => createRawSnippet(() => ({ render: () => `<span>${value}</span>` }));

describe('Button', () => {
  it('renders a button that clicks, and is accessible', async () => {
    const onclick = vi.fn();
    render(Button, { props: { onclick, children: text('Save') } });
    const button = screen.getByRole('button', { name: 'Save' });
    expect(button).toHaveAttribute('type', 'button');
    await userEvent.click(button);
    expect(onclick).toHaveBeenCalledOnce();
    await expectAccessible();
  });

  it('renders a link with href (LinkButton) and a disabled link is inert', () => {
    const { unmount } = render(Button, { props: { href: '/orders', children: text('Orders') } });
    expect(screen.getByRole('link', { name: 'Orders' })).toHaveAttribute('href', '/orders');
    unmount();
    render(Button, { props: { href: '/orders', disabled: true, children: text('Orders') } });
    const link = screen.getByRole('link', { name: 'Orders' });
    expect(link).not.toHaveAttribute('href');
    expect(link).toHaveAttribute('aria-disabled', 'true');
  });

  it('blocks clicks and announces busy while loading', async () => {
    const onclick = vi.fn();
    render(Button, { props: { onclick, loading: true, children: text('Pay') } });
    const button = screen.getByRole('button', { name: /Pay/ });
    expect(button).toBeDisabled();
    expect(button).toHaveAttribute('aria-busy', 'true');
    await userEvent.click(button);
    expect(onclick).not.toHaveBeenCalled();
  });

  it('keeps every size at a 44 px target or more (FND-FR-89)', () => {
    expect(buttonVariants({ size: 'md' })).toContain('h-11');
    expect(buttonVariants({ size: 'icon' })).toContain('size-11');
    expect(buttonVariants({ size: 'touch' })).toContain('h-12');
    // 36 px drawn + 4 px invisible hit area on every side = 44 px.
    expect(buttonVariants({ size: 'sm' })).toMatch(/h-9.*after:-inset-1/);
    expect(buttonVariants({ size: 'icon-sm' })).toMatch(/size-9.*after:-inset-1/);
  });
});

describe('IconButton', () => {
  it('always has an accessible name', async () => {
    render(IconButton, { props: { label: 'Notifications', icon: Bell } });
    expect(screen.getByRole('button', { name: 'Notifications' })).toHaveClass('size-11');
    await expectAccessible();
  });
});

describe('Spinner', () => {
  it('announces its label as a status', async () => {
    render(Spinner, { props: { label: 'Loading orders' } });
    expect(screen.getByRole('status')).toHaveTextContent('Loading orders');
    await expectAccessible();
  });

  it('is silent when decorative', () => {
    render(Spinner, { props: { label: null } });
    expect(screen.queryByRole('status')).toBeNull();
  });
});
