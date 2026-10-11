import { istDay, shiftDay } from '../months';

/**
 * Date-range presets for admin lists, as IST calendar days (platform days
 * are Asia/Kolkata whatever zone the browser is in). The server reads
 * `from`/`to` as whole IST days, both inclusive.
 */

export type RangePreset = 'any' | 'today' | '7d' | '30d' | 'month' | 'custom';

export const RANGE_PRESETS: readonly { value: RangePreset; label: string }[] = [
  { value: 'any', label: 'Any time' },
  { value: 'today', label: 'Today' },
  { value: '7d', label: 'Last 7 days' },
  { value: '30d', label: 'Last 30 days' },
  { value: 'month', label: 'This month' },
  { value: 'custom', label: 'Custom range' },
];

/** The `{from, to}` a preset means today (IST); `null` for any/custom. */
export function presetRange(
  preset: RangePreset,
  now: Date = new Date(),
): { from: string; to: string } | null {
  const today = istDay(now);
  switch (preset) {
    case 'today':
      return { from: today, to: today };
    case '7d':
      return { from: shiftDay(today, -6), to: today };
    case '30d':
      return { from: shiftDay(today, -29), to: today };
    case 'month':
      return { from: `${today.slice(0, 7)}-01`, to: today };
    default:
      return null;
  }
}

/** Which preset a range is, so the select shows it after a reload. */
export function presetOf(
  from: string | null,
  to: string | null,
  now: Date = new Date(),
): RangePreset {
  if (!from && !to) return 'any';
  for (const p of ['today', '7d', '30d', 'month'] as const) {
    const r = presetRange(p, now);
    if (r && r.from === from && r.to === to) return p;
  }
  return 'custom';
}
