import { describe, expect, it, vi } from 'vitest';
vi.hoisted(() => {
  const g = globalThis as { ImageData?: unknown };
  g.ImageData ??= class {};
});
import { ApiError } from '@ocopus/client-core';
import {
  ATTEMPT_MAX_AGE_MS,
  attemptScope,
  readAttempt,
  runAttempt,
  transferFailureKind,
  type AttemptStorage,
} from './transfer-attempt';

function memory(): AttemptStorage & { map: Map<string, string> } {
  const map = new Map<string, string>();
  return {
    map,
    getItem: (k) => map.get(k) ?? null,
    setItem: (k, v) => void map.set(k, v),
    removeItem: (k) => void map.delete(k),
  };
}

const apiError = (status: number, code?: string) =>
  new ApiError({ status, code, message: 'x' } as never);

describe('transfer attempts (RX-10)', () => {
  const scope = attemptScope('b1', 'dispatch', 't1');

  it('scopes keys per business, action and transfer', () => {
    expect(scope).toBe('ocopus:transfer-attempt:b1:dispatch:t1');
    expect(attemptScope('b1', 'create')).toBe('ocopus:transfer-attempt:b1:create:new');
  });

  it('releases the key once the server has answered', async () => {
    const storage = memory();
    const send = vi.fn(async (b: { idempotencyKey: string }) => b.idempotencyKey);
    const r = await runAttempt(scope, (key) => ({ idempotencyKey: key }), send, {
      storage,
      newKey: () => 'k1',
    });
    expect(r).toEqual({ ok: true, result: 'k1', retried: false });
    expect(storage.map.size).toBe(0);
  });

  it('keeps key and exact body while the outcome is unknown, and resends them after a reload', async () => {
    const storage = memory();
    const first = await runAttempt(
      scope,
      (key) => ({ idempotencyKey: key, lines: [{ lineId: 'l1', qty: 6 }] }),
      async () => {
        throw new TypeError('network down');
      },
      { storage, newKey: () => 'k1' },
    );
    expect(first).toMatchObject({ ok: false, kind: 'unknown' });
    expect(readAttempt(scope, storage)?.key).toBe('k1');

    // "Reload": the screen rebuilds a different body, but the pending one is sent.
    const send = vi.fn(async (b: unknown) => b);
    const again = await runAttempt(
      scope,
      (key) => ({ idempotencyKey: key, lines: [{ lineId: 'l1', qty: 5 }] }),
      send,
      { storage, newKey: () => 'k2' },
    );
    expect(send).toHaveBeenCalledWith({ idempotencyKey: 'k1', lines: [{ lineId: 'l1', qty: 6 }] });
    expect(again).toMatchObject({ ok: true, retried: true });
    expect(storage.map.size).toBe(0);
  });

  it('a 5xx keeps the key; a refusal releases it; a reused key means it went through', async () => {
    expect(transferFailureKind(apiError(503), false)).toBe('unknown');
    expect(transferFailureKind(apiError(422, 'TRANSFER_LINE_INVALID'), false)).toBe('refused');
    expect(transferFailureKind(apiError(409, 'IDEMPOTENCY_KEY_REUSED'), true)).toBe('went-through');
    // Before the key lookup, while an earlier try is unresolved: keep it.
    expect(transferFailureKind(apiError(429), true)).toBe('retry-later');
    expect(transferFailureKind(apiError(401), false)).toBe('refused');

    const storage = memory();
    const refused = await runAttempt(
      scope,
      (key) => ({ key }),
      async () => {
        throw apiError(422, 'TRANSFER_LINE_INVALID');
      },
      { storage, newKey: () => 'k1' },
    );
    expect(refused).toMatchObject({ ok: false, kind: 'refused' });
    expect(storage.map.size).toBe(0);
  });

  it('drops an attempt older than a day', () => {
    const storage = memory();
    storage.setItem(scope, JSON.stringify({ key: 'old', body: {}, at: 0 }));
    expect(readAttempt(scope, storage, ATTEMPT_MAX_AGE_MS + 1)).toBeNull();
    expect(storage.map.size).toBe(0);
  });
});
