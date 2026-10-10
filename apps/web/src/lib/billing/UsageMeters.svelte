<script lang="ts">
  import {
    USAGE_METRICS,
    meterView,
    type BusinessUsageView,
    type UsageMetric,
  } from '@ocopus/client-core';
  import { Badge, Button, Progress } from '@ocopus/ui';
  import { METRIC_COPY, billingDate, count } from './copy';

  /**
   * One business's usage against its plan (PRD 18 BIL-FR-13, platform-admin
   * §3.8): the team and this month's orders. `null` is unlimited and `0` is
   * not included; neither draws a bar or a percentage. A not-included metric
   * links to the plans instead.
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

<ul class="flex flex-col divide-y border-y" aria-label="Usage">
  {#each rows as { metric, view } (metric)}
    <li
      class="grid items-center gap-x-6 gap-y-2 py-4 sm:grid-cols-[minmax(0,13rem)_minmax(0,1fr)_auto]"
    >
      <div class="flex flex-col">
        <span class="text-sm font-medium text-foreground">{METRIC_COPY[metric].label}</span>
        <span class="text-xs text-muted-foreground">{METRIC_COPY[metric].hint}</span>
      </div>
      {#if view.bar}
        <div class="flex items-center gap-4">
          <Progress
            value={view.bar.value}
            max={view.bar.max}
            hatched
            label={METRIC_COPY[metric].label}
            valueText="{count(view.used)} of {count(view.bar.max)}"
          />
          <span
            class="w-20 shrink-0 text-right text-sm font-medium whitespace-nowrap text-foreground tabular-nums"
            >{count(view.used)}<span class="text-muted-foreground"
              >&nbsp;/&nbsp;{count(view.bar.max)}</span
            ></span
          >
        </div>
      {:else if view.kind === 'unlimited'}
        <p class="text-sm text-foreground tabular-nums">
          <span class="font-medium">{count(view.used)}</span>
          <span class="text-muted-foreground"> · no limit on this plan</span>
        </p>
      {:else}
        <p class="text-sm text-muted-foreground">Not included in this plan</p>
      {/if}
      <div class="justify-self-start sm:justify-self-end">
        {#if view.kind === 'not-included' && upgradeHref}
          <Button href={upgradeHref} variant="outline" size="sm">See plans</Button>
        {:else if view.state === 'over'}
          <Badge tone="destructive">Over the limit</Badge>
        {:else if view.state === 'at'}
          <Badge tone="warning">At the limit</Badge>
        {:else if view.state === 'near'}
          <Badge tone="warning">Almost full</Badge>
        {:else if view.kind === 'unlimited'}
          <Badge>Unlimited</Badge>
        {/if}
      </div>
    </li>
  {/each}
</ul>
{#if usage.periodStart && usage.periodEnd}
  <p class="text-xs text-muted-foreground">
    Orders are counted per calendar month, {billingDate(usage.periodStart)} to {billingDate(
      usage.periodEnd,
    )}, not per billing period.
  </p>
{/if}
