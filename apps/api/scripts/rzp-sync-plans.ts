/**
 * Razorpay plan ids for our plan rows (billing-razorpay brief BE-RZP-04).
 * The same step as `POST /api/v1/admin/billing/razorpay/plans/sync`, for an
 * operator shell. Uses Ocopus Labs' own billing account (`RZP_BILLING_KEY_ID` /
 * `_SECRET`), never the tenants' `RAZORPAY_*`; the key/mode guard applies
 * (live keys refused outside production, test keys need
 * `RZP_BILLING_ALLOW_TEST_KEYS=true`).
 *
 * For each active paid plan and interval it verifies a stored id, adopts an
 * explicit id or an existing Razorpay plan with the same period and amount
 * (price x 1.18, so plans made by hand in the dashboard aren't duplicated),
 * or creates one. Razorpay plans can't be deleted: **dry run by default**.
 *
 *   TS_NODE_COMPILER_OPTIONS='{"rootDir":"."}' pnpm --filter api exec \
 *     ts-node -r tsconfig-paths/register --transpile-only \
 *     scripts/rzp-sync-plans.ts [--apply] [--yearly] \
 *     [--plan growth:month=plan_XXXXXXXXXXXXXX ...]
 *
 * Prints slugs, intervals, actions and plan ids (not secret). Never prints a
 * key. Clear the plan cache (or wait 5 minutes) for the plans page to show
 * the plans on sale.
 */
import 'reflect-metadata';
import { PrismaPg } from '@prisma/adapter-pg';
import { PrismaClient } from '@prisma/client';
import { RazorpayBillingClient } from 'src/modules/subscription/razorpay/razorpay-billing.client';
import { syncRzpPlans } from 'src/modules/subscription/razorpay/rzp-plan-sync';

function explicitPlans(): Record<
  string,
  Partial<Record<'month' | 'year', string>>
> {
  const out: Record<string, Partial<Record<'month' | 'year', string>>> = {};
  process.argv.forEach((arg, i) => {
    if (arg !== '--plan') return;
    const spec = process.argv[i + 1] ?? '';
    const m = /^([a-z0-9-]+):(month|year)=(plan_[A-Za-z0-9]{14})$/.exec(spec);
    if (!m)
      throw new Error(`--plan expects slug:month|year=plan_…, got "${spec}"`);
    (out[m[1]] ??= {})[m[2] as 'month' | 'year'] = m[3];
  });
  return out;
}

async function main() {
  const apply = process.argv.includes('--apply');
  const gateway = new RazorpayBillingClient();
  const prisma = new PrismaClient({
    adapter: new PrismaPg({ connectionString: process.env.DATABASE_URL }),
  });
  try {
    const res = await syncRzpPlans(prisma, gateway, {
      dryRun: !apply,
      includeYearly: process.argv.includes('--yearly') ? true : undefined,
      explicit: explicitPlans(),
    });
    console.log(
      `Razorpay ${res.mode} mode, ${res.dryRun ? 'DRY RUN (pass --apply to change)' : 'applied'}`,
    );
    for (const i of res.items) {
      console.log(
        `${i.slug.padEnd(12)} ${i.interval.padEnd(5)} ${String(i.amountPaise).padStart(8)} paise  ${i.action.padEnd(12)} ${i.planId ?? '-'}${i.reason ? `  (${i.reason})` : ''}`,
      );
    }
  } finally {
    await prisma.$disconnect();
  }
}

if (require.main === module) {
  main().catch((err) => {
    console.error(err instanceof Error ? err.message : err);
    process.exit(1);
  });
}
