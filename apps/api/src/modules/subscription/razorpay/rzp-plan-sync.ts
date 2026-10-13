import type { Prisma } from '@prisma/client';
import { YEARLY_BILLING_ENABLED } from '@ocopus/domain';
import {
  billingConfig,
  isRzpPlanId,
  planPricePaise,
  rzpPeriodOf,
  rzpPlanAmountPaise,
  rzpPlanMatches,
  type RzpInterval,
} from 'src/lib/billing';
import { PRODUCT_NAME } from 'src/lib/branding/brand';
import type { BillingGatewayV2, GatewayPlanV2 } from '../billing-gateway';

/**
 * Razorpay plan ids for our plan rows (billing-razorpay brief §11 "Plans",
 * BE-RZP-04). One Razorpay plan per (plan version × interval); Razorpay
 * plans can't be edited or deleted, so this step is careful and idempotent:
 *
 * 1. A row that already has an id is **verified** (exists at Razorpay, same
 *    period, amount and currency), never replaced unless an explicit id is
 *    given and nobody is subscribed on it.
 * 2. An explicit id (admin field or `--plan slug:interval=plan_…`) is
 *    **adopted** after the same check.
 * 3. Otherwise an existing Razorpay plan with the same period, interval,
 *    amount (paise, incl. GST) and currency is **adopted**, so plans made by
 *    hand in the dashboard aren't duplicated. Two candidates are told apart
 *    by `notes.plan_slug`; still ambiguous → reported, nothing created.
 * 4. Only then is a plan **created**, with server-written notes.
 * The origin (`created` | `adopted`) is stored next to the id. Dry run
 * reports what would happen and changes nothing anywhere.
 */

export type PlanSyncAction =
  | 'verified'
  | 'adopted'
  | 'created'
  | 'would_adopt'
  | 'would_create'
  | 'mismatch'
  | 'ambiguous'
  | 'refused';

export interface PlanSyncItem {
  slug: string;
  version: number;
  interval: RzpInterval;
  /** What Razorpay must charge per cycle, incl. GST (paise). */
  amountPaise: number;
  action: PlanSyncAction;
  planId: string | null;
  origin: 'created' | 'adopted' | null;
  reason?: string;
}

export interface PlanSyncOptions {
  dryRun?: boolean;
  /** Yearly plans too (default: only when `YEARLY_BILLING_ENABLED`). */
  includeYearly?: boolean;
  /** Explicit ids to adopt: `{ growth: { month: 'plan_…' } }`. */
  explicit?: Record<string, Partial<Record<RzpInterval, string>>>;
  /** `notes.env` on created plans. */
  env?: string;
}

export interface PlanSyncResult {
  dryRun: boolean;
  mode: 'test' | 'live';
  items: PlanSyncItem[];
}

type SyncPrisma = {
  subscriptionPlan: Pick<
    Prisma.TransactionClient['subscriptionPlan'],
    'findMany' | 'updateMany'
  >;
  subscription: Pick<Prisma.TransactionClient['subscription'], 'count'>;
};

const column = {
  month: { id: 'rzpPlanIdMonthly', origin: 'rzpPlanOriginMonthly' },
  year: { id: 'rzpPlanIdYearly', origin: 'rzpPlanOriginYearly' },
} as const;

async function allGatewayPlans(
  gateway: BillingGatewayV2,
): Promise<GatewayPlanV2[]> {
  const out: GatewayPlanV2[] = [];
  let skip: number | null = 0;
  for (let page = 0; skip !== null && page < 20; page++) {
    const res = await gateway.listPlans({ skip, count: 100 });
    out.push(...res.items);
    skip = res.nextSkip;
  }
  return out;
}

export async function syncRzpPlans(
  prisma: SyncPrisma,
  gateway: BillingGatewayV2,
  opts: PlanSyncOptions = {},
): Promise<PlanSyncResult> {
  const dryRun = !!opts.dryRun;
  const includeYearly = opts.includeYearly ?? YEARLY_BILLING_ENABLED;
  const plans = await prisma.subscriptionPlan.findMany({
    where: { status: 'active' },
    orderBy: { sortOrder: 'asc' },
  });
  const paid = plans.filter(
    (p) => p.slug !== 'free' && Number(p.priceMonthly) > 0,
  );
  const usedIds = new Set(
    plans
      .flatMap((p) => [p.rzpPlanIdMonthly, p.rzpPlanIdYearly])
      .filter((id): id is string => !!id),
  );
  let gatewayPlans: GatewayPlanV2[] | null = null;
  const items: PlanSyncItem[] = [];

  for (const plan of paid) {
    const intervals: RzpInterval[] = ['month'];
    if (includeYearly && planPricePaise(plan, 'year') > 0)
      intervals.push('year');
    for (const interval of intervals) {
      const amountPaise = rzpPlanAmountPaise(planPricePaise(plan, interval));
      const col = column[interval];
      const current = plan[col.id];
      const explicit = opts.explicit?.[plan.slug]?.[interval];
      const base = {
        slug: plan.slug,
        version: plan.version,
        interval,
        amountPaise,
      };
      const want = { interval, amountPaise, currency: plan.currency || 'INR' };

      const check = async (id: string): Promise<string | null> => {
        if (!isRzpPlanId(id))
          return 'not a Razorpay plan id (plan_ + 14 characters)';
        const found = await gateway.describePlan(id);
        if (!found) return 'no such plan at Razorpay';
        if (!rzpPlanMatches(found, want)) {
          return `Razorpay plan bills ${found.amountPaise} paise ${found.period}/${found.interval} ${found.currency}; expected ${amountPaise} paise ${rzpPeriodOf(interval)}/1 ${want.currency}`;
        }
        return null;
      };
      const store = async (
        id: string,
        origin: 'created' | 'adopted',
        replace: string | null,
      ) => {
        const n = await prisma.subscriptionPlan.updateMany({
          where: { id: plan.id, [col.id]: replace },
          data: { [col.id]: id, [col.origin]: origin },
        });
        if (n.count !== 1)
          throw new Error(`plan ${plan.slug} changed while syncing`);
        usedIds.add(id);
      };

      if (current && (!explicit || explicit === current)) {
        const problem = await check(current);
        items.push({
          ...base,
          action: problem ? 'mismatch' : 'verified',
          planId: current,
          origin: (plan[col.origin] as 'created' | 'adopted' | null) ?? null,
          ...(problem ? { reason: problem } : {}),
        });
        continue;
      }

      if (explicit) {
        const subscribed = current
          ? await prisma.subscription.count({
              where: {
                planId: plan.id,
                source: 'razorpay',
                billingInterval: interval,
              },
            })
          : 0;
        const problem =
          subscribed > 0
            ? `frozen: ${subscribed} subscription(s) bill the current plan id`
            : usedIds.has(explicit) && explicit !== current
              ? 'already used by another plan row'
              : await check(explicit);
        if (problem) {
          items.push({
            ...base,
            action: 'refused',
            planId: current,
            origin: null,
            reason: problem,
          });
          continue;
        }
        if (!dryRun) await store(explicit, 'adopted', current);
        items.push({
          ...base,
          action: dryRun ? 'would_adopt' : 'adopted',
          planId: explicit,
          origin: 'adopted',
        });
        continue;
      }

      gatewayPlans ??= await allGatewayPlans(gateway);
      const candidates = gatewayPlans.filter(
        (g) => !usedIds.has(g.planId) && rzpPlanMatches(g, want),
      );
      const tagged = candidates.filter(
        (g) =>
          g.notes.plan_slug === plan.slug &&
          (!g.notes.plan_version ||
            g.notes.plan_version === String(plan.version)),
      );
      const pick =
        candidates.length === 1
          ? candidates[0]
          : tagged.length === 1
            ? tagged[0]
            : null;
      if (candidates.length > 1 && !pick) {
        items.push({
          ...base,
          action: 'ambiguous',
          planId: null,
          origin: null,
          reason: `${candidates.length} Razorpay plans bill this amount; name one with an explicit id`,
        });
        continue;
      }
      if (pick) {
        if (!dryRun) await store(pick.planId, 'adopted', null);
        items.push({
          ...base,
          action: dryRun ? 'would_adopt' : 'adopted',
          planId: pick.planId,
          origin: 'adopted',
        });
        continue;
      }
      if (dryRun) {
        items.push({
          ...base,
          action: 'would_create',
          planId: null,
          origin: 'created',
        });
        continue;
      }
      const created = await gateway.createPlan({
        interval,
        amountPaise,
        currency: want.currency,
        name: `${PRODUCT_NAME} ${plan.displayName} plan, ${interval === 'year' ? 'yearly' : 'monthly'}`,
        description: `${plan.displayName} (v${plan.version}), incl. ${billingConfig().gstRatePercent}% GST`,
        notes: {
          plan_slug: plan.slug,
          plan_version: String(plan.version),
          plan_row: plan.id,
          env: opts.env ?? process.env.NODE_ENV ?? 'development',
        },
      });
      await store(created.planId, 'created', null);
      items.push({
        ...base,
        action: 'created',
        planId: created.planId,
        origin: 'created',
      });
    }
  }
  return { dryRun, mode: gateway.mode, items };
}
