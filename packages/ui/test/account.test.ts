import { fireEvent, render, screen } from '@testing-library/svelte';
import userEvent from '@testing-library/user-event';
import { tick } from 'svelte';
import { describe, expect, it, vi } from 'vitest';
import AccountHarness from './fixtures/AccountHarness.svelte';
import CopyButton from '../src/copy-button/CopyButton.svelte';
import { expectAccessible } from './axe';

describe('QrCode, CopyButton, Avatar', () => {
  it('renders labelled, with no serious axe violations', async () => {
    render(AccountHarness);
    await tick();
    const qr = screen.getByRole('img', { name: 'Authenticator QR code' });
    expect(qr.querySelector('path')?.getAttribute('d')).toMatch(/^M\d+ \d+h1v1h-1z/);
    expect(screen.getByRole('button', { name: 'Copy key for setup' })).toHaveTextContent('Copy key');
    expect(screen.getByRole('img', { name: 'Bina' })).toHaveTextContent('B');
    await expectAccessible();
  });

  it('QrCode draws the same modules for the same value', () => {
    const { container, unmount } = render(AccountHarness);
    const first = container.querySelector('svg path')?.getAttribute('d');
    unmount();
    const again = render(AccountHarness).container.querySelector('svg path')?.getAttribute('d');
    expect(again).toBe(first);
  });

  it('CopyButton copies the value and announces it', async () => {
    const user = userEvent.setup();
    const writeText = vi.spyOn(navigator.clipboard, 'writeText');
    render(AccountHarness);
    await user.click(screen.getByRole('button', { name: 'Copy key for setup' }));
    expect(writeText).toHaveBeenCalledWith('JBSWY3DPEHPK3PXP');
    expect(await screen.findByText('Copied')).toBeInTheDocument();
    expect(screen.getByRole('status')).toHaveTextContent('Copied to clipboard');
  });

  it('CopyButton says when the clipboard refuses', async () => {
    const user = userEvent.setup();
    vi.spyOn(navigator.clipboard, 'writeText').mockRejectedValueOnce(new Error('denied'));
    render(AccountHarness);
    await user.click(screen.getByRole('button', { name: 'Copy key for setup' }));
    expect(await screen.findByText("Couldn't copy")).toBeInTheDocument();
  });

  it('CopyButton reports a copy that landed, and only that', async () => {
    const user = userEvent.setup();
    const oncopy = vi.fn();
    render(CopyButton, { props: { value: 'pos_k_x', label: 'Copy key', oncopy } });
    vi.spyOn(navigator.clipboard, 'writeText').mockRejectedValueOnce(new Error('denied'));
    await user.click(screen.getByRole('button', { name: /Copy key/ }));
    expect(oncopy).not.toHaveBeenCalled();
    await user.click(screen.getByRole('button', { name: /Couldn't copy|Copy key/ }));
    expect(oncopy).toHaveBeenCalledTimes(1);
  });

  it('Avatar shows the initial, and falls back to it when the photo fails', async () => {
    const { container } = render(AccountHarness, { props: { src: '/broken.webp' } });
    const img = container.querySelector('img');
    expect(img).not.toBeNull();
    await fireEvent.error(img!);
    await tick();
    expect(container.querySelector('img')).toBeNull();
    expect(container.textContent).toContain('A');
  });
});
