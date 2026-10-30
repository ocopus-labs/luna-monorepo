import { describe, expect, it } from 'vitest';
import { compactMinutes } from './format';

// UI-4d: a table left seated for days reads in days, not "332h 13".
describe('compactMinutes', () => {
  it('keeps minutes under an hour', () => {
    expect(compactMinutes(45)).toBe('45m');
  });
  it('reads hours and minutes under a day', () => {
    expect(compactMinutes(125)).toBe('2h 05');
  });
  it('reads days and hours from a day on', () => {
    expect(compactMinutes(332 * 60 + 13)).toBe('13d 20h');
  });
});
