<script lang="ts">
  import {
    PLAN_LIMIT_KEYS,
    USAGE_METRICS,
    USAGE_METRIC_LIMIT,
    exceededLimits,
    formatMoney,
    isFreePlan,
    planAction,
    type AccountUsage,
    type Plan,
    type PlanAction,
    type PlanLimit,
    type Subscription,
    type UsageMetric,
  } from '@ocopus/client-core';
  import { planFeatureLabel } from '@ocopus/domain';
  import { Badge, Button, Icon } from '@ocopus/ui';
  import { METRIC_COPY } from './copy';

  /**
   * Plan comparison built from the plan rows (PRD 18 BIL-FR-17): one card
   * per plan (cards are right here: each is a discrete, selectable choice),
   * the current one marked, INR prices as the API sent them, each limit
   * with the user's usage beside it, and a warning for every limit the
   * usage would exceed. Nothing comes from a hard-coded tier table.
   */
  interface Props {
    plans: readonly Plan[];
    me: Subscription;
    usage: AccountUsage | null;
    pendingTarget: string | null;
    busySlug: string | null;
    supportEmail: string;
    onChoose: (plan: Plan, action: PlanAction) => void;
  }

  let { plans, me, usage, pendingTarget, busySlug, supportEmail, onChoose }: Props = $props();

  const METRIC_FOR: Record<string, UsageMetric> = Object.fromEntries(
    USAGE_METRICS.map((m) => [USAGE_METRIC_LIMIT[m], m]),
  );

  function limitLine(limit: PlanLimit, metric: UsageMetric): string {
    const copy = METRIC_COPY[metric];
    if (limit.kind === 'unlimited') return `Unlimited ${copy.unit(2)}`;
    if (limit.kind === 'not-included') return `${copy.label}: not included`;
    return `${limit.max} ${copy.unit(limit.max)}`;
  }

  const currentOrder = $derived(me.plan.sortOrder);

  function actionLabel(plan: Plan, action: PlanAction): string {
    switch (action.kind) {
      case 'checkout':
      case 'change':
        return plan.sortOrder > currentOrder ? `Upgrade to ${plan.name}` : `Switch to ${plan.name}`;
      case 'cancel':
        return `Move to ${plan.name}`;
      case 'contact':
        return 'Talk to us';
      default:
        return '';
    }
  }
</script>

<ul class="grid gap-3 md:grid-cols-2 xl:grid-cols-3" aria-label="Plans">
  {#each plans as plan (plan.id || plan.slug)}
    {@const action = planAction(me, plan, pendingTarget)}
    {@const exceeded = action.kind === 'current' ? [] : exceededLimits(plan, usage)}
    {@const current = action.kind === 'current'}
    <li
      class="flex flex-col gap-5 rounded-xl border p-5 {current
        ? 'border-primary/50 bg-accent/40 ring-1 ring-primary/30'
        : 'bg-card'}"
      aria-current={current ? 'true' : undefined}
    >
      <div class="flex flex-col gap-1">
        <div class="flex items-center justify-between gap-3">
          <h3 class="text-lg font-semibold tracking-tight text-foreground">{plan.name}</h3>
          {#if current}<Badge tone="primary">Your plan</Badge>{/if}
        </div>
        {#if plan.description}
          <p class="text-sm leading-6 text-pretty text-muted-foreground">{plan.description}</p>
        {/if}
      </div>

      <p class="flex items-baseline gap-1.5 tabular-nums">
        {#if isFreePlan(plan)}
          <span class="text-[1.75rem] leading-none font-semibold tracking-[-0.03em] text-foreground"
            >Free</span
          >
        {:else}
          <span class="text-[1.75rem] leading-none font-semibold tracking-[-0.03em] text-foreground"
            >{formatMoney(plan.priceMonthly, plan.currency)}</span
          >
          <span class="text-sm text-muted-foreground">a month</span>
        {/if}
      </p>

      <ul class="flex flex-col gap-2 border-t pt-4 text-sm" aria-label="{plan.name} limits">
        {#each PLAN_LIMIT_KEYS as key (key)}
          {@const metric = METRIC_FOR[key]!}
          {@const limit = plan.limits[key]}
          <li class="flex items-start justify-between gap-3">
            <span class="flex items-start gap-2 {limit.kind === 'not-included' ? 'text-muted-foreground' : 'text-foreground'}">
              <Icon
                name={limit.kind === 'not-included' ? 'minus-circle' : 'check-circle'}
                size={16}
                class="mt-0.5 shrink-0 {limit.kind === 'not-included' ? '' : 'text-primary'}"
              />
              {limitLine(limit, metric)}
            </span>
            {#if usage && limit.kind !== 'not-included'}
              <span class="shrink-0 text-xs text-muted-foreground tabular-nums"
                >you have {usage.meters[metric].used}</span
              >
            {/if}
          </li>
        {/each}
        {#each Object.entries(plan.features) as [key, value] (key)}
          {@const label = planFeatureLabel(key, value)}
          {#if label}
            <li class="flex items-start gap-2 text-foreground">
              <Icon name="check-circle" size={16} class="mt-0.5 shrink-0 text-primary" />
              {label}
            </li>
          {/if}
        {/each}
      </ul>

      {#if exceeded.length > 0}
        <div class="flex flex-col gap-1 rounded-lg bg-warning-soft px-3 py-2.5 text-sm text-warning-soft-foreground" role="note">
          {#each exceeded as e (e.metric)}
            <p class="flex gap-2">
              <Icon name="warning" size={16} class="mt-0.5 shrink-0" />
              <span>
                You have {e.used}
                {METRIC_COPY[e.metric].unit(e.used).replace(' a month', ' this month')};
                {e.limit.kind === 'limited'
                  ? `this plan allows ${e.limit.max}.`
                  : 'this plan doesn’t include them.'}
              </span>
            </p>
          {/each}
        </div>
      {/if}

      <div class="mt-auto flex flex-col gap-2">
        {#if action.kind === 'current'}
          <p class="text-sm text-muted-foreground">You’re on this plan.</p>
        {:else if action.kind === 'scheduled'}
          <p class="text-sm text-muted-foreground">You move to {plan.name} when your plan ends.</p>
        {:else if action.kind === 'blocked'}
          <Button variant="outline" disabled block>{plan.sortOrder > currentOrder ? `Upgrade to ${plan.name}` : `Switch to ${plan.name}`}</Button>
          <p class="text-xs text-muted-foreground">{action.reason}</p>
        {:else if action.kind === 'contact'}
          <Button
            variant="outline"
            block
            href="mailto:{supportEmail}?subject={encodeURIComponent(`${plan.name} plan`)}"
          >
            Talk to us <Icon name="arrow-up-right" size={16} />
          </Button>
        {:else}
          <Button
            block
            variant={action.kind === 'cancel' ? 'outline' : 'primary'}
            loading={busySlug === plan.slug}
            onclick={() => onChoose(plan, action)}
          >
            {actionLabel(plan, action)}
          </Button>
        {/if}
      </div>
    </li>
  {/each}
</ul>
