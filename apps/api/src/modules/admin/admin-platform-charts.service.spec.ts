/**
 * The admin console's chart reads (UI-4g) against a real Postgres (PGlite)
 * with the service's own SQL: IST day edges, zero days present, the 366-day
 * cap, deleted businesses left out, no live subscription = Free, and the
 * funnel cohort counted once per business.
 */
import { BadRequestException } from '@nestjs/common';
import { PGlite } from '@electric-sql/pglite';
import { Prisma } from '@prisma/client';
import {
  AdminPlatformChartsService,
  DAILY_MAX_DAYS,
  dailyRange,
  dayKeys,
} from './admin-platform-charts.service';

let db: PGlite;
const ist = (s: string) => new Date(`${s}+05:30`);
const NOW = ist('2026-11-03T15:00:00');

function service() {
  const prisma = {
    $queryRaw: async <T>(q: Prisma.Sql) =>
      (await db.query(q.text, q.values)).rows as T,
  };
  return new AdminPlatformChartsService(prisma as never);
}

beforeAll(async () => {
  db = new PGlite();
  await db.exec(`
    CREATE TABLE platform_audit_logs (id text PRIMARY KEY, created_at timestamp(3) NOT NULL);
    CREATE TABLE webhook_events (id text PRIMARY KEY, status text NOT NULL, created_at timestamp(3) NOT NULL);
    CREATE TABLE businesses (id text PRIMARY KEY, status text NOT NULL, address jsonb NOT NULL DEFAULT '{}',
      onboarding_completed_at timestamp(3), created_at timestamp(3) NOT NULL);
    CREATE TABLE subscription_plans (id text PRIMARY KEY, slug text NOT NULL, display_name text NOT NULL);
    CREATE TABLE subscriptions (id text PRIMARY KEY, business_id text NOT NULL, plan_id text NOT NULL,
      status text NOT NULL, source text NOT NULL, currency text NOT NULL DEFAULT 'INR',
      recurring_amount_paise int);
    CREATE TABLE orders (id text PRIMARY KEY, business_id text NOT NULL, invoiced_at timestamp(3));
  `);
  const ins = (table: string, cols: string[], rows: unknown[][]) =>
    Promise.all(
      rows.map((r) =>
        db.query(
          `INSERT INTO ${table} (${cols.join(',')}) VALUES (${cols.map((_, i) => `$${i + 1}`).join(',')})`,
          r,
        ),
      ),
    );
  await ins(
    'platform_audit_logs',
    ['id', 'created_at'],
    [
      ['a1', ist('2026-11-01T00:05:00')], // 1 Nov IST (31 Oct UTC)
      ['a2', ist('2026-11-01T23:55:00')],
      ['a3', ist('2026-11-03T09:00:00')],
      ['a4', ist('2026-10-31T23:59:00')], // 31 Oct IST
      ['a5', ist('2026-11-04T00:01:00')], // tomorrow: out
    ],
  );
  await ins(
    'webhook_events',
    ['id', 'status', 'created_at'],
    [
      ['w1', 'processed', ist('2026-11-02T10:00:00')],
      ['w2', 'failed', ist('2026-11-02T11:00:00')],
      ['w3', 'needs_attention', ist('2026-11-02T12:00:00')],
      ['w4', 'processed', ist('2026-11-03T01:00:00')],
    ],
  );
  await ins(
    'subscription_plans',
    ['id', 'slug', 'display_name'],
    [
      ['p-pro', 'pro', 'Pro'],
      ['p-free', 'free', 'Free'],
    ],
  );
  const d = (s: string) => ist(`${s}T12:00:00`);
  await ins(
    'businesses',
    ['id', 'status', 'address', 'onboarding_completed_at', 'created_at'],
    [
      [
        'b1',
        'active',
        JSON.stringify({ state: 'MH' }),
        d('2026-10-01'),
        d('2026-10-01'),
      ],
      [
        'b2',
        'active',
        JSON.stringify({ state: 'Maharashtra' }),
        d('2026-10-02'),
        d('2026-10-02'),
      ],
      [
        'b3',
        'suspended',
        JSON.stringify({ state: 'KA' }),
        null,
        d('2026-10-03'),
      ],
      ['b4', 'active', JSON.stringify({ state: ' ' }), null, d('2025-01-01')], // old: out of the cohort
      [
        'b5',
        'deleted',
        JSON.stringify({ state: 'KA' }),
        d('2026-10-04'),
        d('2026-10-04'),
      ], // never counted
      ['b6', 'active', '{}', null, d('2026-10-20')], // pays, never sold
      ['b7', 'active', '{}', null, d('2026-10-21')], // sold; a USD gateway row
      ['b8', 'active', '{}', null, d('2026-10-22')], // sold; a gateway row charging nothing
    ],
  );
  await ins(
    'subscriptions',
    [
      'id',
      'business_id',
      'plan_id',
      'status',
      'source',
      'currency',
      'recurring_amount_paise',
    ],
    [
      ['s1', 'b1', 'p-pro', 'active', 'razorpay', 'INR', 49_900],
      ['s1-old', 'b1', 'p-pro', 'canceled', 'razorpay', 'INR', 49_900], // not live
      ['s2', 'b2', 'p-pro', 'trialing', 'trial', 'INR', null],
      ['s3', 'b3', 'p-free', 'active', 'free', 'INR', null],
      ['s5', 'b5', 'p-pro', 'active', 'razorpay', 'INR', 49_900],
      ['s6', 'b6', 'p-pro', 'active', 'razorpay', 'INR', 49_900],
      ['s7', 'b7', 'p-pro', 'active', 'razorpay', 'USD', 900], // not the platform currency
      ['s8', 'b8', 'p-pro', 'past_due', 'razorpay', 'INR', 0], // no recurring amount
    ],
  );
  await ins(
    'orders',
    ['id', 'business_id', 'invoiced_at'],
    [
      ['o1', 'b1', d('2026-10-05')],
      ['o2', 'b1', d('2026-10-06')], // two sales: one business
      ['o3', 'b2', null], // never invoiced
      ['o7', 'b7', d('2026-10-23')],
      ['o8', 'b8', d('2026-10-23')],
    ],
  );
});

afterAll(async () => {
  await db.close();
});

describe('dailyRange', () => {
  it('defaults to the last 30 IST days and never passes today', () => {
    expect(dailyRange({}, NOW)).toEqual({
      from: '2026-10-05',
      to: '2026-11-03',
    });
    expect(dailyRange({ from: '2026-11-01', to: '2026-12-31' }, NOW).to).toBe(
      '2026-11-03',
    );
  });

  it('refuses a reversed or too long range', () => {
    expect(() =>
      dailyRange({ from: '2026-11-03', to: '2026-11-01' }, NOW),
    ).toThrow(BadRequestException);
    expect(() =>
      dailyRange({ from: '2024-01-01', to: '2026-11-03' }, NOW),
    ).toThrow(BadRequestException);
    const from = dayKeys({ from: '2025-11-03', to: '2026-11-03' });
    expect(from.length).toBe(DAILY_MAX_DAYS);
    expect(() =>
      dailyRange({ from: '2025-11-03', to: '2026-11-03' }, NOW),
    ).not.toThrow();
  });
});

describe('range error codes (registered in ERROR_CODES)', () => {
  const codeOf = (fn: () => unknown): unknown => {
    try {
      fn();
    } catch (e) {
      return ((e as BadRequestException).getResponse() as { code?: string })
        .code;
    }
    return null;
  };
  it('a bad day is INVALID_DATE; reversed or too long is INVALID_DATE_RANGE', () => {
    expect(codeOf(() => dailyRange({ to: '2026-02-30' }, NOW))).toBe(
      'INVALID_DATE',
    );
    expect(
      codeOf(() => dailyRange({ from: '2026-11-03', to: '2026-11-01' }, NOW)),
    ).toBe('INVALID_DATE_RANGE');
    expect(
      codeOf(() => dailyRange({ from: '2024-01-01', to: '2026-11-03' }, NOW)),
    ).toBe('INVALID_DATE_RANGE');
  });
});

describe('impossible days', () => {
  it('are a 400 before any SQL runs', () => {
    expect(() => dailyRange({ from: '2026-13-01' }, NOW)).toThrow(
      BadRequestException,
    );
    expect(() => dailyRange({ to: '2026-02-30' }, NOW)).toThrow(
      BadRequestException,
    );
    expect(() => dailyRange({ from: '0001-01-01' }, NOW)).toThrow(
      BadRequestException,
    );
  });
});

describe('daily', () => {
  it('counts per IST day with zero days present', async () => {
    const r = await service().daily(
      { from: '2026-10-31', to: '2026-11-03' },
      NOW,
    );
    expect(r.days).toEqual([
      {
        day: '2026-10-31',
        auditEntries: 1,
        webhooksReceived: 0,
        webhooksFailed: 0,
      },
      {
        day: '2026-11-01',
        auditEntries: 2,
        webhooksReceived: 0,
        webhooksFailed: 0,
      },
      {
        day: '2026-11-02',
        auditEntries: 0,
        webhooksReceived: 3,
        webhooksFailed: 2,
      },
      {
        day: '2026-11-03',
        auditEntries: 1,
        webhooksReceived: 1,
        webhooksFailed: 0,
      },
    ]);
  });
});

describe('mix', () => {
  it('counts businesses by live plan and state, deleted left out', async () => {
    const r = await service().mix(NOW);
    expect(r.byPlan).toEqual([
      { slug: 'pro', name: 'Pro', businesses: 5 }, // b1, b2 (trial), b6, b7, b8
      { slug: 'free', name: 'Free', businesses: 2 }, // b3 on Free + b4 with no live row
    ]);
    expect(r.byState).toEqual(
      expect.arrayContaining([
        { state: 'MH', businesses: 1 },
        { state: 'Maharashtra', businesses: 1 },
        { state: 'KA', businesses: 1 },
        { state: null, businesses: 4 }, // blank and missing
      ]),
    );
    expect(r.byState.reduce((n, s) => n + s.businesses, 0)).toBe(7);
  });

  it('the funnel follows the last 90 days of new businesses', async () => {
    const r = await service().mix(NOW);
    expect(r.funnel).toEqual({
      days: 90,
      created: 6, // b1, b2, b3, b6, b7, b8
      firstSale: 3, // b1, b7, b8
      // b1 only: b6 never sold; b7 pays in USD and b8 pays nothing, so
      // the overview's paying rule (`mrrOfRow`) leaves them out too.
      paying: 1,
    });
  });
});
