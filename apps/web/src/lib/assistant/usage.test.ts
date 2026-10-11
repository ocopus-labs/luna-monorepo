import { describe, expect, it } from 'vitest';
import {
  addDays,
  compactCount,
  fillDays,
  periodFromUrl,
  periodKeys,
  presetPeriod,
  rangeLabel,
  spanDays,
  stepPeriod,
} from './usage';

describe('assistant usage periods (brief §5.10)', () => {
  const today = '2026-10-11';

  it('defaults to the current allowance period, to today', () => {
    expect(periodFromUrl(new URLSearchParams(), today, '2026-10-01')).toEqual({
      from: '2026-10-01',
      to: today,
      preset: 'period',
    });
  });

  it('falls back to 30 days when the period start is unknown', () => {
    expect(presetPeriod('period', today, null)).toMatchObject({ from: '2026-09-12', to: today });
  });

  it('accepts a valid range from the URL and refuses a bad one', () => {
    const ok = new URLSearchParams({ from: '2026-09-01', to: '2026-09-30' });
    expect(periodFromUrl(ok, today, '2026-10-01')).toEqual({
      from: '2026-09-01',
      to: '2026-09-30',
      preset: 'custom',
    });
    for (const bad of [
      { from: '2026-09-30', to: '2026-09-01' },
      { from: '2026-10-01', to: '2026-10-20' },
      { from: '2024-01-01', to: '2026-01-01' },
      { from: 'nope', to: '2026-01-01' },
    ]) {
      expect(periodFromUrl(new URLSearchParams(bad), today, '2026-10-01').preset).toBe('period');
    }
  });

  it('steps by the period length and never past today', () => {
    const p = { from: '2026-10-01', to: '2026-10-10', preset: 'custom' as const };
    expect(stepPeriod(p, -1, today)).toEqual({
      from: '2026-09-21',
      to: '2026-09-30',
      preset: 'custom',
    });
    expect(stepPeriod({ ...p, from: '2026-10-05', to: today }, 1, today)).toBeNull();
  });

  it('draws missing days as 0', () => {
    const days = fillDays('2026-10-01', '2026-10-04', [
      { date: '2026-10-02', messages: 5, tokens: 900 },
    ]);
    expect(days.map((d) => d.messages)).toEqual([0, 5, 0, 0]);
    expect(days.map((d) => d.date)).toEqual([
      '2026-10-01',
      '2026-10-02',
      '2026-10-03',
      '2026-10-04',
    ]);
  });

  it('labels, spans and the period keys in the business zone', () => {
    expect(addDays('2026-12-31', 1)).toBe('2027-01-01');
    expect(spanDays('2026-10-01', '2026-10-31')).toBe(31);
    expect(rangeLabel('2026-10-01', '2026-10-31')).toBe('1 Oct – 31 Oct');
    // 1 Oct 00:00 IST to 1 Nov 00:00 IST (exclusive).
    expect(
      periodKeys('2026-09-30T18:30:00.000Z', '2026-10-31T18:30:00.000Z', 'Asia/Kolkata'),
    ).toEqual({ start: '2026-10-01', last: '2026-10-31' });
    expect(compactCount(950)).toBe('950');
    expect(compactCount(12_400)).toBe('12.4k');
  });
});
