import { describe, expect, it } from 'vitest';
import {
  CAMPAIGN_DAILY_CAP_DEFAULT,
  CAMPAIGN_DAILY_CAP_MAX,
  CAMPAIGN_FREQUENCY_CAP_DEFAULT,
  CAMPAIGN_FREQUENCY_CAP_LIMITS,
  CAMPAIGN_PAUSE_REASONS,
  CAMPAIGN_SEND_WINDOW_DEFAULT,
  CAMPAIGN_SEND_WINDOW_LIMITS,
  CAMPAIGN_STATUSES,
  CAMPAIGN_TERMINAL_STATUSES,
  ERROR_CODES,
  hhmmToMinutes,
} from '../src';

// Campaign send safety (customers-brief D14) and the statuses the API's
// CHECK constraint names (20261020100000_campaigns_dispatch).

describe('campaign constants', () => {
  it('the D14 defaults sit inside the limits', () => {
    const start = hhmmToMinutes(CAMPAIGN_SEND_WINDOW_DEFAULT.start)!;
    const end = hhmmToMinutes(CAMPAIGN_SEND_WINDOW_DEFAULT.end)!;
    expect(start).toBe(600);
    expect(end).toBe(1260);
    expect(start).toBeGreaterThanOrEqual(hhmmToMinutes(CAMPAIGN_SEND_WINDOW_LIMITS.earliest)!);
    expect(end).toBeLessThanOrEqual(hhmmToMinutes(CAMPAIGN_SEND_WINDOW_LIMITS.latest)!);
    expect(CAMPAIGN_FREQUENCY_CAP_DEFAULT.count).toBeLessThanOrEqual(CAMPAIGN_FREQUENCY_CAP_LIMITS.maxCount);
    expect(CAMPAIGN_FREQUENCY_CAP_DEFAULT.days).toBeGreaterThanOrEqual(CAMPAIGN_FREQUENCY_CAP_LIMITS.minDays);
    expect(CAMPAIGN_DAILY_CAP_DEFAULT).toBe(2000);
    expect(CAMPAIGN_DAILY_CAP_MAX).toBe(2000);
  });

  it('terminal statuses are statuses', () => {
    for (const s of CAMPAIGN_TERMINAL_STATUSES) expect(CAMPAIGN_STATUSES).toContain(s);
  });

  it('every pause reason is a registered code', () => {
    for (const r of CAMPAIGN_PAUSE_REASONS) expect(Object.hasOwn(ERROR_CODES, r)).toBe(true);
  });

  it('hhmmToMinutes reads 24 h clock times only', () => {
    expect(hhmmToMinutes('08:30')).toBe(510);
    expect(hhmmToMinutes('23:59')).toBe(1439);
    expect(hhmmToMinutes('24:00')).toBeNull();
    expect(hhmmToMinutes('8:30')).toBeNull();
  });
});
