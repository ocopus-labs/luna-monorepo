import { describe, expect, it } from 'vitest';
import {
  DEFAULT_READY_WINDOW_MINUTES,
  DISPLAY_READY_WINDOW_CHOICES,
  orderCallNumber,
  resolveDisplaySettings,
} from '../src/display';

describe('resolveDisplaySettings', () => {
  it('defaults to off with a 5 minute window', () => {
    for (const s of [undefined, null, {}, { display: null }, { display: 'on' }]) {
      expect(resolveDisplaySettings(s)).toEqual({
        publicBoard: false,
        readyWindowMinutes: DEFAULT_READY_WINDOW_MINUTES,
      });
    }
  });

  it('reads a stored switch and window', () => {
    expect(
      resolveDisplaySettings({ display: { publicBoard: true, readyWindowMinutes: 10 } }),
    ).toEqual({ publicBoard: true, readyWindowMinutes: 10 });
  });

  it('only a real `true` turns the board on', () => {
    expect(resolveDisplaySettings({ display: { publicBoard: 'true' } }).publicBoard).toBe(false);
  });

  it.each([0, 31, 2.5, '5', -1])('rejects window %p', (w) => {
    expect(
      resolveDisplaySettings({ display: { readyWindowMinutes: w } }).readyWindowMinutes,
    ).toBe(DEFAULT_READY_WINDOW_MINUTES);
  });

  it('offers choices inside the range, including the default', () => {
    expect(DISPLAY_READY_WINDOW_CHOICES).toContain(DEFAULT_READY_WINDOW_MINUTES);
    for (const c of DISPLAY_READY_WINDOW_CHOICES) {
      expect(c).toBeGreaterThanOrEqual(1);
      expect(c).toBeLessThanOrEqual(30);
    }
  });
});

describe('orderCallNumber', () => {
  it('prefers the daily number', () => {
    expect(orderCallNumber('ORD-AB12-9F21', 41)).toBe('41');
  });
  it('falls back to the last segment', () => {
    expect(orderCallNumber('ORD-AB12-9F21', null)).toBe('9F21');
    expect(orderCallNumber('ORD-AB12-9F21')).toBe('9F21');
    expect(orderCallNumber('ORD-AB12-9F21', 0)).toBe('9F21');
    expect(orderCallNumber('PLAIN')).toBe('PLAIN');
  });
});
