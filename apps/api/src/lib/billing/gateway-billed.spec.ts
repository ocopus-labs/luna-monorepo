import { readFileSync, readdirSync, statSync } from 'fs';
import { join, relative, sep } from 'path';
import {
  GATEWAY_BILLED_SOURCES,
  gatewayOfRow,
  gatewaySubscriptionIdOf,
  hasGatewaySubscription,
  isDodoRow,
  isGatewayBilled,
  isRazorpayRow,
} from './gateway-billed';
import { entitlementKindOf } from './entitlement';
import { mrrOfRow } from './mrr';

/**
 * BE-RZP-03 / brief R10: before Razorpay "paid" was spelled `source ===
 * 'dodo'` all over the API, and a Razorpay row read through any of those
 * places counted as Free. The helper answers it once; the scan below fails
 * the build if the raw check comes back.
 */
describe('isGatewayBilled', () => {
  it('Dodo and Razorpay rows are gateway-billed; nothing else is', () => {
    expect(GATEWAY_BILLED_SOURCES).toEqual(['dodo', 'razorpay']);
    for (const source of ['dodo', 'razorpay']) {
      expect(isGatewayBilled({ source })).toBe(true);
    }
    for (const source of ['free', 'trial', 'comp', 'admin', 'none']) {
      expect(isGatewayBilled({ source })).toBe(false);
    }
    expect(isGatewayBilled(null)).toBe(false);
  });

  it('the gateway and its subscription id come from the row, never a global', () => {
    const dodo = {
      source: 'dodo',
      dodoSubscriptionId: 'sub_d',
      razorpaySubscriptionId: null,
    };
    const rzp = {
      source: 'razorpay',
      dodoSubscriptionId: null,
      razorpaySubscriptionId: 'sub_r',
    };
    expect(gatewayOfRow(dodo)).toBe('dodo');
    expect(gatewayOfRow(rzp)).toBe('razorpay');
    expect(gatewaySubscriptionIdOf(dodo)).toBe('sub_d');
    expect(gatewaySubscriptionIdOf(rzp)).toBe('sub_r');
    expect(isDodoRow(rzp)).toBe(false);
    expect(isRazorpayRow(rzp)).toBe(true);
    expect(isDodoRow(dodo)).toBe(true);
    // A source without its id is not billed by anyone (fail closed).
    expect(
      hasGatewaySubscription({
        source: 'razorpay',
        razorpaySubscriptionId: null,
      }),
    ).toBe(false);
    expect(
      gatewayOfRow({ source: 'comp', dodoSubscriptionId: 'sub_x' }),
    ).toBeNull();
  });

  it('a Razorpay row is paid and counts toward MRR like a Dodo row', () => {
    const now = new Date('2026-11-05T00:00:00Z');
    const row = {
      status: 'active',
      source: 'razorpay',
      trialEnd: null,
      compUntil: null,
      pastDueEndsAt: null,
      cancelAtPeriodEnd: false,
      currentPeriodEnd: new Date('2026-12-01T00:00:00Z'),
      dodoSubscriptionId: null,
      razorpaySubscriptionId: 'sub_r',
      recurringAmountPaise: 69900,
      billingInterval: 'month',
    };
    expect(entitlementKindOf(row, now)).toBe('paid');
    expect(mrrOfRow(row)).toBe(69900);
    // A mandate cancelled from the UPI app keeps the paid period.
    expect(entitlementKindOf({ ...row, status: 'canceled' }, now)).toBe('paid');
    expect(
      entitlementKindOf(
        { ...row, status: 'canceled' },
        new Date('2026-12-02T00:00:00Z'),
      ),
    ).toBe('free');
  });
});

describe('no raw `source === "dodo"` entitlement checks (BE-RZP-03 guard)', () => {
  const SRC = join(__dirname, '..', '..');
  /** Raw spellings of "is this a paid row?" that skip the helper. */
  const PATTERNS = [
    /source\s*[!=]==?\s*['"]dodo['"]/,
    /['"]dodo['"]\s*[!=]==?\s*[\w.?]*source\b/,
    /\bsource:\s*['"]dodo['"]/,
    /dodoSubscriptionId:\s*\{\s*not:\s*null\s*\}/,
  ];
  /** The helper itself, the Dodo adapter, and tests. */
  const ALLOWED = [
    `lib${sep}billing${sep}gateway-billed.ts`,
    `modules${sep}subscription${sep}dodo${sep}`,
  ];

  function walk(dir: string, out: string[] = []): string[] {
    for (const name of readdirSync(dir)) {
      const p = join(dir, name);
      if (statSync(p).isDirectory()) walk(p, out);
      else if (p.endsWith('.ts') && !p.endsWith('.spec.ts')) out.push(p);
    }
    return out;
  }

  it('every remaining Dodo-only line is marked `dodo-only`', () => {
    const offenders: string[] = [];
    for (const file of walk(SRC)) {
      const rel = relative(SRC, file);
      if (ALLOWED.some((a) => rel.startsWith(a) || rel === a)) continue;
      readFileSync(file, 'utf8')
        .split('\n')
        .forEach((line, i) => {
          if (line.trim().startsWith('*') || line.trim().startsWith('//'))
            return;
          if (line.includes('dodo-only')) return;
          if (PATTERNS.some((re) => re.test(line))) {
            offenders.push(`${rel}:${i + 1}: ${line.trim()}`);
          }
        });
    }
    expect(offenders).toEqual([]);
  });

  it('the scan catches the raw check (self-test)', () => {
    const bad = [
      "if (row.source === 'dodo') return 0;",
      "where: { source: 'dodo' }",
      'dodoSubscriptionId: { not: null },',
    ];
    for (const line of bad) {
      expect(PATTERNS.some((re) => re.test(line))).toBe(true);
    }
    expect(
      PATTERNS.some((re) => re.test('if (isGatewayBilled(row)) return 0;')),
    ).toBe(false);
  });
});
