import { describe, expect, it, vi } from 'vitest';
import {
  rememberWorkspaceAfterNavigation,
  seedRememberedWorkspace,
  workspaceKey,
} from './remember';

describe('remembering the workspace after client navigation (TAURI-02)', () => {
  it('keys a path by workspace and surface', () => {
    expect(workspaceKey('/restaurant/acme/pos/new-order')).toBe('restaurant/acme|pos');
    expect(workspaceKey('/restaurant/acme/settings/tax')).toBe('restaurant/acme|other');
    expect(workspaceKey('/dashboard')).toBeNull();
  });

  it('reports only a change of workspace or surface, not the page the server rendered', () => {
    const send = vi.fn(async () => undefined);
    seedRememberedWorkspace('/restaurant/acme/orders');
    rememberWorkspaceAfterNavigation('/restaurant/acme/orders/123', send);
    expect(send).not.toHaveBeenCalled();
    rememberWorkspaceAfterNavigation('/restaurant/acme/pos', send);
    rememberWorkspaceAfterNavigation('/restaurant/acme/pos/menu', send);
    expect(send).toHaveBeenCalledTimes(1);
    expect(send).toHaveBeenLastCalledWith('/restaurant/acme/pos');
    rememberWorkspaceAfterNavigation('/cafe/beta/pos', send);
    expect(send).toHaveBeenLastCalledWith('/cafe/beta/pos');
  });

  it('tries again after a failed report', async () => {
    const send = vi.fn(async () => {
      throw new Error('offline');
    });
    seedRememberedWorkspace('/restaurant/acme/orders');
    rememberWorkspaceAfterNavigation('/restaurant/acme/pos', send);
    await Promise.resolve();
    await Promise.resolve();
    rememberWorkspaceAfterNavigation('/restaurant/acme/pos', send);
    expect(send).toHaveBeenCalledTimes(2);
  });
});
