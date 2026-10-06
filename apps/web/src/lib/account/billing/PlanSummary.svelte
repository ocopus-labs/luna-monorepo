<script lang="ts">
  import type { Snippet } from 'svelte';
  import {
    USAGE_METRICS,
    USAGE_METRIC_LIMIT,
    formatMoney,
    isFreePlan,
    subscriptionStatusView,
    type Plan,
    type Subscription,
  } from '@ocopus/client-core';
  import { planFeatureLabel } from '@ocopus/domain';
  import { accountDate } from '$lib/account/time.svelte';
  import { METRIC_COPY } from './copy';

  /**
   * The plan summary (PRD 18 BIL-FR-01), the billing page's one filled accent
   * panel (design brief §5b): the plan, its price exactly as the API sent it,
   * the status, and beside it the facts that matter in this state (renews,
   * ends, payment failed; for Free, what it includes and the next plan up).
   */
  interface Props {
    me: Subscription;
    plans?: readonly Plan[] | null;
    actions?: Snippet;
  }

  let { me, plans = null, actions }: Props = $props();
  const free = $derived(isFreePlan(me.plan));
  const status = $derived(subscriptionStatusView(me));
  const end = $derived(me.currentPeriodEnd ? accountDate(me.currentPeriodEnd) : null);
  const start = $derived(me.currentPeriodStart ? accountDate(me.currentPeriodStart) : null);
  const next = $derived(
    (plans ?? []).find((p) => p.sortOrder > me.plan.sortOrder && !isFreePlan(p)) ?? null,
  );

  function includes(plan: Plan): string {
    return USAGE_METRICS.map((m) => {
      const limit = plan.limits[USAGE_METRIC_LIMIT[m]];
      return limit.kind === 'not-included'
        ? null
        : METRIC_COPY[m].limit(limit.kind === 'unlimited' ? null : limit.max);
    })
      .filter(Boolean)
      .join(', ');
  }

  function adds(plan: Plan, over: Plan): string {
    const labels = Object.entries(plan.features)
      .filter(([key, value]) => value && !over.features[key])
      .map(([key, value]) => planFeatureLabel(key, value))
      .filter((l): l is string => !!l);
    return labels.length ? labels.join(', ') : includes(plan);
  }

  const facts = $derived.by(() => {
    const list: { label: string; value: string }[] = [];
    if (me.status === 'past_due') {
      list.push({ label: 'Payment', value: 'Your last charge failed' });
      if (end) list.push({ label: 'Period ends', value: end });
    } else if (me.cancelAtPeriodEnd && end) {
      list.push({ label: 'Ends on', value: end });
      list.push({ label: 'Then', value: 'Free, unless you keep your plan' });
    } else if (!free) {
      if (end) list.push({ label: 'Renews on', value: end });
      if (start && end) list.push({ label: 'This period', value: `${start} – ${end}` });
    }
    if (free) {
      list.push({ label: 'Includes', value: includes(me.plan) });
      if (next) {
        list.push({
          label: `${next.name} adds`,
          value: `${adds(next, me.plan)}, for ${formatMoney(next.priceMonthly, next.currency)} a month`,
        });
      }
    } else {
      list.push({ label: 'Billed by', value: 'Dodo Payments' });
    }
    return list;
  });
</script>

<section
  aria-labelledby="plan-summary-title"
  class="grid gap-8 rounded-2xl bg-accent-panel p-6 text-accent-panel-foreground sm:p-8 lg:grid-cols-[minmax(0,1fr)_minmax(0,1.2fr)] lg:gap-12"
>
  <div class="flex flex-col gap-6">
    <div class="flex flex-col gap-1.5">
      <div class="flex flex-wrap items-center gap-2.5">
        <h2 id="plan-summary-title" class="text-xs font-medium text-accent-panel-foreground/75">
          Current plan
        </h2>
        <span
          class="inline-flex h-6 items-center gap-1.5 rounded-full bg-accent-panel-foreground/15 px-2.5 text-xs font-medium"
          data-tone={status.tone}
        >
          <span
            class="size-1.5 rounded-full {status.tone === 'destructive' || status.tone === 'warning'
              ? 'bg-warning'
              : 'bg-current'}"
            aria-hidden="true"
          ></span>
          {status.label}
        </span>
      </div>
      <p class="text-[2.75rem] leading-none font-semibold tracking-[-0.04em]">{me.plan.name}</p>
      <p class="pt-1 text-base text-accent-panel-foreground/80 tabular-nums">
        {#if free}
          No charge
        {:else}
          <span class="font-medium text-accent-panel-foreground"
            >{formatMoney(me.plan.priceMonthly, me.plan.currency)}</span
          > a month
        {/if}
      </p>
    </div>
    {#if actions}<div class="mt-auto flex flex-wrap items-center gap-2">
        {@render actions()}
      </div>{/if}
  </div>

  <dl
    class="flex flex-col divide-y divide-accent-panel-foreground/15 border-y border-accent-panel-foreground/15 lg:self-start"
  >
    {#each facts as fact (fact.label)}
      <div class="grid gap-1 py-3 sm:grid-cols-[8.5rem_minmax(0,1fr)] sm:gap-4">
        <dt class="text-sm text-accent-panel-foreground/70">{fact.label}</dt>
        <dd class="text-sm font-medium text-pretty tabular-nums">{fact.value}</dd>
      </div>
    {/each}
  </dl>
</section>
