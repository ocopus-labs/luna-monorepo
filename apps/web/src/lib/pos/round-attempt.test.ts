import { describe, expect, it, vi } from 'vitest';
vi.hoisted(() => {
  const g = globalThis as { ImageData?: unknown };
  g.ImageData ??= class {};
});
import { ApiError } from '@ocopus/client-core';
import { roundFailureKind } from './round-attempt';

const api = (status: number, code?: string) =>
  new ApiError({ status, code, message: code ?? 'failed' });

describe('roundFailureKind (a round is never added twice)', () => {
  it('no answer (network, timeout, 5xx) is unknown: keep the key', () => {
    for (const f of [new TypeError('fetch failed'), api(0), api(408), api(502)]) {
      expect(roundFailureKind(f, false)).toBe('unknown');
      expect(roundFailureKind(f, true)).toBe('unknown');
    }
  });

  it('the key reused with other lines means an earlier try went in', () => {
    expect(roundFailureKind(api(409, 'IDEMPOTENCY_KEY_REUSED'), true)).toBe('went-through');
    expect(roundFailureKind(api(409, 'IDEMPOTENCY_KEY_REUSED'), false)).toBe('went-through');
  });

  it('a first try refused outright releases the key', () => {
    for (const f of [api(401), api(403, 'FEATURE_DISABLED'), api(429), api(400), api(404)]) {
      expect(roundFailureKind(f, false)).toBe('refused');
    }
  });

  it('a retry refused by the guards or the rate limit keeps the key', () => {
    for (const f of [
      api(401, 'UNAUTHORIZED'),
      api(403, 'FEATURE_DISABLED'),
      api(429, 'RATE_LIMITED'),
    ]) {
      expect(roundFailureKind(f, true)).toBe('retry-later');
    }
  });

  it('a retry refused after the key lookup releases it (nothing was added)', () => {
    for (const f of [
      api(400),
      api(400, 'ORDER_ITEM_INVALID'),
      api(409, 'ITEM_OUT_OF_STOCK'),
      api(409, 'ORDER_INVOICE_ISSUED'),
      api(404),
    ]) {
      expect(roundFailureKind(f, true)).toBe('refused');
    }
  });
});
