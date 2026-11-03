<script lang="ts">
  import {
    USAGE_METRICS,
    meterView,
    type BusinessUsageView,
    type UsageMetric,
  } from '@ocopus/client-core';
  import { Badge, Button } from '@ocopus/ui';
  import { ProgressRing } from '@ocopus/ui/charts';
  import { METRIC_COPY, billingDate, count } from './copy';
  import { m } from '@ocopus/i18n/messages';

  /**
   * One business's usage against its plan (PRD 18 BIL-FR-13, platform-admin
   * §3.8): the team and this month's orders. `null` is unlimited and `0` is
   * not included; neither draws a bar or a percentage. A not-included metric
   * links to the plans instead.
   *
   * UI-4f: each limited metric is a `ProgressRing` (plain SVG, no chart
   * engine) with "12 / 300" beside it, in warning or destructive tone near
   * and over the limit, words always beside the colour. The one chart on
   * Settings: "how close am I to my plan's limits" is the question here.
   */
  interface Props {
    usage: BusinessUsageView;
    /** Where "See plans" goes; omitted for read-only viewers. */
    upgradeHref?: string | null;
  }

  let { usage, upgradeHref = '#plans' }: Props = $props();

  const rows = $derived(
    USAGE_METRICS.map((metric: UsageMetric) => ({
      metric,
      view: meterView(usage.meters[metric].used, usage.meters[metric].limit),
    })),
  );
</script>

<ul class="flex flex-col divide-y border-y" aria-label={m.billing_usage()}>
  {#each rows as { metric, view } (metric)}
    <li
      class="grid items-center gap-x-6 gap-y-2 py-4 sm:grid-cols-[minmax(0,13rem)_minmax(0,1fr)_auto]"
    >
      <div class="flex flex-col">
        <span class="text-sm font-medium text-foreground">{METRIC_COPY[metric].label}</span>
        <span class="text-xs text-muted-foreground">{METRIC_COPY[metric].hint}</span>
      </div>
      {#if view.bar}
        <ProgressRing
          size="kpi"
          label={METRIC_COPY[metric].label}
          value={view.bar.value}
          max={view.bar.max}
          display={count(view.used)}
          maxDisplay={count(view.bar.max)}
          caption={m.billing_usage_of({ used: count(view.used), max: count(view.bar.max) })}
          tone={view.state === 'over'
            ? 'destructive'
            : view.state === 'at' || view.state === 'near'
              ? 'warning'
              : 'primary'}
        />
      {:else if view.kind === 'unlimited'}
        <p class="text-sm text-foreground tabular-nums">
          <span class="font-medium">{count(view.used)}</span>
          <span class="text-muted-foreground"> · {m.billing_usage_no_limit()}</span>
        </p>
      {:else}
        <p class="text-sm text-muted-foreground">{m.billing_usage_not_included()}</p>
      {/if}
      <div class="justify-self-start sm:justify-self-end">
        {#if view.kind === 'not-included' && upgradeHref}
          <Button href={upgradeHref} variant="outline" size="sm">{m.billing_see_plans()}</Button>
        {:else if view.state === 'over'}
          <Badge tone="destructive">{m.billing_usage_over()}</Badge>
        {:else if view.state === 'at'}
          <Badge tone="warning">{m.billing_usage_at()}</Badge>
        {:else if view.state === 'near'}
          <Badge tone="warning">{m.billing_usage_near()}</Badge>
        {:else if view.kind === 'unlimited'}
          <Badge>{m.billing_usage_unlimited()}</Badge>
        {/if}
      </div>
    </li>
  {/each}
</ul>
{#if usage.periodStart && usage.periodEnd}
  <p class="text-xs text-muted-foreground">
    {m.billing_usage_period({
      start: billingDate(usage.periodStart),
      end: billingDate(usage.periodEnd),
    })}
  </p>
{/if}
