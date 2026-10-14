import { describe, expect, it } from 'vitest';
import {
  CHANGE_CURSOR_ZERO,
  compareChangeCursors,
  decodeChangeCursor,
  encodeChangeCursor,
} from '../src/change-feed';

describe('change feed cursor (OFF-02a)', () => {
  it('round-trips a transaction id and a row id', () => {
    const c = encodeChangeCursor('8123456789', 42n);
    expect(c).toBe('00000000008123456789.0000000000000000042');
    expect(decodeChangeCursor(c)).toEqual({ xid: '8123456789', id: '42' });
    expect(decodeChangeCursor(CHANGE_CURSOR_ZERO)).toEqual({ xid: '0', id: '0' });
  });

  it('orders cursors by transaction first, then row, as plain strings', () => {
    const a = encodeChangeCursor(900, 99_999);
    const b = encodeChangeCursor(1000, 1);
    const c = encodeChangeCursor(1000, 2);
    expect(compareChangeCursors(a, b)).toBe(-1);
    expect(compareChangeCursors(c, b)).toBe(1);
    expect(compareChangeCursors(b, b)).toBe(0);
    expect([c, a, b].sort()).toEqual([a, b, c]);
  });

  it('refuses anything that is not a cursor', () => {
    for (const bad of [
      undefined,
      null,
      42,
      '',
      'abc',
      '123.456',
      `${'9'.repeat(20)}.0000000000000000001`,
      `00000000000000000001.${'9'.repeat(19)}`,
      `${CHANGE_CURSOR_ZERO} `,
      'eyJpZCI6MTB9',
    ]) {
      expect(decodeChangeCursor(bad)).toBeNull();
    }
  });

  it('refuses out-of-range parts when encoding', () => {
    expect(() => encodeChangeCursor(-1)).toThrow(RangeError);
    expect(() => encodeChangeCursor(1, 2n ** 63n)).toThrow(RangeError);
  });
});
