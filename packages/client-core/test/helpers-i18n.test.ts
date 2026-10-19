import { afterEach, describe, expect, it } from 'vitest';
import { overwriteGetLocale } from '@ocopus/i18n/runtime';
import {
  ANALYTICS_PRESETS,
  FILING_PRESETS,
  PERIOD_PRESETS,
  TRIAL_INELIGIBLE_COPY,
  billingStatusView,
  comparisonLabel,
  daysLeftLabel,
  discountWords,
  formatPoints,
  formatQuantity,
  minutesWords,
  monthName,
  periodLabel,
  weekdayOf,
} from '../src';

/**
 * i18n PR 5: client-core helpers that back-office screens show speak the UI
 * language; English stays as it was (each helper's own test asserts it) and
 * digits stay Western / en-IN.
 */
type Ui = 'en' | 'hi' | 'mr';
const setUi = (locale: Ui) => overwriteGetLocale(() => locale);
afterEach(() => setUi('en'));

describe('helpers follow the UI language', () => {
  it('period presets and labels are getters, read in the current language', () => {
    expect(PERIOD_PRESETS.map((p) => p.label)).toEqual([
      'Today',
      'Yesterday',
      'This week',
      'This month',
      'Last month',
    ]);
    setUi('hi');
    expect(PERIOD_PRESETS[0]!.label).toBe('आज');
    expect(ANALYTICS_PRESETS.find((p) => p.id === 'last_7_days')!.label).toBe('पिछले 7 दिन');
    expect(FILING_PRESETS.find((p) => p.id === 'this_fy')!.label).not.toMatch(/[A-Za-z]/);
    expect(periodLabel({ from: '2026-10-08', to: '2026-10-08' }, '2026-10-08')).toMatch(/^आज, 8 /);
    setUi('mr');
    expect(PERIOD_PRESETS[1]!.label).toBe('काल');
  });

  it('dates use local month and day names with Western digits', () => {
    setUi('hi');
    expect(monthName('2026-10')).toMatch(/^अक्टूबर 2026$/);
    expect(weekdayOf('2026-10-09')).not.toMatch(/[A-Za-z०-९]/);
  });

  it('comparison, minutes, discount and points', () => {
    setUi('hi');
    expect(
      comparisonLabel({
        mode: 'previous_period',
        from: '2026-10-01',
        to: '2026-10-07',
        cutoff: null,
      } as never),
    ).toBe('पिछले 7 दिनों से तुलना');
    expect(minutesWords(65)).toBe('1 घं 05 मि');
    expect(discountWords({ type: 'percentage', value: 15 }, String)).toBe('15% छूट');
    expect(formatPoints(1250)).toBe('1,250 पॉइंट्स');
    // A printed bill passes en-IN: English unit, en-IN digits.
    expect(formatPoints(125000, { locale: 'en-IN' })).toBe('1,25,000 pts');
    setUi('mr');
    expect(daysLeftLabel('4.7')).toBe('4.7 दिवस');
    expect(formatQuantity('24000', 'pc', 'dozen')).toBe('2,000 डझन');
  });

  it('billing words', () => {
    setUi('mr');
    expect(TRIAL_INELIGIBLE_COPY.gstin_used).toContain('GSTIN');
    expect(TRIAL_INELIGIBLE_COPY.gstin_used).not.toMatch(/free trial/);
    const view = billingStatusView({
      status: 'active',
      entitled: 'paid',
      source: 'gateway',
      cancelAtPeriodEnd: false,
      currentPeriodEnd: null,
      trialEndsAt: null,
      compUntil: null,
    } as never);
    expect(view.label).toBe('सुरू');
  });
});
