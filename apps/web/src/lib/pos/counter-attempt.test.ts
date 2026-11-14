import { describe, expect, it, vi } from 'vitest';
vi.hoisted(() => {
  const g = globalThis as { ImageData?: unknown };
  g.ImageData ??= class {};
});
import { ApiError } from '@ocopus/client-core';
import {
  attemptAfterRefusal,
  counterFailureKind,
  counterRequest,
  keepsKey,
} from './counter-attempt';

const api = (status: number, code?: string) =>
  new ApiError({ status, code, message: code ?? 'failed' });

describe('counterFailureKind (ORD-3b: never charge twice)', () => {
  it('no answer (network, timeout, 5xx) is unknown: keep the key', () => {
    for (const f of [new TypeError('fetch failed'), api(0), api(408), api(502)]) {
      expect(counterFailureKind(f, false)).toBe('unknown');
      expect(keepsKey(counterFailureKind(f, false))).toBe(true);
    }
  });

  it('a key reused with a different body means the first try went through', () => {
    expect(counterFailureKind(api(409, 'IDEMPOTENCY_KEY_REUSED'), true)).toBe('went-through');
    expect(counterFailureKind(api(409, 'IDEMPOTENCY_KEY_REUSED'), false)).toBe('went-through');
    expect(keepsKey('went-through')).toBe(true);
  });

  it('a first try refused outright releases the key', () => {
    for (const code of ['RATE_LIMITED', 'INSTANT_SALE_TOTAL_MISMATCH', 'CASH_DRAWER_CLOSED']) {
      expect(counterFailureKind(api(code === 'RATE_LIMITED' ? 429 : 409, code), false)).toBe(
        'refused',
      );
    }
  });

  it('a retry refused before the key lookup (401, 403, 429, validation) keeps the key', () => {
    for (const f of [
      api(401, 'UNAUTHORIZED'),
      api(403, 'FEATURE_DISABLED'),
      api(429, 'RATE_LIMITED'),
      api(400, 'VALIDATION_FAILED'),
      api(400),
    ]) {
      expect(counterFailureKind(f, true)).toBe('retry-later');
      expect(keepsKey('retry-later')).toBe(true);
    }
  });

  it('a retry refused after the key lookup (nothing recorded under it) releases the key', () => {
    for (const code of [
      'INSTANT_SALE_TOTAL_MISMATCH',
      'CASH_DRAWER_CLOSED',
      'ITEM_OUT_OF_STOCK',
      'ORDER_ITEM_INVALID',
    ]) {
      expect(counterFailureKind(api(409, code), true)).toBe('refused');
    }
  });
});

describe('counterRequest', () => {
  it('resends the pending body unchanged under its key (late cash, prices, tenders)', () => {
    const first = counterRequest(null, 'k1', (key) => ({ key, lateCash: true, total: 241.5 }));
    const build = vi.fn((key: string) => ({ key, lateCash: false, total: 250 }));
    const retry = counterRequest(first, 'k1', build);
    expect(retry).toBe(first);
    expect(retry.body).toEqual({ key: 'k1', lateCash: true, total: 241.5 });
    expect(build).not.toHaveBeenCalled();
  });

  it('builds a new body for a new key', () => {
    const first = counterRequest(null, 'k1', (key) => ({ key }));
    expect(counterRequest(first, 'k2', (key) => ({ key })).body).toEqual({ key: 'k2' });
  });
});

describe('attemptAfterRefusal (CQ-3: open the drawer, retry the same sale)', () => {
  const attempt = { key: 'k-1', hash: 'h-1', unresolved: true };

  it('a closed drawer keeps the key, settled, so the retry after opening reuses it', () => {
    const next = attemptAfterRefusal(
      attempt,
      new ApiError({
        status: 409,
        code: 'CASH_DRAWER_CLOSED',
        message: 'closed',
        details: { canRecordLate: false },
      }),
    );
    expect(next).toEqual({ key: 'k-1', hash: 'h-1', unresolved: false });
  });

  it('any other refusal releases it (a new try gets a new key)', () => {
    for (const code of [
      'INSTANT_SALE_TOTAL_MISMATCH',
      'ITEM_OUT_OF_STOCK',
      'LATE_CASH_REQUIRES_MANAGER',
    ]) {
      expect(attemptAfterRefusal(attempt, api(409, code))).toBeNull();
    }
    expect(attemptAfterRefusal(null, api(409, 'CASH_DRAWER_CLOSED'))).toBeNull();
  });
});
