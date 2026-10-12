import { describe, expect, it, vi } from 'vitest';

vi.mock('$app/navigation', () => ({ goto: vi.fn() }));
const { isServerOnlyPath } = await import('./after-sign-in');

describe('after sign-in navigation', () => {
  it('sends /launch through the server (a +server.ts redirect)', () => {
    expect(isServerOnlyPath('/launch')).toBe(true);
    expect(isServerOnlyPath('/launch/kds')).toBe(true);
    expect(isServerOnlyPath('/launch?source=pwa')).toBe(true);
    expect(isServerOnlyPath('/launcher/x')).toBe(false);
    expect(isServerOnlyPath('/restaurant/acme/orders')).toBe(false);
  });
});
