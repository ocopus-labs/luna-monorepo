<script lang="ts">
  import type { Snippet } from 'svelte';
  import {
    deviceTimeZone,
    formatDate,
    formatMoney,
    isFreePlan,
    subscriptionStatusView,
    type Subscription,
  } from '@ocopus/client-core';

  /**
   * The plan summary (PRD 18 BIL-FR-01), the billing page's one filled accent
   * panel (design brief §5b): plan, price as the API sent it, status, and
   * the date that matters for this state (renews, ends, or payment failed).
   */
  interface Props {
    me: Subscription;
    actions?: Snippet;
  }

  let { me, actions }: Props = $props();
  const timeZone = deviceTimeZone();
  const free = $derived(isFreePlan(me.plan));
  const status = $derived(subscriptionStatusView(me));
  const end = $derived(me.currentPeriodEnd ? formatDate(me.currentPeriodEnd, { timeZone }) : null);
  const start = $derived(me.currentPeriodStart ? formatDate(me.currentPeriodStart, { timeZone }) : null);

  const facts = $derived.by(() => {
    const list: { label: string; value: string }[] = [];
    if (me.status === 'past_due') list.push({ label: 'Payment', value: 'Last charge failed' });
    else if (me.cancelAtPeriodEnd && end) list.push({ label: 'Ends on', value: end });
    else if (!free && end) list.push({ label: 'Renews on', value: end });
    if (!free && start && end) list.push({ label: 'This period', value: `${start} – ${end}` });
    list.push({
      label: 'Billed by',
      value: me.hasBillingAccount ? 'Dodo Payments' : free ? 'No payment method needed' : 'Dodo Payments',
    });
    return list;
  });
</script>

<section
  aria-labelledby="plan-summary-title"
  class="flex flex-col gap-6 rounded-2xl bg-accent-panel p-6 text-accent-panel-foreground sm:p-8"
>
  <div class="flex flex-wrap items-start justify-between gap-4">
    <div class="flex flex-col gap-1">
      <h2 id="plan-summary-title" class="text-xs font-medium text-accent-panel-foreground/75">
        Current plan
      </h2>
      <p class="text-[2.5rem] leading-none font-semibold tracking-[-0.04em]">{me.plan.name}</p>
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
    <span
      class="inline-flex h-7 items-center gap-1.5 rounded-full bg-accent-panel-foreground/15 px-3 text-xs font-medium"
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

  <dl class="grid gap-x-8 gap-y-4 border-t border-accent-panel-foreground/20 pt-5 sm:grid-cols-3">
    {#each facts as fact (fact.label)}
      <div class="flex flex-col gap-0.5">
        <dt class="text-xs text-accent-panel-foreground/70">{fact.label}</dt>
        <dd class="text-sm font-medium tabular-nums">{fact.value}</dd>
      </div>
    {/each}
  </dl>

  {#if actions}<div class="flex flex-wrap gap-2">{@render actions()}</div>{/if}
</section>
