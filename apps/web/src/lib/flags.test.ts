import { describe, expect, it, vi } from 'vitest';

const state = vi.hoisted(() => ({ page: { data: {} as Record<string, unknown> } }));
vi.mock('$app/state', () => state);
const { flag, flagFrom } = await import('./flags');

describe('product flags (PostHog plan §1.6)', () => {
  it('reads the tenant layout context', () => {
    expect(flagFrom({ context: { flags: { replay_android: true } } }, 'replay_android')).toBe(true);
    state.page.data = { context: { flags: { replay_android: true } } };
    expect(flag('replay_android')).toBe(true);
  });

  it('falls back to the default outside a business or without flags', () => {
    expect(flagFrom(undefined, 'replay_android')).toBe(false);
    expect(flagFrom({}, 'replay_android')).toBe(false);
    expect(flagFrom({ context: {} }, 'replay_android')).toBe(false);
    state.page.data = {};
    expect(flag('replay_android')).toBe(false);
  });

  it('ignores a value of the wrong kind', () => {
    expect(flagFrom({ context: { flags: { replay_android: 'true' } } }, 'replay_android')).toBe(false);
  });
});
