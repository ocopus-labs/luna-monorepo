import { beforeEach, describe, expect, it, vi } from 'vitest';
import { STORAGE_KEYS, browserStorage, readStored, writeStored } from '@ocopus/client-core';
// client-core's root pulls the ESC/POS encoder, which wants a canvas global.
vi.hoisted(() => {
  const g = globalThis as { ImageData?: unknown };
  g.ImageData ??= class {};
});

// CQ-22 (A-27): the marketing choice made on the sign-up form is recorded at
// the first session even on a device another account used before, so the
// notice screen never asks about it a second time.

const acknowledgeNotice = vi.fn(async () => undefined);
vi.mock('@ocopus/client-core', async (orig) => ({
  ...(await orig<typeof import('@ocopus/client-core')>()),
  acknowledgeNotice: (...args: unknown[]) => acknowledgeNotice(...(args as [])),
}));
vi.mock('$env/dynamic/public', () => ({ env: {} }));
vi.mock('$lib/env', () => ({
  publicEnv: () => ({ PUBLIC_APP_NAME: 'Luna', PUBLIC_API_BASE: '' }),
}));
vi.mock('$lib/local/store', () => ({
  lockLocal: vi.fn(),
  wipeAllUsersLocal: vi.fn(async () => undefined),
}));

const { afterSignIn } = await import('./staff');

describe('afterSignIn and the sign-up consent', () => {
  beforeEach(() => {
    localStorage.clear();
    sessionStorage.clear();
    acknowledgeNotice.mockClear();
  });

  it('records the held choice after another user was last on this device', async () => {
    const areas = browserStorage();
    writeStored(areas, STORAGE_KEYS.lastUser, 'someone-else');
    writeStored(areas, STORAGE_KEYS.pendingSignupConsent, { marketing: true });
    await afterSignIn({ id: 'new-user' });
    expect(acknowledgeNotice).toHaveBeenCalledTimes(1);
    expect(acknowledgeNotice.mock.calls[0]).toEqual([
      expect.anything(),
      expect.objectContaining({ marketing: true }),
    ]);
    expect(readStored(areas, STORAGE_KEYS.pendingSignupConsent)).toBeNull();
  });

  it('keeps the choice for the notice screen when the post fails', async () => {
    const areas = browserStorage();
    writeStored(areas, STORAGE_KEYS.lastUser, 'someone-else');
    writeStored(areas, STORAGE_KEYS.pendingSignupConsent, { marketing: false });
    acknowledgeNotice.mockRejectedValueOnce(new Error('offline'));
    await afterSignIn({ id: 'new-user' });
    expect(readStored(areas, STORAGE_KEYS.pendingSignupConsent)).toEqual({ marketing: false });
  });

  it('posts nothing without a held choice', async () => {
    await afterSignIn({ id: 'new-user' });
    expect(acknowledgeNotice).not.toHaveBeenCalled();
  });
});
