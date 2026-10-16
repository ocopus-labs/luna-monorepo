import { render, screen } from '@testing-library/svelte';
import { describe, expect, it } from 'vitest';
import { OFFLINE_NOT_SAVED } from '../src';
import OfflineErrorHarness from './fixtures/OfflineErrorHarness.svelte';
import { expectAccessible } from './axe';

describe('ErrorState offline (OFF-04b)', () => {
  it('offline, a failed load is a calm “not saved on this device yet” notice: no alert, no Retry', async () => {
    render(OfflineErrorHarness, { props: { active: true } });
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    const status = screen.getByRole('status');
    expect(status).toHaveAttribute('data-offline-not-saved');
    expect(screen.getByRole('heading', { name: OFFLINE_NOT_SAVED.title })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Retry' })).not.toBeInTheDocument();
    expect(screen.queryByText(/Can't reach the server/)).not.toBeInTheDocument();
    expect(status.className).not.toMatch(/destructive/);
    await expectAccessible();
  });

  it('online it is the usual error with Retry', () => {
    render(OfflineErrorHarness, { props: { active: false } });
    expect(screen.getByRole('alert')).toHaveTextContent("Couldn't load orders");
    expect(screen.getByRole('button', { name: 'Retry' })).toBeInTheDocument();
  });

  it('a failure the person must see keeps the error offline (ignoreOffline)', () => {
    render(OfflineErrorHarness, { props: { active: true, ignoreOffline: true } });
    expect(screen.getByRole('alert')).toBeInTheDocument();
  });
});
