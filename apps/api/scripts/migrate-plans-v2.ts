/**
 * Plans v2, part two (pricing-research/RECOMMENDATION.md). Run once per
 * environment AFTER `20261101100000_plans_v2` is applied; that migration
 * retired the v1 rows (`free-v1`, `pro-v1`, `enterprise-v1`) and created the
 * v2 ladder on the canonical slugs. This script moves the subscriptions:
 *
 *   1. move   every live (trialing / active / past due / on hold) row on a
 *             retired row moves to its family's v2 row, and a scheduled
 *             change to a retired row is pointed at its v2 row:
 *               old Free       -> Free
 *               old Pro        -> Pro (cheaper; the period, trial end and
 *                                 comp end are kept, nothing is charged)
 *               old Enterprise -> Enterprise
 *             Gateway-billed rows (a Dodo subscription) are NOT moved: the
 *             gateway still bills the v1 product, and its next webhook would
 *             put the row back on the plan that owns that product. They stay
 *             on the retired row (same tier) and are listed for the Razorpay
 *             migration, where they move with a new mandate.
 *   2. grace  open the 7-day read-only grace (`BILLING_FEATURE_GRACE_DAYS`)
 *             for businesses whose switched-on features their plan no longer
 *             grants under the v2 tiers (e.g. a Free business with inventory
 *             or QR ordering on, or more than 2 Free picks). The hourly
 *             expiry job switches them off when the window ends, keeping the
 *             oldest picks. An open window is never extended.
 *
 * **Dry run by default**: it reads and prints the report only. Pass
 * `--apply` to change anything. **Idempotent**: a moved row is no longer on a
 * retired plan and an open grace window is skipped, so it can be run again.
 * Output is counts only: no ids, names or emails.
 *
 *   TS_NODE_COMPILER_OPTIONS='{"rootDir":"."}' pnpm --filter api exec \
 *     ts-node -r tsconfig-paths/register --transpile-only \
 *     scripts/migrate-plans-v2.ts [--apply] [--step move|grace] [--limit N]
 *
 * Never calls a payment gateway. Caches: the feature guard's cached tier
 * and the web context catch up within their TTL (5 minutes).
 */
import 'reflect-metadata';
import { PrismaPg } from '@prisma/adapter-pg';
import { PrismaClient } from '@prisma/client';
import {
  DAY_MS,
  LIVE_STATUSES,
  billingConfig,
  resolveEntitlement,
} from 'src/lib/billing';
import { SubscriptionService } from 'src/modules/subscription/subscription.service';
import {
  isGatewayBilled,
  retiredToV2,
} from 'src/lib/billing/plans-v2-migration';

const STEPS = ['move', 'grace'] as const;
type Step = (typeof STEPS)[number];

function arg(name: string): string | undefined {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 ? process.argv[i + 1] : undefined;
}

async function main() {
  const apply = process.argv.includes('--apply');
  const only = arg('step') as Step | undefined;
  if (only && !STEPS.includes(only))
    throw new Error(`--step must be one of ${STEPS.join(', ')}`);
  const limit = Number(arg('limit') ?? 20000);
  const run = (s: Step) => !only || only === s;

  const prisma = new PrismaClient({
    adapter: new PrismaPg({ connectionString: process.env.DATABASE_URL }),
  });
  const counts: Record<string, number> = {};
  const bump = (k: string, n = 1) => (counts[k] = (counts[k] ?? 0) + n);
  const now = new Date();

  try {
    const applied = await prisma.$queryRaw<{ n: number }[]>`
      SELECT count(*)::int AS n FROM _prisma_migrations
      WHERE migration_name = '20261101100000_plans_v2'
        AND finished_at IS NOT NULL AND rolled_back_at IS NULL`;
    if (!applied[0]?.n) {
      throw new Error(
        'Apply 20261101100000_plans_v2 first (prisma db execute + migrate resolve).',
      );
    }

    const plans = await prisma.subscriptionPlan.findMany({
      select: { id: true, slug: true, status: true },
    });
    const map = retiredToV2(plans);
    const slugOf = new Map(plans.map((p) => [p.id, p.slug]));
    bump('retired_plan_rows', map.size);

    // 1. Move live subscriptions -------------------------------------------
    if (run('move')) {
      const rows = await prisma.subscription.findMany({
        where: {
          status: { in: [...LIVE_STATUSES] },
          OR: [
            { planId: { in: [...map.keys()] } },
            { pendingPlanId: { in: [...map.keys()] } },
          ],
        },
        select: {
          id: true,
          planId: true,
          pendingPlanId: true,
          status: true,
          source: true,
          dodoSubscriptionId: true,
        },
        take: limit,
      });
      for (const row of rows) {
        const from = slugOf.get(row.planId) ?? '?';
        const target = map.get(row.planId);
        const pendingTarget = row.pendingPlanId
          ? map.get(row.pendingPlanId)
          : undefined;
        if (isGatewayBilled(row)) {
          bump(`kept_gateway_billed ${from} ${row.status}/${row.source}`);
          continue;
        }
        const key = `move ${from} -> ${target?.slug ?? from} ${row.status}/${row.source}`;
        bump(key);
        if (pendingTarget) bump(`pending_repointed -> ${pendingTarget.slug}`);
        if (!apply) continue;
        // Only the plan pointers change: period, trial end, comp end, source
        // and status are kept, so nothing is charged or extended.
        await prisma.subscription.update({
          where: { id: row.id },
          data: {
            ...(target ? { planId: target.id } : {}),
            ...(pendingTarget ? { pendingPlanId: pendingTarget.id } : {}),
          },
        });
      }
    }

    // 2. Feature grace for what the v2 tiers no longer grant ---------------
    if (run('grace')) {
      const businesses = await prisma.restaurant.findMany({
        where: { status: { not: 'deleted' } },
        select: {
          id: true,
          type: true,
          enabledFeatures: true,
          featureGraceExpiresAt: true,
        },
        take: limit,
      });
      const graceMs = billingConfig().featureGraceDays * DAY_MS;
      for (const biz of businesses) {
        const { tier } = await resolveEntitlement(prisma, biz.id, now);
        const kept = SubscriptionService.featuresWithinTier(biz, tier);
        if (kept.length === biz.enabledFeatures.length) continue;
        for (const slug of biz.enabledFeatures) {
          if (!kept.includes(slug)) bump(`grace_drops ${tier} ${slug}`);
        }
        if (biz.featureGraceExpiresAt && biz.featureGraceExpiresAt > now) {
          bump('grace_already_open');
          continue;
        }
        bump(`grace_opened ${tier}`);
        if (!apply) continue;
        await prisma.restaurant.update({
          where: { id: biz.id },
          data: { featureGraceExpiresAt: new Date(now.getTime() + graceMs) },
        });
      }
    }

    process.stdout.write(
      apply ? 'APPLIED\n' : 'DRY RUN (pass --apply to change anything)\n',
    );
    for (const [k, v] of Object.entries(counts).sort()) {
      process.stdout.write(`  ${k}: ${v}\n`);
    }
  } finally {
    await prisma.$disconnect();
  }
}

if (require.main === module) {
  main().catch((err) => {
    process.stderr.write(`${err instanceof Error ? err.message : err}\n`);
    process.exit(1);
  });
}
