<script lang="ts">
  import {
    PLAN_LIMIT_KEYS,
    USAGE_METRICS,
    USAGE_METRIC_LIMIT,
    exceededLimits,
    isFreePlan,
    type BusinessBilling,
    type BusinessPlanAction,
    type BusinessUsageView,
    type Plan,
    type PlanLimit,
    type UsageMetric,
  } from '@ocopus/client-core';
  import { planFeatureLabel } from '@ocopus/domain';
  import { Badge, Button, Icon } from '@ocopus/ui';
  import { METRIC_COPY, assistantAllowanceLine, count, gstSuffix, planPrice } from './copy';
  import { planChoice, type GstFlags } from './summary';

  /**
   * Plan comparison for one business (PRD 18 BIL-FR-17, platform-admin §4):
   * one card per plan (each is a discrete, selectable choice), this
   * business's plan marked, prices as the API sent them, each limit with
   * this business's usage beside it, and a warning for every limit the usage
   * would exceed. What a choice does is `planChoice` (`businessPlanAction`):
   * a checkout from Free or a trial, an upgrade now, a downgrade from the
   * next billing date, or a cancel to Free.
   */
  interface Props {
    plans: readonly Plan[];
    billing: BusinessBilling;
    usage: BusinessUsageView | null;
    catalog?: GstFlags;
    busySlug: string | null;
    supportEmail: string;
    onChoose: (plan: Plan, action: BusinessPlanAction) => void;
  }

  let { plans, billing, usage, catalog = null, busySlug, supportEmail, onChoose }: Props = $props();

  const METRIC_FOR: Record<string, UsageMetric> = Object.fromEntries(
    USAGE_METRICS.map((m) => [USAGE_METRIC_LIMIT[m], m]),
  );
  const gst = $derived(gstSuffix(catalog));

  function limitLine(limit: PlanLimit, metric: UsageMetric): string {
    if (limit.kind === 'not-included') return `${METRIC_COPY[metric].label}: not included`;
    return METRIC_COPY[metric].limit(limit.kind === 'unlimited' ? null : limit.max);
  }
</script>

<div class="@container">
  <ul class="grid gap-3 @xl:grid-cols-2 @4xl:grid-cols-3" aria-label="Plans">
    {#each plans as plan (plan.id || plan.slug)}
      {@const choice = planChoice(billing, plan, plans)}
      {@const action = choice.action}
      {@const exceeded = action.kind === 'current' ? [] : exceededLimits(plan, usage)}
      {@const current = choice.marked}
      {@const assistantLine = assistantAllowanceLine(plan)}
      <li
        class="flex flex-col gap-5 rounded-xl border p-5 {current
          ? 'border-primary/50 bg-accent/40 ring-1 ring-primary/30'
          : 'bg-card'}"
        aria-current={current ? 'true' : undefined}
      >
        <div class="flex flex-col gap-1">
          <div class="flex items-center justify-between gap-3">
            <h3 class="text-lg font-semibold tracking-tight text-foreground">{plan.name}</h3>
            {#if choice.badge}<Badge tone="primary">{choice.badge}</Badge>{/if}
          </div>
          {#if plan.description}
            <p class="text-sm leading-6 text-pretty text-muted-foreground">{plan.description}</p>
          {/if}
        </div>

        <div class="flex flex-col gap-1 tabular-nums">
          <p class="flex flex-wrap items-baseline gap-x-1.5">
            <span
              class="text-[1.75rem] leading-none font-semibold tracking-[-0.03em] text-foreground"
              >{planPrice(plan)}</span
            >
            {#if !isFreePlan(plan)}<span class="text-sm text-muted-foreground">a month</span>{/if}
          </p>
          {#if gst && !isFreePlan(plan)}<p class="text-xs text-muted-foreground">{gst}</p>{/if}
        </div>

        <ul class="flex flex-col gap-2 border-t pt-4 text-sm" aria-label="{plan.name} limits">
          {#each PLAN_LIMIT_KEYS as key (key)}
            {@const metric = METRIC_FOR[key]!}
            {@const limit = plan.limits[key]}
            <li class="flex items-start justify-between gap-3">
              <span
                class="flex items-start gap-2 {limit.kind === 'not-included'
                  ? 'text-muted-foreground'
                  : 'text-foreground'}"
              >
                <Icon
                  name={limit.kind === 'not-included' ? 'minus-circle' : 'check-circle'}
                  size={16}
                  class="mt-0.5 shrink-0 {limit.kind === 'not-included' ? '' : 'text-primary'}"
                />
                {limitLine(limit, metric)}
              </span>
              {#if usage && limit.kind !== 'not-included'}
                <span class="shrink-0 text-xs text-muted-foreground tabular-nums"
                  >{count(usage.meters[metric].used)} now</span
                >
              {/if}
            </li>
          {/each}
          {#if assistantLine}
            <li class="flex items-start gap-2 text-foreground" data-testid="plan-assistant">
              <Icon name="assistant" size={16} class="mt-0.5 shrink-0 text-primary" />
              {assistantLine}
            </li>
          {/if}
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
          <div
            class="flex flex-col gap-1 rounded-lg bg-warning-soft px-3 py-2.5 text-sm text-warning-soft-foreground"
            role="note"
          >
            {#each exceeded as e (e.metric)}
              <p class="flex gap-2">
                <Icon name="warning" size={16} class="mt-0.5 shrink-0" />
                <span
                  >{METRIC_COPY[e.metric].exceeded(
                    e.used,
                    e.limit.kind === 'limited' ? e.limit.max : 0,
                  )}</span
                >
              </p>
            {/each}
          </div>
        {/if}

        <div class="mt-auto flex flex-col gap-2">
          {#if action.kind === 'current'}
            <p class="text-sm text-muted-foreground">{choice.note}</p>
          {:else if action.kind === 'scheduled'}
            <p class="flex items-start gap-2 text-sm text-foreground">
              <Icon name="date" size={16} class="mt-0.5 shrink-0 text-muted-foreground" />
              {choice.note}
            </p>
          {:else if action.kind === 'blocked'}
            <Button variant="outline" disabled block>{choice.label}</Button>
            <p class="text-xs text-muted-foreground">{choice.note}</p>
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
              variant={action.kind === 'cancel' || action.kind === 'downgrade'
                ? 'outline'
                : 'primary'}
              loading={busySlug === plan.slug}
              disabled={busySlug !== null && busySlug !== plan.slug}
              onclick={() => onChoose(plan, action)}
            >
              {choice.label}
            </Button>
            {#if choice.note}<p class="text-xs text-muted-foreground">{choice.note}</p>{/if}
          {/if}
        </div>
      </li>
    {/each}
  </ul>
</div>
