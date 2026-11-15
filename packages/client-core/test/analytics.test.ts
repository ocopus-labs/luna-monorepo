import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  ANALYTICS_PRESETS,
  REPORTS_DEFAULT_PRESET,
  analyticsPeriodFromParams,
  dateKey,
  analyticsPresetPeriod,
  bucketLabel,
  bucketLongLabel,
  chartHours,
  compareFromParams,
  comparisonLabel,
  deltaView,
  effectiveCompare,
  heatmapView,
  lowStockWords,
  minutesWords,
  pointsWords,
  stepAnalyticsPeriod,
} from '../src';

describe('comparison labels (analytics-brief D4)', () => {
  it('today reads as the same weekday last week up to now', () => {
    // 10 Oct 2026 is a Saturday; the comparison day is 3 Oct, also a Saturday.
    expect(
      comparisonLabel({
        mode: 'same_weekday',
        from: '2026-10-03',
        to: '2026-10-03',
        cutoff: '14:05',
      }),
    ).toBe('vs last Sat by 14:05');
  });

  it('keys are business days, so the browser zone never shifts the weekday', () => {
    const before = process.env.TZ;
    for (const tz of ['Asia/Kolkata', 'America/Los_Angeles']) {
      process.env.TZ = tz;
      expect(
        comparisonLabel({
          mode: 'same_weekday',
          from: '2026-10-02',
          to: '2026-10-02',
          cutoff: '09:30',
        }),
      ).toBe('vs last Fri by 09:30');
    }
    process.env.TZ = before;
  });

  it('another day or a range reads as the previous period', () => {
    expect(
      comparisonLabel({
        mode: 'previous_period',
        from: '2026-10-08',
        to: '2026-10-08',
        cutoff: null,
      }),
    ).toBe('vs Thu, 8 Oct');
    expect(
      comparisonLabel({
        mode: 'previous_period',
        from: '2026-09-27',
        to: '2026-10-03',
        cutoff: null,
      }),
    ).toBe('vs previous 7 days');
  });
});

describe('deltaView', () => {
  it('states direction and amount in words, tone by meaning', () => {
    expect(deltaView({ previous: 100, change: 12, changePct: 12 })).toEqual({
      direction: 'up',
      amount: '12%',
      tone: 'success',
    });
    expect(deltaView({ previous: 100, change: -4.5, changePct: -4.5 })).toMatchObject({
      direction: 'down',
      amount: '4.5%',
      tone: 'destructive',
    });
    // More refunds is worse.
    expect(
      deltaView({ previous: 10, change: 5, changePct: 50 }, { higherIsBetter: false })?.tone,
    ).toBe('destructive');
  });

  it('a zero base is "new", never an infinite percentage', () => {
    expect(deltaView({ previous: 0, change: 250, changePct: null })?.amount).toBe('new');
    expect(deltaView({ previous: 0, change: 0, changePct: null })?.direction).toBe('flat');
    expect(deltaView(null)).toBeNull();
  });
});

describe('chartHours', () => {
  const empty = Array.from({ length: 24 }, (_, hour) => ({ hour, orders: 0, previousOrders: 0 }));
  it('pads trading hours by one and includes the current hour', () => {
    expect(chartHours(empty, { first: 9, last: 21 }, 14)).toEqual(
      Array.from({ length: 15 }, (_, i) => 8 + i),
    );
    expect(chartHours(empty, { first: 9, last: 21 }, 23).at(-1)).toBe(23);
  });

  it('widens to any hour with orders and defaults to 08–22', () => {
    const late = empty.map((b) => (b.hour === 1 ? { ...b, previousOrders: 2 } : b));
    expect(chartHours(late, { first: 9, last: 21 }, null)[0]).toBe(1);
    expect(chartHours(empty, null, null)).toEqual(Array.from({ length: 15 }, (_, i) => 8 + i));
  });
});

describe('words', () => {
  it('minutes and low-stock lines', () => {
    expect(minutesWords(18)).toBe('18 min');
    expect(minutesWords(65)).toBe('1 h 05 min');
    expect(
      lowStockWords([
        { name: 'Paneer', quantity: 0.4, unit: 'kg' },
        { name: 'Milk', quantity: 2, unit: 'l' },
        { name: 'Cups', quantity: 40, unit: 'piece' },
        { name: 'Rice', quantity: 1, unit: 'kg' },
      ]),
    ).toBe('Paneer 0.4 kg, Milk 2 L, Cups 40');
  });
});

describe('no client-side money arithmetic (FIN-FR-38)', () => {
  it('the analytics view models never reduce over values', () => {
    for (const f of [
      '../src/analytics/api.ts',
      '../src/analytics/home.ts',
      '../src/analytics/page.ts',
    ]) {
      const src = readFileSync(new URL(f, import.meta.url), 'utf8');
      expect(src).not.toMatch(/\.reduce\(/);
    }
  });
});

describe('analytics page range and compare (an09, an19)', () => {
  const today = '2026-10-10';
  const params = (q: string) => new URLSearchParams(q);

  it('opens on the last 7 days (CQ-21); rolling presets are listed and labelled as such', () => {
    expect(analyticsPeriodFromParams(params(''), today)).toEqual({
      from: '2026-10-04',
      to: '2026-10-10',
      preset: 'last_7_days',
    });
    expect(ANALYTICS_PRESETS.map((p) => p.label)).toEqual([
      'Today',
      'Yesterday',
      'Last 7 days',
      'Last 30 days',
      'This week',
      'This month',
      'Last month',
    ]);
    expect(analyticsPresetPeriod('last_7_days', today)).toMatchObject({ from: '2026-10-04' });
  });

  it('a URL range reads back as its preset; an invalid one falls back', () => {
    expect(analyticsPeriodFromParams(params('from=2026-10-04&to=2026-10-10'), today).preset).toBe(
      'last_7_days',
    );
    expect(analyticsPeriodFromParams(params('from=2026-10-10&to=2026-10-01'), today).preset).toBe(
      'last_7_days',
    );
    // More than 366 days is not a range the API accepts.
    expect(analyticsPeriodFromParams(params('from=2025-01-01&to=2026-10-10'), today).preset).toBe(
      'last_7_days',
    );
  });

  it('CQ-21: Reports open on today, the business day on the business clock', () => {
    // 01:30 on 15 Nov in India is still 14 Nov in UTC and 14 Nov in New York.
    const now = Date.parse('2026-11-14T20:00:00Z');
    const kolkata = dateKey(now, { timeZone: 'Asia/Kolkata' });
    expect(kolkata).toBe('2026-11-15');
    expect(analyticsPeriodFromParams(params(''), kolkata, REPORTS_DEFAULT_PRESET)).toEqual({
      from: '2026-11-15',
      to: '2026-11-15',
      preset: 'today',
    });
    const ny = dateKey(now, { timeZone: 'America/New_York' });
    expect(analyticsPeriodFromParams(params(''), ny, REPORTS_DEFAULT_PRESET)).toMatchObject({
      from: '2026-11-14',
      to: '2026-11-14',
    });
    // A range in the URL still wins over the page default.
    expect(
      analyticsPeriodFromParams(
        params('from=2026-11-03&to=2026-11-09'),
        kolkata,
        REPORTS_DEFAULT_PRESET,
      ),
    ).toMatchObject({ from: '2026-11-03', to: '2026-11-09' });
  });

  it('rolling ranges step by their length and never past today', () => {
    const p = analyticsPresetPeriod('last_7_days', today);
    expect(stepAnalyticsPeriod(p, -1, today)).toEqual({
      from: '2026-09-27',
      to: '2026-10-03',
      preset: 'custom',
    });
    expect(stepAnalyticsPeriod(p, 1, today)).toBeNull();
  });

  it('compare=week only for up to 7 days; the default follows the server', () => {
    const week = { from: '2026-10-04', to: '2026-10-10' };
    const month = { from: '2026-09-11', to: '2026-10-10' };
    expect(compareFromParams(params('compare=week'), week)).toBe('week');
    expect(compareFromParams(params('compare=week'), month)).toBeNull();
    expect(compareFromParams(params('compare=prev'), month)).toBe('prev');
    expect(compareFromParams(params('compare=junk'), month)).toBeNull();
    expect(effectiveCompare(null, { from: today, to: today }, today)).toBe('week');
    expect(effectiveCompare(null, month, today)).toBe('prev');
  });

  it('comparison words for week and open ranges', () => {
    expect(
      comparisonLabel({
        mode: 'previous_week',
        from: '2026-09-27',
        to: '2026-10-03',
        cutoff: '14:05',
      }),
    ).toBe('vs the same days last week, up to 14:05');
    expect(
      comparisonLabel({
        mode: 'previous_period',
        from: '2026-10-09',
        to: '2026-10-09',
        cutoff: '14:05',
      }),
    ).toBe('vs Fri, 9 Oct by 14:05');
    expect(
      comparisonLabel({
        mode: 'previous_period',
        from: '2026-08-12',
        to: '2026-09-10',
        cutoff: null,
      }),
    ).toBe('vs previous 30 days');
  });

  it('heatmap axes: Monday first, trading hours padded by one', () => {
    const cells = [];
    for (let weekday = 1; weekday <= 7; weekday++) {
      for (let hour = 0; hour < 24; hour++) {
        cells.push({ weekday, hour, orders: hour >= 11 && hour <= 21 ? 1 : 0, value: 0 });
      }
    }
    const v = heatmapView({ cells });
    expect(v.rows[0]).toEqual({ id: 'd-1', label: 'Mon', longLabel: 'Monday' });
    expect(v.hours[0]).toBe(10);
    expect(v.hours.at(-1)).toBe(22);
    expect(v.columns[0]).toEqual({ id: 'h-10', label: '10', longLabel: '10:00' });
    expect(heatmapView({ cells: [] }).hours).toHaveLength(15);
  });

  it('bucket and rate words', () => {
    expect(bucketLabel({ from: '2026-10-08', to: '2026-10-08' })).toBe('8 Oct');
    expect(bucketLabel({ from: '2026-10-01', to: '2026-10-07' })).toBe('1 – 7 Oct');
    expect(bucketLabel({ from: '2026-09-29', to: '2026-10-05' })).toBe('29 Sept – 5 Oct');
    expect(bucketLongLabel({ from: '2026-10-08', to: '2026-10-08' })).toBe('Thu, 8 Oct');
    expect(pointsWords(-1.24)).toBe('1.2 pts');
  });
});
