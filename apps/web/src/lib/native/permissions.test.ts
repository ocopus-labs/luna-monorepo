import { describe, expect, it, vi } from 'vitest';
import {
  ensurePermission,
  rowAction,
  type PermissionBridge,
  type PermissionState,
  type RationaleMode,
} from './permissions';

function setup(
  status: PermissionState,
  answer: PermissionState = { status: 'granted' },
  yes = true,
) {
  const asked: RationaleMode[] = [];
  const bridge: PermissionBridge = {
    status: vi.fn(async () => status),
    request: vi.fn(async () => answer),
    openSettings: vi.fn(async () => undefined),
  };
  const ui = {
    explain: vi.fn(async (_name: string, mode: RationaleMode) => {
      asked.push(mode);
      return yes;
    }),
  };
  return { bridge, ui, asked };
}

describe('ensurePermission (just-in-time asks)', () => {
  it('goes straight on when already allowed: no screen, no dialog', async () => {
    const { bridge, ui } = setup({ status: 'granted', locationServices: true });
    expect(await ensurePermission('location', bridge, ui)).toBe('granted');
    expect(ui.explain).not.toHaveBeenCalled();
    expect(bridge.request).not.toHaveBeenCalled();
  });

  it('explains first, then asks Android', async () => {
    const { bridge, ui, asked } = setup({ status: 'prompt' });
    expect(await ensurePermission('camera', bridge, ui)).toBe('granted');
    expect(asked).toEqual(['ask']);
    expect(bridge.request).toHaveBeenCalledWith('camera');
  });

  it('never shows Android’s dialog after “Not now”', async () => {
    const { bridge, ui } = setup({ status: 'prompt' }, { status: 'granted' }, false);
    expect(await ensurePermission('notifications', bridge, ui)).toBe('denied');
    expect(bridge.request).not.toHaveBeenCalled();
  });

  it('explains again after one refusal (Android asks once more)', async () => {
    const { bridge, ui, asked } = setup({ status: 'denied' }, { status: 'denied' });
    expect(await ensurePermission('camera', bridge, ui)).toBe('denied');
    expect(asked).toEqual(['ask']);
    expect(bridge.request).toHaveBeenCalled();
    expect(bridge.openSettings).not.toHaveBeenCalled();
  });

  it('offers Android settings when refused for good, and never asks again', async () => {
    const { bridge, ui, asked } = setup({ status: 'blocked' });
    expect(await ensurePermission('nearby', bridge, ui)).toBe('denied');
    expect(asked).toEqual(['settings']);
    expect(bridge.request).not.toHaveBeenCalled();
    expect(bridge.openSettings).toHaveBeenCalledWith('app');
  });

  it('offers settings when the refusal at this tap was the final one', async () => {
    const { bridge, asked, ui } = setup({ status: 'denied' }, { status: 'blocked' });
    expect(await ensurePermission('location', bridge, ui)).toBe('denied');
    expect(asked).toEqual(['ask', 'settings']);
  });

  it('offers to turn location on when allowed but the device switch is off', async () => {
    const { bridge, ui, asked } = setup({ status: 'granted', locationServices: false });
    expect(await ensurePermission('location', bridge, ui)).toBe('off');
    expect(asked).toEqual(['location-off']);
    expect(bridge.openSettings).toHaveBeenCalledWith('location');
  });

  it('reports a device without the hardware', async () => {
    const { bridge, ui } = setup({ status: 'unavailable' });
    expect(await ensurePermission('camera', bridge, ui)).toBe('unavailable');
    expect(ui.explain).not.toHaveBeenCalled();
  });
});

describe('rowAction (Permissions screen)', () => {
  it('Allow until refused for good, then Open settings', () => {
    expect(rowAction('prompt')).toBe('allow');
    expect(rowAction('denied')).toBe('allow');
    expect(rowAction('blocked')).toBe('settings');
    expect(rowAction('granted')).toBeNull();
    expect(rowAction('unavailable')).toBeNull();
  });
});
